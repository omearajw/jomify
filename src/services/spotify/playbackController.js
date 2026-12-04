// One place that knows where music is playing. Two sources feed the same SDK-shaped
// playerStore.playbackState:
//   - this browser's Web Playback SDK, when Spotify says this browser is the active device
//     (events arrive instantly, no polling);
//   - GET /me/player polling, when playback lives on another device (the phone's Spotify app,
//     the PC, a speaker) and this page is a remote control.
// Every transport action goes to whichever of the two is live. Consumers never touch
// `player.*` directly any more, which is what lets the phone work at all: mobile browsers may
// refuse the SDK, and even when they run it the Spotify app is the better place to play.

import { useUserStore } from '../../store/userStore';
import { usePartyStore } from '../../store/partyStore';
import { usePlayerStore } from '../../store/playerStore';
import { toast } from '../../store/toastStore';
import {
  checkTracksLiked,
  fetchPlayerState, fetchDevices, transferPlayback, pausePlayback, resumePlayback,
  skipToNext, skipToPrevious, seekPlayback, setPlaybackVolume, setRepeatMode, toggleShuffleState,
  playUris, playContext, fetchPlaylistTrackArtists, fetchArtistTopTracks, startPlaybackAt
} from './api';
import { toSdkShape, toSdkTrack, resolveDeviceId, REPEAT_NAMES, describePlatform, playerNameFor, localDeviceLabel, sliderGain, startupGain } from './playbackAdapter';
import { isMobileViewport } from '../../hooks/useMediaQuery';
import { ensureFreshToken } from './session';
import * as queueConductor from '../queueConductor';
import * as queueEngine from '../../queue/engine';
import { log } from '../debugLog';

import * as referee from './pauseReferee';
import * as errorSkip from './errorSkip';
import { installSignal, onSignalBack, signalLost, useSignal } from '../signal';
const SDK_SCRIPT_ID = 'spotify-player-script';
const SDK_SCRIPT_SRC = 'https://sdk.scdn.co/spotify-player.js';
const SDK_READY_TIMEOUT_MS = 15000;
// The SDK device drops off Spotify Connect when a phone sleeps or the network flaps. Come back
// rather than leaving a dead player.
const SDK_RECONNECT_DELAY_MS = 2000;
// Attempts back off instead of running out. A phone leaves Connect every time it sleeps or the
// signal dips, and an evening of that used to exhaust a fixed budget of retries and leave the
// player dead until the app was reopened. Backing off keeps a genuinely broken player from
// spinning without ever giving up on one that would have come back.
const SDK_RECONNECT_MAX_DELAY_MS = 60000;
// A connection that lasted this long counts as good, so the next drop starts from the short delay
const SDK_STABLE_MS = 60000;
// How often returning to the app may spend a request checking the player is still on Connect
const SDK_ALIVE_CHECK_MS = 30000;
// A play tap in the first seconds after launch used to dead-end in a picker reporting no
// devices, while this browser's own player was still registering with Spotify Connect. Wait for
// it rather than asking a question the user cannot usefully answer.
const SDK_WAIT_FOR_DEVICE_MS = 8000;
// A player that believes it is connected but that Spotify has forgotten ignores connect(). After
// a disconnect and a fresh connect it has this long to register before it is rebuilt from
// scratch, and a play waiting on it waits for both.
const SDK_RECONNECT_DEADLINE_MS = 8000;
const SDK_RECOVER_WAIT_MS = 25000;
// The player stops playing if it asks for a token and never gets one, so a slow renewal must
// not mean silence: past this we hand over the token we already hold
const SDK_TOKEN_DEADLINE_MS = 5000;
// 'ready' is the player's word that it is on Spotify Connect, and it has been wrong: back from a
// day out (Jack, 7 Nov) it said ready as the same device over and over while Spotify listed no such
// device and answered every play to it with 404. Spotify's device list is checked after each
// 'ready', these long after it (registration can lag a second or two).
const SDK_LISTED_CHECKS_MS = [1500, 3000, 4000];
// The player lives in one hidden iframe the SDK script makes when it loads; a new Spotify.Player
// only re-initialises that same iframe, so a stuck connection survives it. Rebuilding means
// removing the iframe and loading the script again. Not more often than this.
const SDK_HARD_REBUILD_GAP_MS = 60000;
const SDK_IFRAME_SELECTOR = 'iframe[src^="https://sdk.scdn.co/"]';

// Poll cadence while remote. Spotify's rate limit is shared with everything else the app does,
// so the fast tier only applies while someone is actually looking at the player.
const POLL_FAST_MS = 2000;
const POLL_NORMAL_MS = 5000;
const POLL_LOCAL_MS = 30000;
const POLL_MAX_BACKOFF_MS = 30000;
const REMOTE_REFRESH_DELAY_MS = 350;
const VOLUME_DEBOUNCE_MS = 250;

const PLATFORM = describePlatform();
// When someone last asked Jomify to play, pause or skip, from the app or the lock screen
let lastIntentAt = 0;
const INTENT_WINDOW_MS = 4000;
// What Spotify Connect lists this browser as, everywhere; and what this browser calls itself
export const PLAYER_NAME = playerNameFor(PLATFORM);
const THIS_BROWSER = localDeviceLabel(PLATFORM);

const token = () => useUserStore.getState().token;
const player = () => usePlayerStore.getState();
const inCooldown = () => {
  const until = useUserStore.getState().apiCooldownUntil;
  return Boolean(until && Date.now() < until);
};
const interpolatedPosition = () => {
  const { playbackState, positionAt, isLocalActive, stalled } = player();
  if (!playbackState) return 0;
  if (playbackState.paused || stalled) return playbackState.position;
  // with no signal, as the bar does (useProgress): this browser's player is asked each second,
  // another device's position stops where it was when the signal went
  const { lost, since } = useSignal.getState();
  const end = lost ? (isLocalActive ? positionAt : Math.max(positionAt, since)) : Date.now();
  return Math.min(playbackState.duration || Infinity, playbackState.position + Math.max(0, end - positionAt));
};

let sdkInitialised = false;
let polling = false;
let pollTimer = null;
let backoffMs = 0;
let refreshInFlight = null;
let volumeTimer = null;
let activationInstalled = false;

// Whatever starts playing, on this browser or elsewhere: it leaves "Up Next" if it was queued,
// and its heart is checked. Both used to happen only in the desktop player bar, so on a phone
// queued songs piled up and the heart for the playing song sat grey.
function noteNowPlaying(track) {
  if (!track) return;
  const store = useUserStore.getState();
  queueConductor.onNowPlaying(track);
  const t = token();
  if (t && track.id && store.likedTracks?.[track.id] === undefined) {
    checkTracksLiked(t, [track.id]).then(store.setLikedTracks).catch(() => {});
  }
}

// --- Where you left off ----------------------------------------------------------------------
// Handed Spotify's last session paused at launch, the player gave up on it about 22 s later with a
// "Playback error" and moved itself on to the next song, so every relaunch lost the song you were
// on (Jack, 21 Oct: Choke, then havaianas, neither played). With Jomify's queue there is no need to
// hand it anything: the queue knows the song, this remembers where it had got to, and the first
// Play starts it there (togglePlay → resumeShownSong → the queue).
const LEFT_AT_KEY = 'jomify_left_at';
function noteLeftAt() {
  const track = player().playbackState?.track_window?.current_track;
  if (!track?.uri || String(track.uri).startsWith('pending:')) return;
  try { localStorage.setItem(LEFT_AT_KEY, JSON.stringify({ uri: track.uri, positionMs: Math.round(interpolatedPosition()), at: Date.now() })); } catch { /* blocked */ }
}
function showLeftOff() {
  const now = queueEngine.useQueue.getState().q.now;
  if (!now?.uri) return;
  let left = null;
  try { left = JSON.parse(localStorage.getItem(LEFT_AT_KEY) || 'null'); } catch { /* blocked */ }
  const duration = now.duration_ms || 0;
  const position = left?.uri === now.uri ? Math.max(0, Math.min(left.positionMs || 0, duration - 1000)) : 0;
  const s = player();
  if (s.playbackState?.track_window?.current_track) return; // something arrived first
  s.setPlaybackState({ paused: true, position, duration, shuffle: false, repeat_mode: 0, context: null, timestamp: Date.now(), loading: false, track_window: { current_track: toSdkTrack(now), previous_tracks: [], next_tracks: [] } });
  log('sdk', 'ready, nothing playing anywhere: showing where you left off; Play starts it here', `${now.name || '?'} at ${Math.round(position / 1000)}s`);
}

// --- Remote state --------------------------------------------------------------------------

function applyRemoteState(state) {
  const store = player();
  if (state === null) {
    // Spotify answers 204 for a moment now and then, including while this browser's own player
    // is mid-song. The player itself is the authority on that, so believe it over the poll.
    if (store.isLocalActive && store.playbackState && !store.playbackState.paused) {
      log('playback', "Spotify reported nothing playing; believing this browser's player instead");
      return;
    }
    // Nothing active anywhere. Keep the last track on screen but show it stopped.
    if (store.activeDevice) log('playback', 'nothing playing on any device');
    store.setActiveDevice(null);
    store.setIsLocalActive(false);
    if (store.playbackState && !store.playbackState.paused) {
      store.setPlaybackState({ ...store.playbackState, paused: true, position: interpolatedPosition() });
    }
    return;
  }

  const device = state.device || null;
  const isLocal = Boolean(device?.id && device.id === store.deviceId);
  if ((device?.id || null) !== (store.activeDevice?.id || null)) {
    // Spotify's queue stayed on the old device; whatever Jomify handed it goes over again
    if (store.activeDevice) queueConductor.onDeviceReset(`playback moved to ${device?.name || 'nowhere'}`);
    log('playback', 'playing on', device ? `${isLocal ? THIS_BROWSER : device.name} (${device.type})` : 'nothing');
  }
  store.setActiveDevice(device ? {
    id: device.id,
    name: isLocal ? THIS_BROWSER : device.name,
    type: device.type,
    isLocal,
    supportsVolume: device.supports_volume !== false,
    volumePercent: device.volume_percent ?? null
  } : null);
  store.setIsLocalActive(isLocal);
  if (isLocal) return; // the SDK's own events are richer and instant; don't fight them

  store.setRemoteVolume(device?.volume_percent ?? null);
  const prevUri = store.playbackState?.track_window?.current_track?.uri;
  store.setPlaybackState(toSdkShape(state, store.playbackState));
  if (state.item && state.item.uri !== prevUri) noteNowPlaying(state.item);
}

export async function refreshRemoteState() {
  if (refreshInFlight) return refreshInFlight;
  const t = token();
  if (!t || inCooldown()) return null;
  refreshInFlight = (async () => {
    try {
      const state = await fetchPlayerState(t);
      backoffMs = 0;
      applyRemoteState(state);
      return state;
    } catch (err) {
      backoffMs = Math.min(POLL_MAX_BACKOFF_MS, (backoffMs || POLL_FAST_MS) * 2);
      if (err?.message !== 'RATE_LIMITED') console.debug('[playback] state refresh failed:', err?.message || err);
      return null;
    } finally {
      refreshInFlight = null;
    }
  })();
  return refreshInFlight;
}

const refreshSoon = () => setTimeout(refreshRemoteState, REMOTE_REFRESH_DELAY_MS);

// Spotify needs a moment to report a song we just asked for, and the first answer is sometimes
// still the previous one, so ask twice. Without this the UI sat on the old song until the next
// scheduled poll, which is what made a screen showing both disagree with itself.
function confirmPlayback() {
  refreshSoon();
  setTimeout(refreshRemoteState, 1500);
}

// Show the song that was just asked for, without waiting to be told. Spotify takes a moment to
// report a change and until then every screen keeps naming the song before it, which is what
// made Sort mode's card and the controls under it disagree. confirmPlayback above replaces this
// with Spotify's own account a moment later.
function showTrackOptimistically(track) {
  const shaped = track?.uri ? toSdkTrack(track, `pending:${track.uri}`) : null;
  if (!shaped) return;
  const s = player();
  const window_ = { ...(s.playbackState?.track_window || {}), current_track: shaped };
  if (!s.playbackState) {
    s.setPlaybackState({
      paused: false, position: 0, duration: shaped.duration_ms, shuffle: false, repeat_mode: 0,
      context: null, timestamp: Date.now(), track_window: window_, remote: true
    });
    return;
  }
  patchState({ paused: false, position: 0, duration: shaped.duration_ms, track_window: window_ });
}

// Screens that show what is playing next to something else can ask for the quicker cadence, so
// the two do not sit disagreeing for a poll interval
let fastPollers = 0;
export function requestFastPlaybackUpdates() {
  fastPollers += 1;
  schedulePoll(POLL_FAST_MS);
  let released = false;
  return () => { if (released) return; released = true; fastPollers = Math.max(0, fastPollers - 1); };
}

function pollInterval() {
  if (backoffMs) return backoffMs;
  if (player().isLocalActive) return POLL_LOCAL_MS;
  if (fastPollers > 0) return POLL_FAST_MS;
  const { isNowPlayingOpen, isQueueOpen, isDevicePickerOpen } = useUserStore.getState();
  return (isNowPlayingOpen || isQueueOpen || isDevicePickerOpen) ? POLL_FAST_MS : POLL_NORMAL_MS;
}

function schedulePoll(delay = pollInterval()) {
  clearTimeout(pollTimer);
  if (!polling || (typeof document !== 'undefined' && document.hidden)) return;
  pollTimer = setTimeout(async () => {
    // The next poll is scheduled whatever happens to this one; a single request that never
    // settles used to end polling for the rest of the session
    try { if (token()) await refreshRemoteState(); }
    finally { schedulePoll(); }
  }, delay);
}

// Assigned once the SDK exists. A page frozen in the background can miss its own drop, so
// coming back to the app is the moment to make sure the player is still there.
let reviveLocalPlayer = null;
// Assigned once the SDK exists: disconnects and reconnects this browser's player, rebuilding it if
// it does not come back. Plays that find it missing from Spotify Connect call it.
let reconnectLocalPlayer = null;

// --- Sleep timer ------------------------------------------------------------------------------
// { until } pauses when the clock runs out; { atSongEnd } pauses when the song changes.
let sleepTimeout = null;
export function setSleepTimer(timer) {
  clearTimeout(sleepTimeout);
  sleepTimeout = null;
  player().setSleepTimer(timer || null);
  if (!timer) { log('playback', 'sleep timer off'); return; }
  if (timer.until) {
    log('playback', 'sleep timer set', `pausing in ${Math.round((timer.until - Date.now()) / 60000)} min`);
    sleepTimeout = setTimeout(() => {
      player().setSleepTimer(null);
      const st = player().playbackState;
      if (st && !st.paused) { log('playback', 'sleep timer: pausing'); togglePlay(); toast('Sleep timer: music paused', { tone: 'info' }); }
    }, Math.max(0, timer.until - Date.now()));
  } else {
    log('playback', 'sleep timer set', 'pausing when this song ends');
  }
}
function sleepAtSongChange() {
  const s = player();
  if (!s.sleepTimer?.atSongEnd) return;
  s.setSleepTimer(null);
  log('playback', 'sleep timer: song ended, pausing');
  // The next song has just started; stop it before it gets going
  setTimeout(() => { const st = player().playbackState; if (st && !st.paused) togglePlay(); }, 300);
  toast('Sleep timer: music paused', { tone: 'info' });
}

// --- When a playlist ends ---------------------------------------------------------------------
// Spotify's own autoplay carries on with songs it chooses; Jomify can't see that choice coming,
// only that the context ran out and something else began. The setting says what to do then:
// let Spotify choose (nothing), carry on into Liked Songs, play songs by the playlist's own
// artists, or stop.
let wasNearEnd = null; // { contextUri, trackUri } when the last song of a context is almost over
function noteNearEnd(state) {
  const nextTracks = state?.track_window?.next_tracks || [];
  const nearEnd = state && !state.paused && nextTracks.length === 0 && state.duration > 0
    && state.duration - (state.position || 0) < 15000 && state.repeat_mode === 0;
  wasNearEnd = nearEnd ? { contextUri: state.context?.uri || null, trackUri: state.track_window?.current_track?.uri } : null;
}
// The queue check (services/queueCheck.js) plays test lists; nothing here may act on them
let checkRunning = false;
export function holdForCheck(on) {
  checkRunning = Boolean(on);
  queueConductor.setSuspended(checkRunning);
}

async function afterContextEnded(ended, newState) {
  // with Jomify's queue on, what follows the last song is the queue's (src/queue/engine.js)
  if (checkRunning || queueEngine.engineOn()) return;
  const endedContextUri = ended?.contextUri || null;
  const setting = useUserStore.getState().playbackSettings?.whenPlaylistEnds || 'spotify';
  const t = token();
  const newTrack = newState?.track_window?.current_track;
  const stillSame = newTrack?.uri === ended?.trackUri && newState?.paused;
  log('playback', 'the playlist ran out', `${stillSame ? 'nothing followed' : `Spotify went on to ${newTrack?.name || '?'}`}; setting: ${setting}`);
  if (!t || setting === 'spotify') return;
  // At a party the party decides what plays next: carrying on into Liked Songs, or stopping,
  // would play over the guests' requests (and a request starting can look like the playlist
  // having ended)
  if (usePartyStore.getState().code) { log('playback', 'a party is on, so the setting is not applied'); return; }
  const s = player();
  if (setting === 'stop') {
    if (!stillSame) { setTimeout(() => { if (!player().playbackState?.paused) togglePlay(); }, 300); }
    toast('Playlist finished', { tone: 'info' });
    return;
  }
  const deviceId = s.deviceId;
  try {
    if (setting === 'liked') {
      const userId = useUserStore.getState().profile?.id;
      if (!userId) return;
      await setShuffle(true, deviceId).catch(() => {});
      await playContext(t, deviceId, `spotify:user:${userId}:collection`, 0);
      s.setAutoplaySource('liked');
      log('playback', 'carrying on into Liked Songs');
    } else if (setting === 'artists') {
      const playlistId = /^spotify:playlist:(.+)$/.exec(endedContextUri || '')?.[1];
      if (!playlistId) return;
      const tracks = await fetchPlaylistTrackArtists(t, playlistId);
      const own = new Set(tracks.map((x) => x.id));
      const names = new Map(tracks.flatMap((x) => x.artists.map((a) => [a.id, a.name])));
      const artistIds = [...names.keys()].sort(() => Math.random() - 0.5).slice(0, 8);
      const pool = [];
      for (const id of artistIds) {
        const top = await fetchArtistTopTracks(t, id, names.get(id));
        pool.push(...top.filter((x) => x?.uri && !own.has(x.id)).map((x) => x.uri));
      }
      const uris = [...new Set(pool)].sort(() => Math.random() - 0.5).slice(0, 60);
      if (!uris.length) { log('playback', 'no songs by the playlist\'s artists to carry on with'); return; }
      await playUris(t, deviceId, uris, 0);
      s.setAutoplaySource('artists');
      log('playback', 'carrying on with songs by the playlist\'s artists', `${artistIds.length} artists, ${uris.length} songs`);
    }
  } catch (err) {
    log('playback', 'could not carry on after the playlist', err?.message || err);
  }
}

// While the app is in the background, note every minute what this browser's player says it is
// doing. A page Chrome freezes or kills simply stops writing notes, so the gap says when, and a
// player that has stopped by itself says so while the page is still alive.
const BACKGROUND_NOTE_MS = 60000;
let backgroundNotes = null;
function noteBackgroundState() {
  const s = player();
  if (!s.isLocalActive || !s.player?.getCurrentState) return;
  // A player that has stopped responding never settles this, which used to leave the notes
  // silently missing; give it a deadline so the log says so
  const deadline = new Promise((_, reject) => setTimeout(() => reject(new Error('no answer within 5s')), 5000));
  Promise.race([s.player.getCurrentState(), deadline])
    .then((st) => {
      if (!st) { log('background', 'player has no playback'); return; }
      const t = st.track_window?.current_track;
      log('background', st.paused ? 'player paused' : 'player playing', `${t?.name || '?'} at ${Math.round((st.position || 0) / 1000)}s of ${Math.round((st.duration || 0) / 1000)}s`);
    })
    .catch((err) => log('background', 'player did not answer', err?.message || err));
}

function onVisibilityChange() {
  clearInterval(backgroundNotes);
  backgroundNotes = null;
  if (document.hidden) noteLeftAt();
  if (document.hidden) {
    const s = player();
    const song = s.playbackState?.track_window?.current_track?.name;
    // Whether the page has had a tap since it opened, and what the lock screen was told: Android
    // treats audio that started without a tap, or that it doesn't know is playing, differently
    const tapped = navigator.userActivation ? (navigator.userActivation.hasBeenActive ? 'yes' : 'no') : 'unknown';
    const lockScreen = 'mediaSession' in navigator ? navigator.mediaSession.playbackState : 'unsupported';
    log('background', 'app went to the background', `${s.isLocalActive
      ? `${s.playbackState?.paused ? 'paused on' : 'playing'} ${song || '?'} on this device`
      : `playback is ${s.activeDevice ? `on ${s.activeDevice.name}` : 'nowhere'}`}; tapped since opening: ${tapped}; lock screen told: ${lockScreen}`);
    backgroundNotes = setInterval(noteBackgroundState, BACKGROUND_NOTE_MS);
  }
  if (document.hidden) clearTimeout(pollTimer);
  else {
    refreshRemoteState();
    schedulePoll();
    if (reviveLocalPlayer) reviveLocalPlayer().catch(() => {});
  }
}

// --- Local SDK -----------------------------------------------------------------------------

function initLocalPlayer() {
  if (sdkInitialised || typeof window === 'undefined') return;
  sdkInitialised = true;
  const store = player();
  store.setSdkStatus('loading');
  log('sdk', 'loading the player');

  let sdkPlayer = null;
  let readyTimer = null;
  let reconnectTimer = null;
  let rebuildTimer = null;
  let attempts = 0;
  let readyAt = 0;
  let readyCount = 0;
  let lastAliveCheckAt = 0;
  let listedCheck = 0;
  let lastHardRebuildAt = 0;
  // Nothing is worth retrying after these two: the browser cannot run the player at all, or the
  // account may not use it. Every other failure is the network having a moment.
  let permanentlyFailed = false;

  // Each attempt waits longer than the last. Clearing the count on every 'ready' let a device
  // that dropped a second after connecting loop at the shortest delay, so it only clears once a
  // connection has actually held.
  const reconnectDelay = () => {
    if (readyAt && Date.now() - readyAt > SDK_STABLE_MS) attempts = 0;
    const delay = Math.min(SDK_RECONNECT_MAX_DELAY_MS, SDK_RECONNECT_DELAY_MS * 2 ** attempts);
    attempts += 1;
    return delay;
  };
  const reconnect = (delay = reconnectDelay()) => {
    log('sdk', 'reconnecting', `in ${delay}ms, attempt ${attempts}`);
    clearTimeout(reconnectTimer);
    reconnectTimer = setTimeout(() => { sdkPlayer?.connect().catch(() => {}); }, delay);
  };
  const fail = (message, permanent = false) => {
    clearTimeout(reconnectTimer);
    clearTimeout(readyTimer);
    if (permanent) permanentlyFailed = true;
    if (player().sdkStatus === 'ready') return;
    player().setSdkStatus('failed', message);
    console.warn('[playback] Web Playback SDK unavailable:', message);
  };

  // The player is not on Spotify Connect any more. Until it comes back nothing may target its old
  // device id: every play sent there was a 404 that opened the device picker.
  const markGone = () => {
    const s = player();
    if (s.sdkStatus === 'ready') s.setSdkStatus('reconnecting');
    if (s.isLocalActive) s.setIsLocalActive(false);
  };
  // Back on Connect the hard way. A player Spotify has forgotten still believes it is connected
  // and ignores connect() (Safari after a long pause: "reconnecting" and then nothing), so it is
  // disconnected first; if it still has not registered by the deadline, it is rebuilt.
  const freshConnect = (why) => {
    if (!sdkPlayer || permanentlyFailed) return;
    if (rebuildTimer && player().sdkStatus === 'reconnecting') return; // already on it
    log('sdk', 'reconnecting the player', why);
    markGone();
    clearTimeout(reconnectTimer);
    clearTimeout(rebuildTimer);
    try { sdkPlayer.disconnect(); } catch { /* already gone */ }
    sdkPlayer.connect().catch(() => {});
    rebuildTimer = setTimeout(() => {
      rebuildTimer = null;
      if (player().sdkStatus === 'ready') return;
      // with no signal a reload cannot load Spotify's script, and a failed load used to leave the
      // player dead until Jomify was reopened: wait, and reconnect when the signal is back
      if (signalLost()) { log('sdk', 'no signal: not reloading the player; it reconnects when the signal is back'); return; }
      log('sdk', 'the player did not come back after reconnecting; reloading it');
      hardRebuild();
    }, SDK_RECONNECT_DEADLINE_MS);
  };
  reconnectLocalPlayer = freshConnect;

  const loadScript = () => {
    const script = document.createElement('script');
    script.id = SDK_SCRIPT_ID;
    script.src = SDK_SCRIPT_SRC;
    script.async = true;
    script.onerror = () => {
      if (!signalLost()) { fail('the SDK script could not be loaded'); return; }
      log('sdk', "no signal: Spotify's player script could not be loaded; trying again when the signal is back");
      script.remove();
      player().setSdkStatus('reconnecting');
      const off = onSignalBack(() => { off(); loadScript(); });
    };
    document.body.appendChild(script);
  };
  // From scratch: the old iframe (and the connection inside it) goes, and the script runs again,
  // which makes a new iframe and calls onSpotifyWebPlaybackSDKReady for a new player
  const hardRebuild = () => {
    if (permanentlyFailed) return;
    lastHardRebuildAt = Date.now();
    markGone();
    if (player().sdkStatus !== 'reconnecting') player().setSdkStatus('reconnecting');
    clearTimeout(reconnectTimer);
    clearTimeout(rebuildTimer);
    rebuildTimer = null;
    listedCheck += 1;
    const old = sdkPlayer;
    sdkPlayer = null; // its events are no longer ours
    try { old?.disconnect(); } catch { /* already gone */ }
    document.querySelectorAll(SDK_IFRAME_SELECTOR).forEach((frame) => frame.remove());
    document.getElementById(SDK_SCRIPT_ID)?.remove();
    try { delete window.Spotify; } catch { window.Spotify = undefined; }
    loadScript();
  };
  // Spotify's list, a few times after 'ready'. An answer that fails is no answer; only a list
  // without the player counts against it.
  const confirmListed = async (deviceId) => {
    const mine = ++listedCheck;
    let answered = false;
    for (const wait of SDK_LISTED_CHECKS_MS) {
      await new Promise((r) => setTimeout(r, wait));
      if (mine !== listedCheck || player().deviceId !== deviceId || player().sdkStatus !== 'ready') return;
      // with no signal Spotify's list says nothing about the player either way
      if (signalLost()) return;
      const t = token();
      if (!t) return;
      let devices;
      try { devices = await fetchDevices(t); } catch { continue; }
      answered = true;
      if (devices.some((d) => d.id === deviceId)) {
        log('sdk', 'Spotify lists this browser\'s player', `device ${String(deviceId).slice(0, 8)}`);
        return;
      }
    }
    if (!answered || mine !== listedCheck) return;
    // one rebuild a minute at most; coming back to the app after that tries again
    if (Date.now() - lastHardRebuildAt > SDK_HARD_REBUILD_GAP_MS) {
      log('sdk', "the player says it is on Spotify Connect but Spotify does not list it; reloading the player", `device ${String(deviceId).slice(0, 8)}`);
      hardRebuild();
      return;
    }
    // Nothing may aim at it: every play there is a 404 that opens the device list again
    log('sdk', "Spotify still does not list this browser's player after reloading it; not playing here until it does", `device ${String(deviceId).slice(0, 8)}`);
    markGone();
    player().setSdkStatus('unlisted', 'Spotify does not list this player');
  };

  // Defined before the script is injected so the callback can never be missed
  window.onSpotifyWebPlaybackSDKReady = () => {
    const instance = new window.Spotify.Player({
      name: PLAYER_NAME,
      // The SDK asks for a token whenever it needs to renew the stream. Handing it the stored
      // one meant handing it an expired one after an hour asleep, which Spotify answers with an
      // authentication error and the player dies mid-song. Renew first, every time.
      getOAuthToken: (cb) => {
        let answered = false;
        const answer = (value, how) => {
          if (answered) return;
          answered = true;
          log('sdk', 'player asked for a token', how);
          cb(value || useUserStore.getState().token);
        };
        // Answer with the stored token rather than leave the player waiting. A token that turns
        // out to be expired raises authentication_error, which recovers below; no answer at all
        // is silence with nothing to recover from.
        const deadline = setTimeout(() => answer(null, 'renewal too slow, gave it the stored one'), SDK_TOKEN_DEADLINE_MS);
        ensureFreshToken()
          .then((fresh) => { clearTimeout(deadline); answer(fresh, 'gave it a current token'); })
          .catch((err) => { clearTimeout(deadline); answer(null, `renewal failed (${err?.message || err}), gave it the stored one`); });
      },
      // Phones have no volume slider, so the hardware buttons own loudness and the player runs
      // at full gain; the stored desktop setting used to make them quiet with no way to fix it
      volume: startupGain(useUserStore.getState().savedVolume, !isMobileViewport())
    });
    sdkPlayer = instance;
    // A replaced player can still have events in flight; only the current one is listened to
    const current = () => instance === sdkPlayer;

    sdkPlayer.addListener('ready', async ({ device_id }) => {
      if (!current()) return;
      clearTimeout(readyTimer);
      clearTimeout(reconnectTimer);
      clearTimeout(rebuildTimer);
      rebuildTimer = null;
      readyAt = Date.now();
      readyCount += 1;
      referee.noteConnection(true);
      log('sdk', readyCount === 1 ? 'ready on Spotify Connect' : 'back on Spotify Connect', `device ${String(device_id).slice(0, 8)}${readyCount > 1 ? `, connection ${readyCount}` : ''}`);
      if (readyCount > 1) queueConductor.onDeviceReset("this browser's player came back");
      const s = player();
      s.setDeviceId(device_id);
      s.setSdkStatus('ready');
      confirmListed(device_id);

      // Apply the volume again once ready; the SDK sometimes starts at its own default regardless
      sdkPlayer.setVolume(startupGain(useUserStore.getState().savedVolume, !isMobileViewport())).catch(() => {});

      // Take over playback only when nothing is playing anywhere, and only on the connection
      // made when the app opened, with someone looking at it. Grabbing it unconditionally (the
      // old behaviour) would yank a phone's Spotify app to silence every time the PWA opened;
      // grabbing it on a reconnect was worse: a Wi-Fi blip drops every Jomify in the house, the
      // laptop comes back first, finds "nothing playing" because the phone has not re-registered
      // yet, and takes the music away from it. A play request does not need this anyway: it
      // targets this player directly when nothing else is active.
      const t = token();
      if (!t) return;
      let state;
      try { state = await fetchPlayerState(t); } catch (err) { log('sdk', 'ready, but could not read playback', err?.message || err); return; }
      if (state === null) {
        // "Nothing playing" is answered by mistake now and then; taking the music on that word
        // alone stopped it wherever it really was. The device list must agree.
        const devices = readyCount === 1 && document.visibilityState === 'visible' ? await fetchDevices(t).catch(() => null) : null;
        if (devices && devices.some((d) => d.is_active)) {
          log('sdk', 'ready; Spotify said nothing was playing but lists an active device, so leaving it', devices.filter((d) => d.is_active).map((d) => d.name).join(', '));
        } else if (readyCount === 1 && devices && queueEngine.canResume()) {
          showLeftOff();
        } else if (readyCount === 1 && document.visibilityState === 'visible' && devices) {
          log('sdk', 'ready, nothing playing anywhere: made this the device, paused');
          transferPlayback(t, device_id, false).catch(() => {});
        } else {
          log('sdk', 'nothing playing anywhere; leaving it', readyCount > 1 ? 'a reconnect never takes playback' : 'the app is in the background');
        }
      } else {
        log('sdk', 'ready, playback is on', `${state.device?.name || '?'}${state.is_playing ? ', playing' : ', paused'} ${state.item?.name || ''}`.trim());
        const ours = state.device?.id === device_id;
        // The previous page of this same app, killed by the phone mid-song: Spotify still lists
        // it as the device playing, so every tap used to go to a corpse. Only a Jomify of this
        // platform that isn't us can be that; carry on here from where it got to.
        if (readyCount === 1 && !ours && state.device?.name === PLAYER_NAME) {
          log('sdk', 'playback is on an earlier page of this app that no longer exists; carrying on here', `${state.item?.name || '?'} at ${Math.round((state.progress_ms || 0) / 1000)}s${state.is_playing ? '' : ', paused'}`);
          transferPlayback(t, device_id, Boolean(state.is_playing)).catch((err) => log('sdk', 'could not carry on here', err?.message || err));
          return;
        }
        applyRemoteState(state);
        if (!ours) referee.noteElsewhere(`on ${state.device?.name || 'another device'}`);
      }
    });

    sdkPlayer.addListener('not_ready', () => {
      if (!current()) return;
      const s = player();
      const was = s.playbackState;
      const song = was?.track_window?.current_track?.name;
      log('sdk', 'dropped off Spotify Connect', s.isLocalActive && was
        ? `while ${was.paused ? 'paused on' : 'playing'} ${song || '?'} at ${Math.round(interpolatedPosition() / 1000)}s${document.hidden ? ', in the background' : ''}`
        : `while not the device playing${document.hidden ? ', in the background' : ''}`);
      if (s.isLocalActive) refreshSoon();
      referee.noteConnection(false);
      markGone();
      // Keep the lock screen, paused, so its play button still reaches Jomify once it reconnects
      if (presence?.getAttribute('src')) setPresence('paused');
      reconnect();
    });

    sdkPlayer.addListener('player_state_changed', (state) => {
      if (!current()) return;
      const s = player();
      const before = s.playbackState;
      if (!state && s.isLocalActive) log('playback', 'this browser stopped being the device playing');
      if (state) {
        const track = state.track_window?.current_track;
        if (track?.uri !== before?.track_window?.current_track?.uri) {
          log('playback', 'now playing', `${track?.name || '?'} by ${track?.artists?.map((a) => a.name).join(', ') || '?'}${state.paused ? ', arrived paused' : ''}`);
          errorSkip.noteTrackChange(track?.uri);
          sleepAtSongChange();
          // The last song of a context was almost over and now something else is on: it ran out
          if (wasNearEnd && (state.context?.uri !== wasNearEnd.contextUri || !state.context?.uri || Date.now() - lastIntentAt > INTENT_WINDOW_MS)) {
            const ended = wasNearEnd; wasNearEnd = null;
            if (Date.now() - lastIntentAt > INTENT_WINDOW_MS) afterContextEnded(ended, state);
          } else if (Date.now() - lastIntentAt < INTENT_WINDOW_MS) {
            s.setAutoplaySource(null);
          }
          // A new song that arrives paused right after the last one was playing: the referee
          // decides whether that was Spotify's slip (it restarts it) or a real pause
          if (state.paused && before && !before.paused) referee.notePaused({ song: track?.name, position: state.position, newSong: true, wasPlaying: true });
        } else if (Boolean(state.paused) !== Boolean(before?.paused)) {
          // Something outside Jomify (Android, another app taking the audio) pausing the music
          // looks exactly like any other pause unless it is marked
          log('playback', state.paused ? 'paused' : 'resumed', `at ${Math.round((state.position || 0) / 1000)}s of ${Math.round((state.duration || 0) / 1000)}s${document.hidden ? ', in the background' : ''}`);
          if (state.paused) referee.notePaused({ song: state.track_window?.current_track?.name, position: state.position, newSong: false, wasPlaying: Boolean(before && !before.paused) });
        }
      }
      if (!state) {
        // The SDK reports null when this device stops being the active one
        if (s.isLocalActive) { s.setIsLocalActive(false); refreshSoon(); referee.noteElsewhere('on another device'); }
        setPresence('off');
        return;
      }
      // A context that ran out with nothing after it: the same song, paused at the start
      if (wasNearEnd && state.paused && (state.position || 0) === 0 && state.track_window?.current_track?.uri === wasNearEnd.trackUri && before && !before.paused) {
        const ended = wasNearEnd; wasNearEnd = null;
        afterContextEnded(ended, state);
      }
      referee.noteLoading(Boolean(state.loading));
      if (!state.paused) referee.notePlaying();
      noteNearEnd(state);
      s.setPlaybackState(state);
      syncMediaSession(state);
      setPresence(state.paused ? 'paused' : 'playing');
      const nowTrack = state.track_window?.current_track;
      if (nowTrack && nowTrack.uri !== before?.track_window?.current_track?.uri) noteNowPlaying(nowTrack);
      if (!s.isLocalActive) {
        log('playback', 'playing on', `${THIS_BROWSER} (this device)`);
        s.setIsLocalActive(true);
        s.setActiveDevice({ id: s.deviceId, name: THIS_BROWSER, type: 'Computer', isLocal: true, supportsVolume: true, volumePercent: null });
      }
    });

    // A browser that cannot run the player and an account that cannot use it are both permanent
    for (const event of ['initialization_error', 'account_error']) {
      sdkPlayer.addListener(event, ({ message }) => fail(`${event}: ${message}`, true));
    }

    // An expired token is not permanent: renew it and reconnect instead of killing the player
    sdkPlayer.addListener('authentication_error', ({ message }) => {
      console.warn('[playback] SDK token rejected; renewing and reconnecting');
      // A token Spotify keeps rejecting must not mean a tight loop of renewals, so the retry
      // waits the same growing delay as any other reconnect
      const delay = reconnectDelay();
      // A renewal that fails because the phone has cut the network (battery saver does that to
      // apps in the background) used to end recovery for good: playback stayed broken until the
      // app was opened again. Only Spotify refusing the refresh token is final.
      ensureFreshToken({ force: true })
        .then(() => reconnect(delay))
        .catch((err) => {
          if (err?.definitive) { fail(`authentication_error: ${message}`); return; }
          log('sdk', 'could not renew the token, will try again', `in ${delay}ms`);
          reconnect(delay);
        });
    });
    sdkPlayer.addListener('playback_error', ({ message }) => {
      console.warn('[playback] SDK playback error:', message);
      const st = player().playbackState;
      const track = st?.track_window?.current_track;
      errorSkip.noteError({ uri: track?.uri, contextUri: st?.context?.uri, song: track?.name, positionMs: interpolatedPosition(), playing: st?.paused === false });
    });
    // The browser refused to start audio (a play command from Spotify's servers counts as
    // autoplay on iOS). The element was activated in the tap that asked for the song, so one
    // resume usually goes through; only if it doesn't is the user asked to tap play.
    sdkPlayer.addListener('autoplay_failed', () => {
      log('sdk', 'browser refused to start audio by itself; retrying');
      sdkPlayer.resume().catch(() => {});
      setTimeout(() => {
        if (player().playbackState?.paused !== false) toast('Tap play to start audio in this browser', { tone: 'info' });
      }, 600);
    });

    reviveLocalPlayer = async () => {
      // Still starting up: the first connect is in flight and has its own deadline
      if (permanentlyFailed || !sdkPlayer || player().sdkStatus === 'loading') return;
      if (player().sdkStatus === 'ready') {
        // Still believed to be connected, which a page that was frozen mid-drop would also
        // believe. Spotify's device list is the only reliable word on whether it is really there.
        const id = player().deviceId;
        if (!id || Date.now() - lastAliveCheckAt < SDK_ALIVE_CHECK_MS) return;
        lastAliveCheckAt = Date.now();
        if ((await refreshDevices()).some(d => d.id === id)) { log('sdk', 'back in the app: player still on Spotify Connect'); return; }
        freshConnect('back in the app: it had silently left Spotify Connect');
      } else {
        // The user is looking at the app, so connect now rather than waiting out a backoff
        freshConnect(`back in the app: it was ${player().sdkStatus}`);
      }
    };

    readyTimer = setTimeout(() => fail('the player did not become ready in time'), SDK_READY_TIMEOUT_MS);
    sdkPlayer.connect().then((ok) => { if (!ok) fail('connect() was refused'); }).catch((err) => fail(String(err)));
    store.setPlayer(sdkPlayer);
  };

  if (!document.getElementById(SDK_SCRIPT_ID)) {
    loadScript();
  } else if (window.Spotify) {
    window.onSpotifyWebPlaybackSDKReady();
  }
}

// Browsers (iOS in particular) only let media start from inside a user gesture. The SDK exposes
// activateElement() for exactly this; it has to run synchronously in the handler, before any
// await. It is called from the first gesture on the page and again at the start of every play
// action, since Safari on iOS can forget the activation between taps. Installed on capture so
// no stopPropagation can hide it.
export function activateLocalPlayer() {
  const s = player();
  const sdkPlayer = s.player;
  if (!sdkPlayer?.activateElement) return;
  // Only worth doing before this browser starts making sound. Called while the SDK is already
  // playing, it re-primes the audio element, which is what made a track run silent and then
  // restart a few seconds later.
  if (s.isLocalActive && s.playbackState && !s.playbackState.paused) return;
  try { sdkPlayer.activateElement(); } catch { /* not fatal */ }
}

function installActivation() {
  if (activationInstalled || typeof document === 'undefined') return;
  activationInstalled = true;
  const onFirstGesture = () => {
    const sdkPlayer = player().player;
    if (!sdkPlayer?.activateElement) return; // keep listening until the player exists
    try { sdkPlayer.activateElement(); } catch { /* not fatal */ }
    document.removeEventListener('pointerdown', onFirstGesture, true);
    document.removeEventListener('keydown', onFirstGesture, true);
  };
  document.addEventListener('pointerdown', onFirstGesture, true);
  document.addEventListener('keydown', onFirstGesture, true);
}

// --- Media Session -------------------------------------------------------------------------
// Lock screen, Bluetooth displays and headset buttons. Only meaningful while this device plays
// audio (the SDK); when playback lives elsewhere the phone has no media session to show.

let mediaSessionInstalled = false;

function installMediaSession() {
  if (mediaSessionInstalled || typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
  mediaSessionInstalled = true;
  const ms = navigator.mediaSession;
  const handlers = [
    ['play', () => { if (player().playbackState?.paused) togglePlay(); }],
    ['pause', () => { if (player().playbackState && !player().playbackState.paused) togglePlay(); }],
    ['previoustrack', () => previous()],
    ['nexttrack', () => next()],
    ['seekto', (d) => { if (typeof d?.seekTime === 'number') seek(d.seekTime * 1000); }],
    ['seekbackward', (d) => seek(Math.max(0, interpolatedPosition() - (d?.seekOffset || 10) * 1000))],
    ['seekforward', (d) => seek(interpolatedPosition() + (d?.seekOffset || 10) * 1000)]
  ];
  for (const [action, handler] of handlers) {
    // A pause from here is the phone's doing (a headset unplugged, another app taking audio),
    // which is worth telling apart from the music simply stopping
    const logged = (details) => { lastIntentAt = Date.now(); log('media session', action); handler(details); };
    // (play and pause reach the referee through togglePlay; a skip or seek from here through next/seek)
    try { ms.setActionHandler(action, logged); } catch { /* action not supported here */ }
  }
}

function syncMediaSession(state) {
  if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
  const ms = navigator.mediaSession;
  const track = state?.track_window?.current_track;
  if (!track) { ms.metadata = null; return; }
  try {
    ms.metadata = new MediaMetadata({
      title: track.name || '',
      artist: (track.artists || []).map(a => a.name).join(', '),
      album: track.album?.name || '',
      artwork: (track.album?.images || [])
        .filter(i => i?.url)
        .map(i => ({ src: i.url, sizes: i.width && i.height ? `${i.width}x${i.height}` : '640x640', type: 'image/jpeg' }))
    });
    ms.playbackState = state.paused ? 'paused' : 'playing';
    if (typeof ms.setPositionState === 'function' && state.duration > 0) {
      ms.setPositionState({ duration: state.duration / 1000, position: Math.min(state.position, state.duration) / 1000, playbackRate: 1 });
    }
  } catch (err) {
    console.debug('[playback] media session update failed:', err?.message || err);
  }
}

// --- Lock screen presence ----------------------------------------------------------------------
// The music plays inside Spotify's player frame, which belongs to another site. Chrome hands the
// notification, the lock screen and headset buttons to the top-most frame that is itself playing
// something, and only to one from the same site as that player (MediaSessionImpl::
// ComputeFrameForRouting). Jomify's page played nothing, so the song details and buttons set
// above were ignored: the notification showed no song, and its buttons went straight to Spotify's
// frame behind Jomify's back. A silent track in Jomify's own page whenever this device is the one
// playing makes Jomify that frame.
//
// Chromium only, which is where that routing applies. iPhones can stop one page's audio when
// another starts, and the music there must not be put at risk for a notification.
const PRESENCE_SUPPORTED = typeof navigator !== 'undefined' && Boolean(navigator.userAgentData) && typeof Audio !== 'undefined';
let presence = null;
let presenceUrl = null;

// Ten seconds of 16-bit silence. Chrome treats anything under five seconds as a sound effect,
// which gets no notification.
function silentTrackUrl(seconds = 10, rate = 8000) {
  const samples = seconds * rate;
  const view = new DataView(new ArrayBuffer(44 + samples * 2));
  const text = (at, value) => [...value].forEach((c, i) => view.setUint8(at + i, c.charCodeAt(0)));
  text(0, 'RIFF'); view.setUint32(4, 36 + samples * 2, true); text(8, 'WAVE');
  text(12, 'fmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, rate, true); view.setUint32(28, rate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  text(36, 'data'); view.setUint32(40, samples * 2, true);
  return URL.createObjectURL(new Blob([view.buffer], { type: 'audio/wav' }));
}

// 'playing' and 'paused' keep Jomify holding the lock screen, so its play button still reaches
// Jomify after a pause. 'off' lets go entirely, for when the music is playing somewhere else.
function setPresence(mode) {
  if (!PRESENCE_SUPPORTED) return;
  if (mode === 'off') {
    if ('mediaSession' in navigator) navigator.mediaSession.playbackState = 'none';
    if (presence?.getAttribute('src')) {
      presence.pause();
      presence.removeAttribute('src');
      presence.load();
    }
    return;
  }
  if (!presence) {
    presence = new Audio();
    presence.loop = true;
  }
  if (!presence.getAttribute('src')) {
    presenceUrl = presenceUrl || silentTrackUrl();
    presence.src = presenceUrl;
  }
  if (mode === 'paused') { presence.pause(); return; }
  if (presence.paused) {
    presence.play().catch((err) => log('media session', 'browser would not let Jomify hold the lock screen', err?.name || err));
  }
}

// --- Lifecycle -----------------------------------------------------------------------------

// While the signal is gone, the bar follows what this browser's player is really doing: it plays
// on through what it has buffered (about 12 s) and then stops, and the bar stops with it
let signalWatch = null;
function followPlayerWithoutSignal() {
  const s = player();
  if (!s.isLocalActive || !s.player?.getCurrentState) return;
  s.player.getCurrentState().then((st) => {
    if (!st || !signalLost()) return;
    usePlayerStore.setState((p) => (p.playbackState ? { playbackState: { ...p.playbackState, position: st.position }, positionAt: Date.now() } : {}));
  }).catch(() => {});
}

// The bar keeps to what this browser's player is really doing, asked every couple of seconds while
// it plays here (Jack, 4 Dec: it ran on with no signal, when nothing had noticed the signal go): a
// drift is corrected, and a position that has stopped moving holds the bar (`stalled`) until it
// moves again
const TRUTH_EVERY_MS = 2000;
let truthTimer = null;
let lastTruth = null;
function checkPlayerTruth() {
  const s = player();
  // the hold is this browser's player's alone: once it isn't the one playing, the bar is the
  // signal's to stop (useProgress)
  if (!s.isLocalActive && s.stalled) usePlayerStore.setState({ stalled: false });
  if (!s.isLocalActive || !s.player?.getCurrentState || s.playbackState?.paused !== false || document.hidden) { lastTruth = null; return; }
  const deadline = new Promise((resolve) => setTimeout(() => resolve('late'), 1500));
  Promise.race([s.player.getCurrentState(), deadline]).then((st) => {
    if (!st || st === 'late' || st.paused) return;
    const moved = lastTruth === null || st.position !== lastTruth;
    lastTruth = st.position;
    const now = player();
    if (!moved) {
      if (!now.stalled) log('playback', 'the player stopped moving while playing; holding the bar', `${Math.round(st.position / 1000)}s`);
      usePlayerStore.setState((p) => ({ stalled: true, playbackState: p.playbackState ? { ...p.playbackState, position: st.position } : p.playbackState, positionAt: Date.now() }));
      return;
    }
    const drift = Math.abs(st.position - interpolatedPosition());
    if (now.stalled || drift > 1200) usePlayerStore.setState((p) => ({ stalled: false, playbackState: p.playbackState ? { ...p.playbackState, position: st.position } : p.playbackState, positionAt: Date.now() }));
  }).catch(() => {});
}

export function startPlaybackController() {
  installSignal();
  clearInterval(truthTimer);
  truthTimer = setInterval(checkPlayerTruth, TRUTH_EVERY_MS);
  useSignal.subscribe((st, prev) => {
    if (st.lost === prev.lost) return;
    clearInterval(signalWatch);
    signalWatch = st.lost ? setInterval(followPlayerWithoutSignal, 1000) : null;
  });
  // back: the player reconnects now rather than at the end of its backoff, and the bar catches up
  onSignalBack(() => {
    reviveLocalPlayer?.();
    refreshSoon();
  });
  referee.installPauseReferee({
    // paused, and not known to be playing on another device (a drop leaves it unknown)
    isPausedHere: () => {
      const s = player();
      if (s.playbackState?.paused !== true) return false;
      return s.isLocalActive || !s.activeDevice || Boolean(s.activeDevice.isLocal);
    },
    // where Spotify says the music is: { elsewhere, name }, or a throw when it can't be asked
    whereIsMusic: async () => {
      const t = token();
      if (!t) throw new Error('signed out');
      const state = await fetchPlayerState(t);
      if (!state) return { elsewhere: false, nothing: true };
      const ours = state.device?.id && state.device.id === player().deviceId;
      return { elsewhere: !ours, name: state.device?.name || null };
    },
    resume: (why) => {
      const s = player();
      const t = token();
      const sdk = localSdk();
      log('pause', 'restarting', why);
      if (sdk && s.isLocalActive) return sdk.resume().catch((err) => log('pause', 'could not restart', err?.message || err));
      if (t && s.deviceId) return resumePlayback(t, s.deviceId).then(confirmPlayback).catch((err) => log('pause', 'could not restart', err?.message || err));
      return undefined;
    }
  });
  // a song the player skipped because the connection went: put back once it returns (errorSkip.js)
  errorSkip.installErrorSkip({
    lastIntentAt: () => lastIntentAt,
    // a pause since the song was lost that must be kept: headphones out, or you
    stoppedOnPurposeSince: (at) => { const c = referee.lastPauseCause(); return c && c.at >= at && (c.cause === 'headphones' || c.cause === 'you') ? `paused since: ${c.cause}` : null; },
    isHere: () => { const s = player(); return Boolean(s.deviceId) && (s.isLocalActive || !s.activeDevice || Boolean(s.activeDevice.isLocal)); },
    restore: async (lost) => {
      const t = token();
      const deviceId = player().deviceId;
      if (!t || !deviceId) throw new Error('not ready');
      if (queueEngine.canResume()) { await queueEngine.restoreLost(lost, deviceId); confirmPlayback(); return; }
      await startPlaybackAt(t, deviceId, { contextUri: lost.contextUri, trackUri: lost.uri, positionMs: lost.positionMs });
      confirmPlayback();
    }
  });
  initLocalPlayer();
  installActivation();
  installMediaSession();
  queueConductor.start();
  queueEngine.start();
  if (!polling) {
    polling = true;
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('pagehide', noteLeftAt);
    refreshRemoteState();
    schedulePoll();
  }
  return () => {
    polling = false;
    clearTimeout(pollTimer);
    queueConductor.stop();
    queueEngine.stop();
    document.removeEventListener('visibilitychange', onVisibilityChange);
    window.removeEventListener('pagehide', noteLeftAt);
  };
}

// --- Actions -------------------------------------------------------------------------------

export function handlePlaybackError(err) {
  if (!err) return;
  log('playback', 'request failed', err.code || err.message);
  if (err.message === 'RATE_LIMITED') {
    // A tap during the cooldown used to do nothing at all, which reads as a broken button
    const until = useUserStore.getState().apiCooldownUntil;
    const seconds = until ? Math.max(1, Math.ceil((until - Date.now()) / 1000)) : 10;
    toast(`Spotify is rate-limiting Jomify. Try again in ${seconds}s`, { tone: 'error' });
    return;
  }
  if (err.code === 'NO_ACTIVE_DEVICE') {
    useUserStore.getState().setDevicePickerOpen(true);
    return;
  }
  if (err.code === 'PREMIUM_REQUIRED') {
    toast('Spotify Premium is needed to control playback', { tone: 'error' });
    return;
  }
  console.error(err);
}

// The device a play request should target, or null after opening the picker so the user can
// choose one. Replaces the old `if (!deviceId) return` guards that silently did nothing.
export function resolvePlaybackDeviceId() {
  const target = pickDevice();
  if (!target) useUserStore.getState().setDevicePickerOpen(true);
  return target;
}

// The device the user last chose. Spotify only reports an active device once it has actually
// started playing, so without this a second tap during those few seconds looked like "nowhere to
// play" all over again and reopened the picker.
let preferredDeviceId = null;

export function rememberDevice(deviceId) {
  if (deviceId) preferredDeviceId = deviceId;
}

// Where a play should go without troubling the user: whatever is already playing, this browser's
// own player, the last device they chose, or the only one there is.
function pickDevice() {
  const direct = resolveDeviceId(player());
  if (direct) return direct;
  const devices = player().devices || [];
  if (preferredDeviceId && devices.some((d) => d.id === preferredDeviceId)) return preferredDeviceId;
  if (devices.length === 1) return devices[0].id;
  return null;
}

// Resolves with this browser's device id once the player has registered, or null if it does not
// within the wait. The store is the only thing that knows, so watch it rather than poll.
function waitForLocalDevice(ms = SDK_WAIT_FOR_DEVICE_MS) {
  const readyId = () => {
    const s = player();
    return s.sdkStatus === 'ready' && s.deviceId ? s.deviceId : null;
  };
  const already = readyId();
  if (already) return Promise.resolve(already);
  if (player().sdkStatus === 'failed' || player().sdkStatus === 'unlisted') return Promise.resolve(null);
  return new Promise((resolve) => {
    const finish = (value) => { clearTimeout(timer); unsubscribe(); resolve(value); };
    const timer = setTimeout(() => finish(null), ms);
    const unsubscribe = usePlayerStore.subscribe(() => {
      const id = readyId();
      if (id) finish(id);
      else if (player().sdkStatus === 'failed' || player().sdkStatus === 'unlisted') finish(null);
    });
  });
}

// --- Starting playback -----------------------------------------------------------------------
// A play request that finds no device used to open the picker and forget the song, so choosing
// a device there merely made it active and silent. The request is parked instead and re-run on
// whichever device is picked; /me/player/play?device_id starts an idle device directly, so no
// transfer is needed first.
let pendingPlay = null;

function parkPlay(play) {
  log('playback', 'no device to play on; asked where to play');
  pendingPlay = play;
  useUserStore.getState().setDevicePickerOpen(true);
}

// `quiet` is for requests that need a device but do not change what is playing, such as adding
// to the queue: they get the same device search, wait and parking, without the song being shown
// as playing or Spotify being asked to confirm a change
export async function playOn(play, { track, quiet = false } = {}) {
  activateLocalPlayer(); // synchronously, while still inside the tap
  if (!token()) return;
  if (!quiet) { player().setAutoplaySource(null); lastIntentAt = Date.now(); localPlayedThisSession = true; referee.noteCommand('play'); }

  // Name the song straight away. Finding a device can take a round trip, and a tap that shows
  // nothing for half a second reads as a button that did not work.
  if (!quiet) showTrackOptimistically(track);

  // This browser's player is on its way back to Spotify Connect: it is the device the user is
  // holding, so wait for it rather than send the music to whatever else happens to be listed
  let target = resolveDeviceId(player());
  if (!target && player().sdkStatus === 'reconnecting') {
    log('playback', "waiting for this browser's player to come back");
    target = await waitForLocalDevice(SDK_RECOVER_WAIT_MS);
  }
  if (!target) target = pickDevice();
  if (!target) {
    // The device list goes stale between plays; ask Spotify before bothering the user, since
    // the answer is often "there is only one, use that"
    await refreshDevices();
    target = pickDevice();
  }
  if (!target) {
    // Just after launch the only device that will ever appear is this browser's own player,
    // still registering with Spotify Connect.
    log('playback', "nowhere to play yet; waiting for this browser's player");
    target = await waitForLocalDevice();
    log('playback', target ? "this browser's player arrived" : "this browser's player did not arrive in time");
  }
  if (!target) { parkPlay(play); return; }

  try {
    await play(target);
    rememberDevice(target);
    // A new context or song may have taken Spotify's queue with it; Jomify's is handed over again
    if (!quiet) queueConductor.onDeviceReset('something new was played');
    if (!quiet) confirmPlayback();
  } catch (err) {
    // Whatever was shown optimistically was a guess; let Spotify correct it
    if (!quiet) refreshSoon();
    if (err?.code !== 'NO_ACTIVE_DEVICE') { handlePlaybackError(err); return; }

    // The device that vanished was this browser's own player: Spotify has forgotten it. Bring it
    // back and play there, instead of asking which device, which is a question with one answer.
    if (target === player().deviceId && reconnectLocalPlayer) {
      log('playback', "this browser's player is not on Spotify Connect; reconnecting it, then playing");
      reconnectLocalPlayer('a play found it missing');
      const fresh = await waitForLocalDevice(SDK_RECOVER_WAIT_MS);
      if (fresh) {
        try {
          await play(fresh);
          rememberDevice(fresh);
          if (!quiet) confirmPlayback();
          return;
        } catch (again) {
          if (again?.code !== 'NO_ACTIVE_DEVICE') { handlePlaybackError(again); return; }
        }
      }
    }

    // Whatever we aimed at has gone away. Forget it, look again, and only ask if there is a
    // real choice to make; this is the loop where picking a device led straight back to the
    // picker on the next tap.
    if (preferredDeviceId === target) preferredDeviceId = null;
    await refreshDevices();
    const retry = pickDevice();
    if (retry && retry !== target) {
      try {
        await play(retry);
        rememberDevice(retry);
        if (!quiet) confirmPlayback();
        return;
      } catch { /* fall through to the picker */ }
    }
    parkPlay(play);
  }
}

export const hasPendingPlay = () => pendingPlay !== null;
export function clearPendingPlay() { pendingPlay = null; }

export async function playPendingOn(deviceId) {
  activateLocalPlayer();
  rememberDevice(deviceId);
  const play = pendingPlay;
  pendingPlay = null;
  if (!play || !deviceId) return false;
  try {
    await play(deviceId);
  } catch (err) {
    handlePlaybackError(err);
    return false;
  }
  if (deviceId !== player().deviceId) player().setIsLocalActive(false);
  setTimeout(refreshRemoteState, 600);
  setTimeout(refreshDevices, 800);
  return true;
}

const localSdk = () => {
  const s = player();
  return s.isLocalActive && s.player ? s.player : null;
};

const patchState = (patch) => {
  const s = player();
  if (s.playbackState) s.setPlaybackState({ ...s.playbackState, position: interpolatedPosition(), ...patch });
};

async function remote(action, optimistic) {
  const t = token();
  if (!t) return;
  if (optimistic) optimistic();
  try {
    await action(t, player().activeDevice?.id || null);
    refreshSoon();
  } catch (err) {
    handlePlaybackError(err);
    refreshSoon();
  }
}

// Listeners told whenever the user pauses through Jomify on this device (the player bar, Zen, a
// key, a media key, the lock screen): the party's watchdog must leave such a pause alone
const userPauseListeners = new Set();
export function onUserPause(fn) { userPauseListeners.add(fn); return () => userPauseListeners.delete(fn); }
let lastUserPauseAt = 0;
export const userPausedAt = () => lastUserPauseAt;

// The song on this browser's player was handed over at launch, before anyone clicked anything.
// Safari won't let a song set up then make sound: resuming it moved the progress bar in silence,
// while Skip, which loads a fresh song after the click, played fine. So the first play after
// opening starts the remembered song afresh, at the remembered position, from the click.
let localPlayedThisSession = false;

export function togglePlay() {
  lastIntentAt = Date.now();
  referee.noteCommand(player().playbackState?.paused === false ? 'pause' : 'play');
  activateLocalPlayer();
  const sdk = localSdk();
  const paused = player().playbackState?.paused ?? true;
  log('transport', paused ? 'play' : 'pause', sdk ? 'this browser' : 'remote device');
  if (!paused) {
    lastUserPauseAt = Date.now();
    userPauseListeners.forEach((fn) => { try { fn(); } catch { /* a listener's problem */ } });
  }
  if (sdk && paused && !localPlayedThisSession && player().playbackState?.track_window?.current_track?.uri) {
    localPlayedThisSession = true;
    log('playback', 'first play since opening: starting the song afresh where it was left');
    const t = token();
    return playOn((deviceId) => startShownSong(t, deviceId));
  }
  if (sdk) {
    localPlayedThisSession = true;
    const asked = lastIntentAt;
    const result = sdk.togglePlay().catch(console.error);
    if (paused) setTimeout(() => verifyLocalResume(asked), LOCAL_RESUME_CHECK_MS);
    return result;
  }
  if (paused) return player().activeDevice ? resumeRemote() : resumeShownSong();
  return remote(pausePlayback, () => patchState({ paused: true }));
}

// Nothing is playing on any device. Spotify drops a session after a while paused, so asking it to
// "resume" finds no device and nothing to resume; start the song on screen, where it was left.
function resumeShownSong() {
  const t = token();
  if (!t) return undefined;
  log('playback', 'nothing active anywhere; starting the song on screen where it was left');
  return playOn((deviceId) => startShownSong(t, deviceId));
}
function startShownSong(t, deviceId) {
  // Jomify's queue knows the song and what follows it; never a playlist "at" a song it may not hold
  if (queueEngine.canResume()) return queueEngine.resumeHere(deviceId, interpolatedPosition());
  const st = player().playbackState;
  const track = st?.track_window?.current_track;
  if (!track?.uri || String(track.uri).startsWith('pending:')) return transferPlayback(t, deviceId, true);
  return startPlaybackAt(t, deviceId, { contextUri: st.context?.uri || null, trackUri: track.uri, positionMs: interpolatedPosition() });
}

// The player's own resume does nothing on a context that has never started: at launch this
// browser is made the device with the last song paused at 0:00, and Play then sat silent while
// Skip worked. Asking Spotify to start playback on this device through the Web API does work.
const LOCAL_RESUME_CHECK_MS = 1500;
function verifyLocalResume(asked) {
  if (lastIntentAt !== asked) return; // something else has been asked for since
  const s = player();
  const t = token();
  if (!t || !s.isLocalActive || !s.deviceId || !s.playbackState?.paused) return;
  log('playback', "this browser's player did not start on its own; asking Spotify to start it here");
  resumePlayback(t, s.deviceId).then(confirmPlayback).catch(handlePlaybackError);
}

// Play on the device Spotify says has the music. At launch that is often a Jomify on another
// device that has since died, or a phone whose app is gone: Spotify still lists it, accepts the
// play command and nothing happens, so the first song shown never played. Check a moment later
// that it really started and, if not, carry on here on this browser's own player.
const RESUME_CHECK_MS = 1800;
async function resumeRemote() {
  const t = token();
  const s = player();
  if (!t) return;
  const target = s.activeDevice?.id || null;
  const asked = lastIntentAt;
  patchState({ paused: false });
  try {
    await resumePlayback(t, target);
  } catch (err) {
    if (err?.code === 'NO_ACTIVE_DEVICE' && hasLocalPlayer()) return playHereInstead('Spotify had no device to play on', (d) => startShownSong(t, d));
    handlePlaybackError(err);
    refreshSoon();
    return;
  }
  refreshSoon();
  setTimeout(async () => {
    if (lastIntentAt !== asked) return; // something else has been asked for since
    // A party speaker (an Alexa group) can take longer than this to start; taking the music off it
    // would start it on this phone instead. The party's own watchdog looks after the speaker.
    const speaker = usePartyStore.getState().party?.speaker;
    if (speaker && (target === speaker.id || s.activeDevice?.name === speaker.name)) return;
    const state = await refreshRemoteState();
    const live = player();
    if (state?.is_playing || live.isLocalActive) return;
    if (hasLocalPlayer()) playHereInstead(`${s.activeDevice?.name || 'the device'} did not start playing`, (d) => transferPlayback(t, d, true));
  }, RESUME_CHECK_MS);
}
const hasLocalPlayer = () => { const s = player(); return Boolean(s.deviceId && (s.sdkStatus === 'ready' || s.sdkStatus === 'reconnecting')); };
// Plays on this browser's own player, bringing it back to Spotify Connect first if Spotify has
// forgotten it. The device picker only opens when the player cannot be brought back at all.
async function playHereInstead(why, play) {
  log('playback', 'playing here instead', why);
  const attempt = async (id) => { await play(id); rememberDevice(id); confirmPlayback(); };
  let id = player().sdkStatus === 'ready' ? player().deviceId : await waitForLocalDevice(SDK_RECOVER_WAIT_MS);
  if (id) {
    try { await attempt(id); return; } catch (err) {
      if (err?.code !== 'NO_ACTIVE_DEVICE') { handlePlaybackError(err); return; }
    }
    reconnectLocalPlayer?.('a play found it missing');
    id = await waitForLocalDevice(SDK_RECOVER_WAIT_MS);
    if (id) {
      try { await attempt(id); return; } catch (err) { handlePlaybackError(err); return; }
    }
  }
  useUserStore.getState().setDevicePickerOpen(true);
}

// The skip itself, with no queue handling: what the conductor uses for a second skip
function skipNow() {
  const sdk = localSdk();
  log('transport', 'next', sdk ? 'this browser' : 'remote device');
  if (sdk) return sdk.nextTrack().catch(console.error);
  return remote(skipToNext);
}
// While a party runs, every Next (the room, the keyboard, the lock screen) goes through the party,
// so the next guest request is handed to Spotify first and the skip lands on it. Without this
// only the party view's Skip did that, and skipping from anywhere else ran through the playlist
// while the requests waited.
let skipHook = null;
export function setSkipHook(fn) { skipHook = fn; }
// A plain skip, for the party's own Skip (which must not come back through the hook)
export function skipRaw() {
  lastIntentAt = Date.now();
  referee.noteCommand('next');
  localPlayedThisSession = true;
  activateLocalPlayer();
  return skipNow();
}

export async function next() {
  if (skipHook) { activateLocalPlayer(); return skipHook(); }
  if (queueEngine.engineOn()) return queueEngine.next();
  lastIntentAt = Date.now();
  referee.noteCommand('next');
  localPlayedThisSession = true;
  activateLocalPlayer();
  // The head of Jomify's queue goes to Spotify first, so the skip lands on it, not on the playlist
  await queueConductor.beforeSkip();
  lastIntentAt = Date.now();
  const done = skipNow();
  queueConductor.afterSkip(() => { lastIntentAt = Date.now(); skipNow(); });
  return done;
}

// Previous restarts the song once it is a few seconds in, and only then goes back a song, as
// Spotify's own apps do. Neither the in-browser player nor the Web API does that by itself: both
// go straight to the previous song (Jack, 16 Oct), so the rule lives here, for every Previous
// (the room, the phone, the lock screen, the keyboard).
const RESTART_AFTER_MS = 3000;
export function previous() {
  lastIntentAt = Date.now();
  localPlayedThisSession = true;
  activateLocalPlayer();
  const sdk = localSdk();
  const st = player().playbackState;
  if (st?.track_window?.current_track && interpolatedPosition() > RESTART_AFTER_MS) {
    log('transport', 'previous: back to the start of the song', sdk ? 'this browser' : 'remote device');
    return seek(0);
  }
  referee.noteCommand('previous');
  log('transport', 'previous', sdk ? 'this browser' : 'remote device');
  if (queueEngine.canGoBack()) return queueEngine.previous();
  if (sdk) return sdk.previousTrack().catch(console.error);
  return remote(skipToPrevious);
}

export function seek(positionMs) {
  referee.noteCommand('seek');
  const sdk = localSdk();
  if (sdk) return sdk.seek(positionMs).catch(console.error);
  return remote((t, d) => seekPlayback(t, positionMs, d), () => patchState({ position: positionMs }));
}

// Slider value 0-100 -> audible level. Locally the cubic curve makes the slider feel linear;
// remote devices take the percentage as-is.
export function setVolume(percent) {
  const clamped = Math.max(0, Math.min(100, Math.round(percent)));
  const s = player();
  if (s.isLocalActive) {
    useUserStore.getState().setSavedVolume(clamped);
    s.player?.setVolume(sliderGain(clamped)).catch(() => {});
    return;
  }
  s.setRemoteVolume(clamped);
  clearTimeout(volumeTimer);
  volumeTimer = setTimeout(() => {
    const t = token();
    if (t) setPlaybackVolume(t, clamped, player().activeDevice?.id || null).catch(handlePlaybackError);
  }, VOLUME_DEBOUNCE_MS);
}

// Shuffle and repeat have no SDK setters; they always go through the Web API, with the flip
// shown immediately and undone if Spotify refuses.
export function setShuffle(on, deviceId = null) {
  const t = token();
  const s = player();
  const nextValue = Boolean(on);
  if (!t || s.isShuffled === nextValue) return Promise.resolve();
  const previous_ = s.isShuffled;
  s.setShufflePending(true);
  s.setShuffle(nextValue);
  return toggleShuffleState(t, deviceId || s.activeDevice?.id || null, nextValue)
    .catch((err) => { handlePlaybackError(err); player().setShuffle(previous_); throw err; })
    .finally(() => { player().setShufflePending(false); if (!player().isLocalActive) refreshSoon(); });
}

export function toggleShuffle() {
  if (queueEngine.engineOn()) { queueEngine.setShuffle(!player().isShuffled); return Promise.resolve(); }
  return setShuffle(!player().isShuffled).catch(() => {});
}

export function cycleRepeat() {
  if (queueEngine.engineOn()) return queueEngine.cycleRepeat();
  const t = token();
  const s = player();
  if (!t) return;
  const previousMode = s.repeatMode;
  const nextMode = (previousMode + 1) % REPEAT_NAMES.length;
  s.setRepeatMode(nextMode);
  setRepeatMode(t, REPEAT_NAMES[nextMode], s.activeDevice?.id || null)
    .catch((err) => { handlePlaybackError(err); player().setRepeatMode(previousMode); });
}

export async function refreshDevices() {
  const t = token();
  if (!t || inCooldown()) return [];
  try {
    const devices = await fetchDevices(t);
    player().setDevices(devices.map(d => ({
      id: d.id,
      name: d.id === player().deviceId ? THIS_BROWSER : d.name,
      type: d.type,
      isActive: Boolean(d.is_active),
      supportsVolume: d.supports_volume !== false,
      volumePercent: d.volume_percent ?? null,
      isLocal: d.id === player().deviceId
    })));
    return player().devices;
  } catch (err) {
    if (err?.message !== 'RATE_LIMITED') console.debug('[playback] device list failed:', err?.message || err);
    return player().devices;
  }
}

export async function transferTo(deviceId, { play } = {}) {
  const t = token();
  if (!t || !deviceId) return;
  rememberDevice(deviceId);
  const s = player();
  const shouldPlay = typeof play === 'boolean' ? play : Boolean(s.playbackState && !s.playbackState.paused);
  try {
    await transferPlayback(t, deviceId, shouldPlay);
    // The SDK announces itself through player_state_changed; anything else shows up on the next poll
    if (deviceId !== s.deviceId) { s.setIsLocalActive(false); }
    setTimeout(refreshRemoteState, 600);
    setTimeout(refreshDevices, 800);
  } catch (err) {
    handlePlaybackError(err);
  }
}

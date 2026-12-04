import { create } from 'zustand';
import { useUserStore } from '../store/userStore';
import { toast } from '../store/toastStore';
import { addTracksToPlaylist, removeTrackFromPlaylist, fetchPlaylistDetails, fetchMoreTracks, toggleTrackLike } from '../services/spotify/api';
import { LIKED_POOL, rollerzSource } from '../views/Library/useSevenView';
import { log } from '../services/debugLog';

// The Sevens control (Jack, 27 Nov): the playing song onto a Seven's pool, or into its batch,
// without leaving the room. A press shortlists into the pool of the Seven last opened; the
// toast offers the batch instead, and Undo. The menu (right-click, or a long press on the phone)
// lists every Seven with Pool and Batch.

// What each pool holds, so the control can show the song is already there: loaded once per
// pool per session, and kept current by the control's own adds and undos
const usePools = create((set) => ({
  pools: {}, // poolId -> array of uris, or 'loading'
  put: (id, uris) => set((s) => ({ pools: { ...s.pools, [id]: uris } }))
}));

// a song the Seven's own page took out of the pool
export function forgetFromPool(poolId, uri) {
  const have = usePools.getState().pools[poolId];
  if (Array.isArray(have)) usePools.getState().put(poolId, have.filter((u) => u !== uri));
}

export function ensurePool(poolId) {
  const { token } = useUserStore.getState();
  if (!token || !poolId || poolId === LIKED_POOL || rollerzSource(poolId) || usePools.getState().pools[poolId]) return;
  usePools.getState().put(poolId, 'loading');
  (async () => {
    const uris = [];
    let page = (await fetchPlaylistDetails(token, poolId)).tracks;
    for (;;) {
      for (const it of page?.items || []) if (it?.track?.uri) uris.push(it.track.uri);
      if (!page?.next) break;
      page = await fetchMoreTracks(token, page.next);
    }
    usePools.getState().put(poolId, uris);
  })().catch((err) => {
    usePools.getState().put(poolId, undefined);
    log('sevens', 'could not read a pool for the Sevens control', err?.message || String(err));
  });
}

const poolHas = (pools, poolId, track) => Array.isArray(pools[poolId]) && pools[poolId].includes(track.uri);

export function sevenName(seven) {
  const { playlists } = useUserStore.getState();
  return playlists.find((p) => p.id === seven.playlistId)?.name || (seven.partnerName ? `Seven with ${seven.partnerName}` : 'the Seven');
}

const activeSevens = (sevens) => (sevens || []).filter((s) => s.active !== false);

// The Seven a press goes to: the one last opened, else the first
export function defaultSeven(state = useUserStore.getState()) {
  const list = activeSevens(state.sevens);
  return list.find((s) => s.playlistId === state.playbackSettings?.lastSeven) || list[0] || null;
}

// The song as the batch keeps it: the player's track carries more than a batch row needs
const plain = (t) => ({
  id: t.id, uri: t.uri, name: t.name, duration_ms: t.duration_ms,
  artists: (t.artists || []).map((a) => ({ id: a.id || (a.uri || '').split(':').pop(), uri: a.uri, name: a.name })),
  album: { id: t.album?.id, uri: t.album?.uri, name: t.album?.name, images: t.album?.images || [] }
});

const inBatch = (state, seven, track) => state.stagedSeven.some((t) => t.uri === track.uri && (t.forPlaylistId ?? seven.playlistId) === seven.playlistId);
const batchCount = (state, seven) => state.stagedSeven.filter((t) => (t.forPlaylistId ?? seven.playlistId) === seven.playlistId).length;
const remember = (seven) => useUserStore.getState().setPlaybackSetting('lastSeven', seven.playlistId);

export function useShortlist(track) {
  const seven = useUserStore((s) => defaultSeven(s));
  const pools = usePools((s) => s.pools);
  const liked = useUserStore((s) => (track?.id ? s.likedTracks[track.id] : undefined));
  const batched = useUserStore((s) => Boolean(seven && track && inBatch(s, seven, track)));
  if (!seven || !track) return { seven: null, inPool: false, inBatch: false };
  const pooled = seven.poolPlaylistId === LIKED_POOL ? liked === true : poolHas(pools, seven.poolPlaylistId, track);
  return { seven, inPool: pooled, inBatch: batched };
}

export function shortlistState(seven, track) {
  const state = useUserStore.getState();
  const pools = usePools.getState().pools;
  return {
    inPool: seven.poolPlaylistId === LIKED_POOL ? state.likedTracks[track.id] === true : poolHas(pools, seven.poolPlaylistId, track),
    inBatch: inBatch(state, seven, track)
  };
}

export async function toBatch(seven, track) {
  const state = useUserStore.getState();
  remember(seven);
  const name = sevenName(seven);
  if (inBatch(state, seven, track)) { toast(`Already in ${name}'s batch`); return; }
  state.addStagedTrack(plain(track), seven.playlistId);
  const n = batchCount(useUserStore.getState(), seven);
  log('sevens', 'shortlisted into a batch', `${track.name} → ${name} (${n})`);
  toast(`In ${name}'s batch · ${n > 7 ? `${n}, ${n - 7} over seven` : `${n} of 7`}`, {
    tone: 'success',
    action: { label: 'Undo', onClick: () => useUserStore.getState().removeStagedTrack(track.uri, seven.playlistId) }
  });
}

export async function toPool(seven, track) {
  const state = useUserStore.getState();
  const { token } = state;
  if (!token || !track?.uri) return;
  remember(seven);
  const name = sevenName(seven);
  const pool = seven.poolPlaylistId;
  const batchAction = () => (inBatch(useUserStore.getState(), seven, track) ? [] : [{ label: 'Put in the batch', onClick: () => toBatch(seven, track) }]);
  // a Rollerz pool is an earlier Seven, not somewhere to add songs: the batch is where they go
  if (rollerzSource(pool)) { toBatch(seven, track); return; }
  if (!pool) {
    toast(`${name} has no pool yet`, { action: { label: 'Choose one', onClick: () => useUserStore.getState().navigateToPlaylist(seven.playlistId) } });
    return;
  }
  if (shortlistState(seven, track).inPool) {
    toast(`Already in ${name}'s pool`, { actions: batchAction() });
    return;
  }
  try {
    if (pool === LIKED_POOL) {
      await toggleTrackLike(token, track.id, false);
      state.setLikedTracks({ [track.id]: true });
    } else {
      await addTracksToPlaylist(token, pool, [track.uri]);
      const have = usePools.getState().pools[pool];
      if (Array.isArray(have)) usePools.getState().put(pool, [...have, track.uri]);
    }
  } catch (err) {
    log('sevens', 'could not shortlist into a pool', err?.message || String(err));
    toast(`Couldn't add it to ${name}'s pool`, { tone: 'error' });
    return;
  }
  log('sevens', 'shortlisted into a pool', `${track.name} → ${name}`);
  const undo = async () => {
    try {
      if (pool === LIKED_POOL) {
        await toggleTrackLike(token, track.id, true);
        useUserStore.getState().setLikedTracks({ [track.id]: false });
      } else {
        await removeTrackFromPlaylist(token, pool, track.uri);
        const have = usePools.getState().pools[pool];
        if (Array.isArray(have)) usePools.getState().put(pool, have.filter((u) => u !== track.uri));
      }
    } catch { toast("Couldn't take it back out", { tone: 'error' }); }
  };
  toast(pool === LIKED_POOL ? `Liked: it's in ${name}'s pool` : `Added to ${name}'s pool`, {
    tone: 'success',
    actions: [...batchAction(), { label: 'Undo', onClick: undo }]
  });
}

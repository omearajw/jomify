import { create } from 'zustand';
import { log } from './debugLog';

// Whether Jomify can reach Spotify (Jack, 27 Nov: when the signal goes, stop the bar, say so, and
// show it is trying to get back and carry on). The browser's own online flag only knows about
// the network cable or the wi-fi, not whether anything answers through it, so a Spotify request
// that gets no answer at all counts as lost too, and any answer counts as back. While lost, a
// tiny request goes out every few seconds until one gets through.

export const useSignal = create(() => ({ lost: false, since: 0, backAt: 0 }));

const PROBE_EVERY_MS = 3000;
const PROBE_TIMEOUT_MS = 4000;
// Any answer from Spotify's host proves the way there is open; no-cors, so even a refusal counts
const PROBE_URL = 'https://api.spotify.com/v1/';

let probeTimer = null;
let installed = false;
const backListeners = new Set();

export const signalLost = () => useSignal.getState().lost;

export function noteSignalLost(why) {
  if (useSignal.getState().lost) return;
  useSignal.setState({ lost: true, since: Date.now() });
  log('signal', 'lost', why);
  probeSoon(PROBE_EVERY_MS);
}

export function noteSignalOk(why) {
  const { lost, since } = useSignal.getState();
  if (!lost) return;
  clearTimeout(probeTimer);
  useSignal.setState({ lost: false, backAt: Date.now() });
  log('signal', 'back', `${why}, after ${Math.round((Date.now() - since) / 1000)}s`);
  for (const fn of backListeners) { try { fn(); } catch (err) { log('signal', 'a reconnect step failed', err?.message || String(err)); } }
}

// Called once each time the signal comes back
export function onSignalBack(fn) {
  backListeners.add(fn);
  return () => backListeners.delete(fn);
}

function probeSoon(delay) {
  clearTimeout(probeTimer);
  probeTimer = setTimeout(async () => {
    if (!useSignal.getState().lost) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) { probeSoon(PROBE_EVERY_MS); return; }
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), PROBE_TIMEOUT_MS);
    try {
      await fetch(PROBE_URL, { mode: 'no-cors', cache: 'no-store', signal: abort.signal });
      noteSignalOk('Spotify answered');
    } catch {
      probeSoon(PROBE_EVERY_MS);
    } finally {
      clearTimeout(timer);
    }
  }, delay);
}

export function installSignal() {
  if (installed || typeof window === 'undefined') return;
  installed = true;
  window.addEventListener('offline', () => noteSignalLost('the browser went offline'));
  // online only means a network is there again; the probe says whether Spotify answers
  window.addEventListener('online', () => { if (useSignal.getState().lost) probeSoon(0); });
  // A phone freezes a page in the background that isn't making sound, and its timers stop (Chrome
  // counts silent audio as silence): the moment it wakes, ask at once rather than at the next tick
  const wake = () => { if (useSignal.getState().lost && !document.hidden) probeSoon(0); };
  document.addEventListener('visibilitychange', wake);
  document.addEventListener('resume', wake);
  window.addEventListener('pageshow', wake);
  if (navigator.onLine === false) noteSignalLost('the browser started offline');
}

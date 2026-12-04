import { useEffect, useState } from 'react';
import { usePlayerStore } from '../store/playerStore';
import { useSignal } from '../services/signal';

// Current position of the playing track, ticking once a second between state updates. Remote
// state only arrives every few seconds, so the position is interpolated from the moment it was
// captured rather than from the last event alone.
export function useProgress() {
  const playbackState = usePlayerStore((s) => s.playbackState);
  const positionAt = usePlayerStore((s) => s.positionAt);
  const paused = playbackState?.paused ?? true;
  const lost = useSignal((s) => s.lost);
  const since = useSignal((s) => s.since);
  const isLocalActive = usePlayerStore((s) => s.isLocalActive);
  // this browser's player has stopped moving while playing (playbackController's check)
  const stalled = usePlayerStore((s) => s.stalled);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (paused) return undefined;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [paused]);

  const duration = playbackState?.duration ?? 0;
  const base = playbackState?.position ?? 0;
  // With no signal the bar stops (Jack, 27 Nov). This browser's own player is asked where it
  // really is each second (it plays on through its buffer, then stops); another device's
  // position stops where it was when the signal went.
  const end = lost ? (isLocalActive ? positionAt : Math.max(positionAt, since)) : Math.max(now, positionAt);
  const elapsed = paused || stalled ? 0 : Math.max(0, end - positionAt);
  const position = duration ? Math.min(duration, base + elapsed) : base + elapsed;

  return { position, duration, paused, track: playbackState?.track_window?.current_track ?? null };
}

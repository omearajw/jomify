import { useEffect, useState } from 'react';
import { useSignal } from '../services/signal';

const BACK_SHOWN_MS = 4000;

// By the progress bar while the signal is gone (Jack, 27 Nov): that it is gone, that Jomify is
// trying, and that the music carries on when it is back; then "Signal back" for a moment.
export default function SignalNotice({ className = '', compact = false }) {
  const lost = useSignal((s) => s.lost);
  const since = useSignal((s) => s.since);
  const backAt = useSignal((s) => s.backAt);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!lost && !(backAt && Date.now() - backAt < BACK_SHOWN_MS)) return undefined;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [lost, backAt]);
  const back = !lost && backAt && now - backAt < BACK_SHOWN_MS;
  if (!lost && !back) return null;
  const secs = Math.max(0, Math.round((now - since) / 1000));
  const forHow = secs < 60 ? `${secs}s` : `${Math.floor(secs / 60)}m ${String(secs % 60).padStart(2, '0')}s`;
  return (
    <div role="status" aria-live="polite" className={`room-mono flex min-w-0 items-center gap-2.5 ${className}`}>
      {lost ? (
        <>
          <span aria-hidden="true" className="flex shrink-0 items-center gap-1">
            {[0, 1, 2].map((k) => <span key={k} className="h-1.5 w-1.5 animate-pulse rounded-full bg-[rgb(240,190,100)]" style={{ animationDelay: `${k * 200}ms` }} />)}
          </span>
          <span className="truncate text-[var(--room-paper)]">Signal lost · reconnecting{compact ? '' : ` · ${forHow}`}</span>
          {!compact && <span className="truncate text-[var(--room-faint)]">plays on when it's back</span>}
        </>
      ) : (
        <span className="truncate text-[var(--room-dim)]">Signal back</span>
      )}
    </div>
  );
}

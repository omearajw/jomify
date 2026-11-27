import { useEffect } from 'react';
import { useUserStore } from '../store/userStore';
import { useShortlist, ensurePool, toPool, sevenName } from './shortlist';

// The Sevens control (Jack, 27 Nov): a press shortlists the playing song into the pool of the
// Seven last opened; right-click (a long press on the phone) opens every Seven with Pool and
// Batch.
export default function SevensButton({ track, size = 17, className = '' }) {
  const { seven, inPool, inBatch } = useShortlist(track);
  const modeOff = useUserStore((s) => (s.playbackSettings?.modesOff || []).includes('sevens'));
  useEffect(() => { if (seven?.poolPlaylistId) ensurePool(seven.poolPlaylistId); }, [seven?.poolPlaylistId]);
  if (!seven || !track?.uri || modeOff) return null;
  const name = sevenName(seven);
  const where = inBatch ? `in ${name}'s batch` : inPool ? `in ${name}'s pool` : null;
  const openMenu = (e) => {
    e.preventDefault();
    const r = e.currentTarget.getBoundingClientRect();
    useUserStore.getState().setContextMenu({ type: 'sevens', track, x: r.left, y: r.bottom + 8 });
  };
  const filled = inPool || inBatch;
  return (
    <button
      type="button"
      onClick={() => toPool(seven, track)}
      onContextMenu={openMenu}
      aria-label={where ? `Shortlisted: ${where}. Right-click for your other Sevens` : `Shortlist for ${name}'s pool. Right-click to choose a Seven or the batch`}
      aria-pressed={filled}
      className={`grid place-items-center transition-colors ${filled ? 'text-[var(--room-paper)]' : 'text-[var(--room-tool)] hover:text-[var(--room-paper)]'} ${className}`}
    >
      {/* drawn as the other controls are (a 24 grid, 2px round strokes): a 7 with a + at its
          top right, the + a tick once the song is shortlisted (Jack, 27 Nov) */}
      <svg aria-hidden="true" viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M2.5 7h11L7 22" />
        {filled ? <path d="m15.5 5 2.5 2.5L22.5 3" /> : <path d="M19 1.5v7M15.5 5h7" />}
      </svg>
    </button>
  );
}

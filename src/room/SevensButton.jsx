import { useEffect } from 'react';
import { useUserStore } from '../store/userStore';
import { useShortlist, ensurePool, toPool, sevenName } from './shortlist';

// The Sevens control (Jack, 27 Nov): a press shortlists the playing song into the pool of the
// Seven last opened; right-click (a long press on the phone) opens every Seven with Pool and
// Batch. A 7 in a square, filled once the song is in that Seven's pool or batch.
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
      className={`grid place-items-center transition-colors ${filled ? 'text-[var(--room-paper)]' : 'text-[var(--room-faint)] hover:text-[var(--room-dim)]'} ${className}`}
    >
      <span
        aria-hidden="true"
        className={`grid place-items-center rounded-[4px] border-[1.5px] border-current font-semibold leading-none ${filled ? 'bg-[var(--room-paper)] text-[#0a0810]' : ''}`}
        style={{ width: size, height: size, fontSize: Math.round(size * 0.62), fontFamily: 'var(--font-room)' }}
      >7</span>
    </button>
  );
}

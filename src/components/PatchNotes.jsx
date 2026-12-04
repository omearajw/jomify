import { useState } from 'react';
import { PATCH_NOTES, usePatchNotes } from '../patchNotes';

// "What's new" (Jack, 4 Dec): after an update, the lines of src/patchNotes.js this person hasn't
// seen, grouped by day, once; "Got it" marks them seen. Settings opens it again with everything.
const SEEN_KEY = 'jomify_seen_notes';
const readSeen = () => { try { return JSON.parse(localStorage.getItem(SEEN_KEY) || 'null'); } catch { return null; } };
const writeSeen = (ids) => { try { localStorage.setItem(SEEN_KEY, JSON.stringify(ids)); } catch { /* blocked */ } };

// A brand-new install has nothing to catch up on: read before the room has written anything, so
// someone who has used Jomify before (the room remembers its layer) still gets the first notes
if (typeof window !== 'undefined' && readSeen() === null) {
  let usedBefore = false;
  try { usedBefore = Boolean(localStorage.getItem('jomify_layer') || localStorage.getItem('jomify_layer_phone')); } catch { /* blocked */ }
  if (!usedBefore) writeSeen(PATCH_NOTES.map((n) => n.id));
}

const KIND = { new: 'New', improved: 'Improved', fixed: 'Fixed' };
const dayOf = (iso) => new Date(`${iso}T12:00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' });

export default function PatchNotes() {
  const openAll = usePatchNotes((s) => s.openAll);
  const closeAll = usePatchNotes((s) => s.close);
  const [seen, setSeen] = useState(() => new Set(readSeen() || []));
  const unseen = PATCH_NOTES.filter((n) => !seen.has(n.id));
  const shown = openAll ? PATCH_NOTES : unseen;
  if (!shown.length) return null;
  const dismiss = () => {
    const all = PATCH_NOTES.map((n) => n.id);
    writeSeen(all);
    setSeen(new Set(all));
    closeAll();
  };
  const days = [...new Set(shown.map((n) => n.date))];
  return (
    <div className="fixed inset-0 z-[10001] flex items-end justify-center bg-black/70 px-4 pb-[env(safe-area-inset-bottom)] sm:items-center sm:py-6" onClick={dismiss}>
      <div role="dialog" aria-modal="true" aria-labelledby="whats-new-title" onClick={(e) => e.stopPropagation()}
        className="ui-plane flex max-h-[80dvh] w-full max-w-md flex-col rounded-t-[10px] p-6 sm:rounded-[6px] sm:p-8" style={{ fontFamily: 'var(--font-room)' }}>
        <div className="mb-4 flex items-start justify-between gap-4">
          <div className="min-w-0">
            <p className="room-mono text-[var(--room-faint)]">{openAll ? 'Everything so far' : 'Since you last looked'}</p>
            <h2 id="whats-new-title" className="mt-2 text-[22px] font-semibold tracking-[-0.02em] text-[var(--room-paper)]">What's new</h2>
          </div>
          <button type="button" onClick={dismiss} className="ui-word shrink-0">Close</button>
        </div>
        <div className="min-h-0 overflow-y-auto overscroll-contain">
          {days.map((d) => (
            <section key={d} className="mb-5">
              <p className="room-mono border-b border-[var(--room-hair)] pb-2 text-[var(--room-faint)]">{dayOf(d)}</p>
              {shown.filter((n) => n.date === d).map((n) => (
                <div key={n.id} className="flex gap-4 border-b border-[var(--room-hair)] py-2.5 text-[13.5px] leading-snug">
                  <span className={`room-mono w-[68px] shrink-0 pt-px ${n.kind === 'new' ? 'text-[var(--room-paper)]' : 'text-[var(--room-dim)]'}`}>{KIND[n.kind] || n.kind}</span>
                  <span className="min-w-0 text-[var(--room-paper)]/90">{n.text}</span>
                </div>
              ))}
            </section>
          ))}
        </div>
        <button type="button" onClick={dismiss} className="ui-pill mt-2 self-end">Got it</button>
      </div>
    </div>
  );
}

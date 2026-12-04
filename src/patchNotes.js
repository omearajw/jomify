import { create } from 'zustand';

// What changed, for the "What's new" pop-up (Jack, 4 Dec). A line is added in the same commit as
// the change it describes, dated the day it ships, newest first. The pop-up shows every line the
// person hasn't seen yet, grouped by day, so there is no release to decide on: whatever was pushed
// since they last looked. Only what someone would notice goes in (new, changed, fixed), in the
// second person; internal work stays out. `id` is permanent: the seen list is kept by it.
export const PATCH_NOTES = [
  { id: '2026-12-04-rollerz-labels', date: '2026-12-04', kind: 'fixed', text: 'Rollerz are labelled when your first batch in a Seven has even one of the other person\'s songs from an earlier Seven, so near-misses are no longer left out.' },
  { id: '2026-12-04-whats-new', date: '2026-12-04', kind: 'new', text: 'This note: after an update, Jomify tells you what changed. Read it again any time from Settings.' },
  { id: '2026-12-04-rollerz', date: '2026-12-04', kind: 'new', text: 'Rollerz: pick your first batch of a new Seven from the other person\'s songs in your last Seven. Earlier Rollerz batches are labelled.' },
  { id: '2026-12-04-partner-songs', date: '2026-12-04', kind: 'new', text: 'Play only the other person\'s songs in a Seven.' },
  { id: '2026-12-04-long-batch', date: '2026-12-04', kind: 'new', text: 'A batch can hold more than seven songs. Send them all, or just the first seven and keep the rest for next time.' },
  { id: '2026-12-04-pool-remove', date: '2026-12-04', kind: 'new', text: 'Take songs out of a Seven\'s pool.' },
  { id: '2026-12-04-liked-tile', date: '2026-12-04', kind: 'new', text: 'Liked Songs is in the library grid.' },
  { id: '2026-12-04-newest-first', date: '2026-12-04', kind: 'improved', text: 'Sevens play newest first, like the date-added sort in Spotify.' },
  { id: '2026-12-04-phone-sheet', date: '2026-12-04', kind: 'improved', text: 'On the phone, half and full show the same page: half is a compact version you can work in, full has everything.' },
  { id: '2026-12-04-signal', date: '2026-12-04', kind: 'improved', text: 'When the signal drops, the progress bar stops, Jomify says it\'s reconnecting, and the music picks up again when it\'s back.' },
  { id: '2026-12-04-pale-covers', date: '2026-12-04', kind: 'fixed', text: 'The controls are readable over pale album covers.' }
];

// Settings' "What's new" opens the pop-up with every line (src/components/PatchNotes.jsx)
export const usePatchNotes = create((set) => ({ openAll: false, showAll: () => set({ openAll: true }), close: () => set({ openAll: false }) }));

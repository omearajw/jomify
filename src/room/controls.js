import { useUserStore } from '../store/userStore';

// The playback controls Settings can take away (Jack, 27 Nov), kept apart for the computer's
// room and the phone's now-playing screen. Play itself always stays. What is off is listed, so a
// control added later starts on.
export const CONTROLS = {
  desktop: [
    { id: 'like', label: 'Heart' },
    { id: 'add', label: 'Add to playlist' },
    { id: 'sevens', label: 'Sevens' },
    { id: 'shuffle', label: 'Shuffle' },
    { id: 'previous', label: 'Previous' },
    { id: 'next', label: 'Next' },
    { id: 'repeat', label: 'Repeat' },
    { id: 'lyrics', label: 'Lyrics' },
    { id: 'volume', label: 'Volume' },
    { id: 'devices', label: 'Devices' }
  ],
  phone: [
    { id: 'like', label: 'Heart' },
    { id: 'add', label: 'Add to playlist' },
    { id: 'sevens', label: 'Sevens' },
    { id: 'shuffle', label: 'Shuffle' },
    { id: 'previous', label: 'Previous' },
    { id: 'next', label: 'Next' },
    { id: 'repeat', label: 'Repeat' },
    { id: 'lyrics', label: 'Lyrics' },
    { id: 'volume', label: 'Volume' },
    { id: 'devices', label: 'Devices' }
  ]
};

const NONE = [];

export function useControlsOff(where) {
  return useUserStore((s) => s.playbackSettings?.controlsOff?.[where]) || NONE;
}

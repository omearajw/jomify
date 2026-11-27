import { create } from 'zustand';

let nextId = 1;

export const useToastStore = create((set) => ({
  toasts: [],

  // `action` is an optional { label, onClick } button (an Undo, usually), or `actions` a few of
  // them (the Sevens control's "Put in the batch" and Undo); such a toast stays up a little
  // longer so there is time to press one
  show: (message, { tone = 'info', duration, action = null, actions = null } = {}) => {
    const id = nextId++;
    const buttons = actions?.length ? actions : action ? [action] : [];
    set((state) => ({ toasts: [...state.toasts, { id, message, tone, actions: buttons }] }));
    setTimeout(() => {
      set((state) => ({ toasts: state.toasts.filter(t => t.id !== id) }));
    }, duration ?? (buttons.length ? 6000 : 3500));
    return id;
  },

  dismiss: (id) => set((state) => ({ toasts: state.toasts.filter(t => t.id !== id) }))
}));

// Callable from anywhere, including non-React code
export const toast = (message, options) => useToastStore.getState().show(message, options);

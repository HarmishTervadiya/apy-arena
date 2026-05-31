import { create } from "zustand";
import { persist } from "zustand/middleware";

interface AuthState {
  authed: boolean;
  checking: boolean;
  token: string | null;
  setAuthed: (v: boolean) => void;
  setChecking: (v: boolean) => void;
  setToken: (t: string | null) => void;
}

export const useAuthStore = create<AuthState>()(
  persist(
    (set) => ({
      authed: false,
      checking: true,
      token: null,
      setAuthed: (v: boolean) => set({ authed: v }),
      setChecking: (v: boolean) => set({ checking: v }),
      setToken: (t: string | null) => set({ token: t }),
    }),
    {
      name: "aegis-auth",
      partialize: (state) => ({ token: state.token }), // only persist the token
    },
  ),
);

import { create } from "zustand";

// Which problems the LeetCode stats count: the core library, or that plus the unseen problems you have explored.
export type Scope = "core" | "all";
const SCOPE_KEY = "lc-scope";
// Read after mount (see ScopeToggle), so the server render and the first client render agree.
export const savedScope = (): Scope => {
  try { return window.localStorage.getItem(SCOPE_KEY) === "all" ? "all" : "core"; } catch { return "core"; }
};

// Cross-cutting UI state that no single page owns: which dialog is open, the page coach, the palette.
interface UiState {
  paletteOpen: boolean;
  cookieOpen: boolean;
  quickStartOpen: boolean;
  pageCoachOpen: boolean;
  scope: Scope;
  setPalette: (v: boolean) => void;
  setCookie: (v: boolean) => void;
  setQuickStart: (v: boolean) => void;
  setPageCoach: (v: boolean) => void;
  setScope: (v: Scope) => void;
}

export const useUi = create<UiState>((set) => ({
  paletteOpen: false, cookieOpen: false, quickStartOpen: false, pageCoachOpen: false, scope: "core",
  setPalette: (v) => set({ paletteOpen: v }),
  setCookie: (v) => set({ cookieOpen: v }),
  setQuickStart: (v) => set({ quickStartOpen: v }),
  setPageCoach: (v) => set({ pageCoachOpen: v }),
  setScope: (v) => { try { window.localStorage.setItem(SCOPE_KEY, v); } catch { /* per-browser nicety */ } set({ scope: v }); },
}));

import { useSyncExternalStore } from "react";

export type Preferences = {
  mode: "auto" | "codex" | "claude" | "off";
  theme: "auto" | "dark" | "light";
  swatches: boolean;
  codex: string;
  claude: string;
  recent: number;
};
const storageKey = "fork.highlighter.v1";
const defaults: Preferences = {
  mode: "auto",
  theme: "auto",
  swatches: true,
  codex: "",
  claude: "",
  recent: 3,
};
const listeners = new Set<() => void>();
const changes = () => listeners.forEach((listener) => listener());
function load(): Preferences {
  try {
    const p = JSON.parse(localStorage.getItem(storageKey) || "{}");
    return {
      mode: ["auto", "codex", "claude", "off"].includes(p.mode) ? p.mode : "auto",
      theme: ["dark", "light"].includes(p.theme) ? p.theme : "auto",
      swatches: p.swatches !== false,
      codex: typeof p.codex === "string" ? p.codex : "",
      claude: typeof p.claude === "string" ? p.claude : "",
      recent: Number.isInteger(p.recent) && p.recent >= 1 && p.recent <= 20 ? p.recent : 3,
    };
  } catch {
    return defaults;
  }
}
let stored = load();
let since = typeof performance === "undefined" ? Date.now() : performance.timeOrigin;
export const automaticSince = () => since;
function replace(next: Preferences) {
  if (next.mode !== stored.mode || next.codex !== stored.codex || next.claude !== stored.claude) {
    since = Date.now();
  }
  stored = next;
}
if (typeof window !== "undefined")
  window.addEventListener("storage", (event) => {
    if (event.key !== storageKey) return;
    replace(load());
    changes();
  });
export function updateHighlighter(changeset: Partial<Preferences>) {
  replace({ ...stored, ...changeset });
  try {
    localStorage.setItem(storageKey, JSON.stringify(stored));
  } catch {
    /* Use in-memory settings. */
  }
  changes();
}
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
export const preferences = () => stored;
export const usePreferences = () => useSyncExternalStore(subscribe, preferences, () => defaults);

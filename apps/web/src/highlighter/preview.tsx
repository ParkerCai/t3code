import type { Preferences } from "./preferences";
import { T } from "gt-react";
import "./highlighter.css";

export function HighlightPreview({ theme }: { theme: Preferences["theme"] }) {
  return (
    <span
      data-reply-highlighter={theme}
      className="inline-flex flex-wrap items-center gap-x-3 gap-y-1 text-xs font-medium"
    >
      <span
        className="rounded-xs px-1 font-semibold"
        style={{ color: "#111", background: "#ffe066" }}
      >
        <T>Your decision</T>
      </span>
      <span style={{ color: "var(--reply-highlight-key)" }}>
        <T>Key result</T>
      </span>
      <span style={{ color: "var(--reply-highlight-warn)" }}>
        <T>Warning</T>
      </span>
      <span style={{ color: "var(--reply-highlight-done)" }}>
        <T>Verified</T>
      </span>
    </span>
  );
}

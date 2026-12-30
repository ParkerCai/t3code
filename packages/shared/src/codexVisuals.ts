import { codexFileCitationMarkdown, resolveCodexFileCitationLink } from "./codexFileCitations.ts";
import { endsInsideCodeFence } from "./codexQuestionBlocks.ts";
import { fileBasename, isWindowsAbsolutePath } from "./path.ts";

/** An HTML page Codex saved on the environment and placed in its reply. */
export interface CodexVisual {
  readonly path: string;
  readonly title: string;
}

export type CodexVisualSegment =
  | { readonly kind: "markdown"; readonly markdown: string; readonly offset: number }
  | { readonly kind: "visual"; readonly visual: CodexVisual; readonly offset: number };

const NAME = "\uE200visualize\uE202";
const REFERENCE = /^[ \t]*\uE200visualize\uE202(\{.*\})\uE201[ \t]*$/gm;
const UNFINISHED_REFERENCE = /(?:^|\n)[ \t]*\uE200[^\uE201\n]*$/;

function readVisual(json: string): CodexVisual | null {
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null) return null;
  const { path, title } = value as Record<string, unknown>;
  if (
    typeof path !== "string" ||
    !(path.startsWith("/") || isWindowsAbsolutePath(path)) ||
    !/\.html?$/i.test(path)
  ) {
    return null;
  }
  return {
    path,
    title:
      (typeof title === "string" ? title.trim() : "") ||
      fileBasename(path).replace(/\.html?$/i, ""),
  };
}

function findVisuals(markdown: string) {
  if (!markdown.includes(NAME)) return [];
  return [...markdown.matchAll(REFERENCE)].flatMap((match) => {
    const visual = readVisual(match[1]!);
    return visual === null || endsInsideCodeFence(markdown.slice(0, match.index))
      ? []
      : [{ visual, start: match.index, end: match.index + match[0].length }];
  });
}

/**
 * A reply as its Markdown and the visuals between it. While the reply streams, a reference that
 * has not fully arrived is left out.
 */
export function splitCodexVisuals(
  markdown: string,
  streaming = false,
): ReadonlyArray<CodexVisualSegment> {
  const shown = streaming ? markdown.replace(UNFINISHED_REFERENCE, "") : markdown;
  const segments: CodexVisualSegment[] = [];
  let cursor = 0;
  const pushMarkdown = (end: number) => {
    const text = shown.slice(cursor, end);
    if (text.trim()) segments.push({ kind: "markdown", markdown: text, offset: cursor });
  };
  for (const { visual, start, end } of findVisuals(shown)) {
    pushMarkdown(start);
    segments.push({ kind: "visual", visual, offset: start });
    cursor = end;
  }
  if (segments.length === 0) return [{ kind: "markdown", markdown: shown, offset: 0 }];
  pushMarkdown(shown.length);
  return segments;
}

function replaceVisuals(
  markdown: string,
  replacement: (visual: CodexVisual, length: number) => string,
): string {
  let result = "";
  let cursor = 0;
  for (const { visual, start, end } of findVisuals(markdown)) {
    result += markdown.slice(cursor, start) + replacement(visual, end - start);
    cursor = end;
  }
  return result + markdown.slice(cursor);
}

/** The reply with each visual's reference as spaces, so every offset into it stays valid. */
export const blankCodexVisuals = (markdown: string) =>
  replaceVisuals(markdown, (_, length) => " ".repeat(length));

/** The reply with each visual as a link to its file, for text that cannot show it. */
export const linkCodexVisuals = (markdown: string) =>
  replaceVisuals(markdown, ({ path, title }) => {
    const link = resolveCodexFileCitationLink({ path });
    return link === null ? title : codexFileCitationMarkdown({ ...link, label: title });
  });

import { codexFileCitationMarkdown, resolveCodexFileCitationLink } from "./codexFileCitations.ts";
import { endsInsideCodeFence } from "./codexQuestionBlocks.ts";
import { fileBasename, isWindowsAbsolutePath } from "./path.ts";

/** An HTML page Codex saved on the environment and placed in its reply. */
export interface CodexVisual {
  readonly path: string;
  readonly title: string;
}

export const CODEX_VISUAL_DIRECTIVE = "codex-visual";
export const CODEX_VISUAL_HAST_PROPERTY = "dataCodexVisual";

const NAME = "\uE200visualize\uE202";
/** Starts a placeholder's index, so one that the reply itself writes out stays text. */
const PLACED = "\uE200";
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

function replaceVisuals(
  markdown: string,
  replacement: (visual: CodexVisual, written: string) => string,
): string {
  let result = "";
  let cursor = 0;
  for (const { visual, start, end } of findVisuals(markdown)) {
    result += markdown.slice(cursor, start) + replacement(visual, markdown.slice(start, end));
    cursor = end;
  }
  return result + markdown.slice(cursor);
}

/** The reply with each visual's reference as spaces, so every offset into it stays valid. */
export const blankCodexVisuals = (markdown: string) =>
  replaceVisuals(markdown, (_, written) => " ".repeat(written.length));

/**
 * The reply with each visual's reference as a block directive that names its index in `visuals`.
 * It is as long as the reference, so every offset stays valid. While the reply streams, a
 * reference that has not fully arrived is left out.
 */
export function placeCodexVisuals(markdown: string, streaming = false) {
  const visuals: CodexVisual[] = [];
  const shown = streaming ? markdown.replace(UNFINISHED_REFERENCE, "") : markdown;
  const placed = replaceVisuals(shown, (visual, written) => {
    const indent = written.slice(0, written.length - written.trimStart().length);
    const index = visuals.push(visual) - 1;
    return `${indent}::${CODEX_VISUAL_DIRECTIVE}{index=${PLACED}${index}}`.padEnd(written.length);
  });
  return { markdown: placed, visuals };
}

export function codexVisualIndexFromHastProperties(
  properties: Readonly<Record<string, unknown>> | null | undefined,
): number | null {
  const index = properties?.[CODEX_VISUAL_HAST_PROPERTY];
  return typeof index === "string" && /^\uE200\d+$/.test(index)
    ? Number(index.slice(PLACED.length))
    : null;
}

/** The reply with each visual as a link to its file, for text that cannot show it. */
export const linkCodexVisuals = (markdown: string) =>
  replaceVisuals(markdown, ({ path, title }) => {
    const link = resolveCodexFileCitationLink({ path });
    return link === null ? title : codexFileCitationMarkdown({ ...link, label: title });
  });

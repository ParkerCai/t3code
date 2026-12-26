import type { OrchestrationV2ProjectedTurnItem } from "@t3tools/contracts/orchestrationV2";
import type { Preferences } from "./preferences";

type Message = Extract<OrchestrationV2ProjectedTurnItem["item"], { type: "assistant_message" }>;

export function finishedReply(entry: OrchestrationV2ProjectedTurnItem | undefined): Message | null {
  const item = entry?.item;
  if (
    entry?.visibility !== "local" ||
    item?.type !== "assistant_message" ||
    item.streaming ||
    item.status !== "completed" ||
    item.delivery === "async" ||
    item.phase === "commentary" ||
    item.phase === "partial_answer"
  )
    return null;
  return item;
}

export function providerFor(mode: Preferences["mode"], driver?: string) {
  if (mode === "off") return null;
  if (mode !== "auto") return mode;
  if (driver === "codex") return "codex";
  if (driver === "claudeAgent" || driver === "claude") return "claude";
  return null;
}

// The palette follows the author of the reply, even when another model selects its quotes.
export function themeFor({ theme, mode }: Pick<Preferences, "theme" | "mode">, driver?: string) {
  if (theme !== "auto") return theme;
  const codex = driver === undefined ? mode === "auto" || mode === "codex" : driver === "codex";
  return codex ? "light" : "auto";
}

export function requestBefore(
  items: readonly OrchestrationV2ProjectedTurnItem[],
  message: Message,
) {
  for (let i = items.findLastIndex(({ item }) => item.id === message.id) - 1; i >= 0; i--) {
    const entry = items[i]!;
    if (entry.item.type !== "user_message") continue;
    if (entry.visibility !== "local" || entry.sourceThreadId !== message.threadId) return "";
    return entry.item.text.slice(0, 4000);
  }
  return "";
}

export function recentReplies(items: readonly OrchestrationV2ProjectedTurnItem[], count: number) {
  const replies: Message[] = [];
  const seen = new Set<string>();
  let runless = false;
  for (let i = items.length - 1; i >= 0 && replies.length < count; i--) {
    const entry = items[i]!;
    const item = entry.item;
    if (item.type === "user_message") runless = false;
    if (item.type !== "assistant_message" || item.delivery === "async") continue;
    if (item.runId ? seen.has(item.runId) : runless) continue;
    if (item.runId) seen.add(item.runId);
    else runless = true;
    const reply = finishedReply(entry);
    if (reply && reply.text.trim().length >= 80 && reply.text.length <= 48_000) replies.push(reply);
  }
  return replies;
}

export function parseHighlightCommand(text: string, recent = 3) {
  const input = text.trim();
  if (/^\/highlight-preview$/i.test(input)) return "preview";
  if (!/^\/highlight(?:\s|$)/i.test(input)) return null;
  const match = input.match(/^\/highlight(?:\s+([0-9]{1,2}))?$/i);
  const count = Number(match?.[1] ?? recent);
  return match && count >= 1 && count <= 20 ? count : "invalid";
}

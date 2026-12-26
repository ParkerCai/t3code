import { describe, expect, it } from "vite-plus/test";
import type { OrchestrationV2ProjectedTurnItem } from "@t3tools/contracts/orchestrationV2";
import {
  finishedReply,
  parseHighlightCommand,
  providerFor,
  recentReplies,
  requestBefore,
  themeFor,
} from "./rules";

function row(id: string, overrides: Record<string, unknown> = {}) {
  return {
    visibility: "local",
    sourceThreadId: "t",
    item: {
      id,
      runId: "r1",
      threadId: "t",
      status: "completed",
      type: "assistant_message",
      text: "A".repeat(80),
      streaming: false,
      ...overrides,
    },
  } as unknown as OrchestrationV2ProjectedTurnItem;
}
describe("reply selection", () => {
  it("parses only the two local commands and bounds the cost of a backfill", () => {
    expect(parseHighlightCommand("/highlight")).toBe(3);
    expect(parseHighlightCommand("  /highlight  10 ")).toBe(10);
    expect(parseHighlightCommand("/highlight 0")).toBe("invalid");
    expect(parseHighlightCommand("/highlight 21")).toBe("invalid");
    expect(parseHighlightCommand("/highlight the failing rows")).toBe("invalid");
    expect(parseHighlightCommand("/highlight-preview")).toBe("preview");
    expect(parseHighlightCommand("/highlighter foo")).toBeNull();
    expect(parseHighlightCommand("How does /highlight work?")).toBeNull();
  });
  it("does not switch providers implicitly", () => {
    expect(providerFor("auto", "codex")).toBe("codex");
    expect(providerFor("auto", "claudeAgent")).toBe("claude");
    expect(providerFor("auto", "custom")).toBeNull();
    expect(providerFor("off", "codex")).toBeNull();
    expect(providerFor("codex", "claudeAgent")).toBe("codex");
  });
  it("uses Codex colors in auto mode and keeps Claude and explicit overrides independent", () => {
    const automatic = { mode: "auto", theme: "auto" } as const;
    expect(themeFor(automatic, "codex")).toBe("light");
    expect(themeFor(automatic, "claudeAgent")).toBe("auto");
    expect(themeFor({ ...automatic, mode: "codex" }, "claude")).toBe("auto");
    expect(themeFor({ ...automatic, mode: "claude" }, "codex")).toBe("light");
    expect(themeFor({ ...automatic, theme: "dark" }, "codex")).toBe("dark");
    expect(themeFor({ ...automatic, theme: "light" }, "claudeAgent")).toBe("light");
    expect(themeFor(automatic)).toBe("light");
    expect(themeFor({ ...automatic, mode: "codex" })).toBe("light");
    expect(themeFor({ ...automatic, mode: "claude" })).toBe("auto");
  });
  it("skips unfinished, inherited, asynchronous, partial and non-terminal replies", () => {
    const first = row("first");
    const last = row("last");
    expect(recentReplies([first, last, row("later", { runId: "r2", streaming: true })], 3)).toEqual(
      [last.item],
    );
    expect(recentReplies([first, row("short", { text: "ok" })], 2)).toHaveLength(0);
    expect(finishedReply({ ...last, visibility: "inherited" })).toBeNull();
    for (const overrides of [
      { phase: "partial_answer" },
      { phase: "commentary" },
      { status: "failed" },
      { delivery: "async" },
    ]) {
      expect(finishedReply(row("skip", overrides))).toBeNull();
    }
  });
  it("pairs only with the preceding local prompt and caps its length", () => {
    const answer = row("a");
    const request = row("q", { type: "user_message", text: "x".repeat(4500) });
    expect(requestBefore([request, answer], finishedReply(answer)!)).toBe("x".repeat(4000));
    expect(
      requestBefore([{ ...request, visibility: "inherited" }, answer], finishedReply(answer)!),
    ).toBe("");
    expect(requestBefore([answer, request], finishedReply(answer)!)).toBe("");
  });
});

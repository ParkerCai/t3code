import { describe, expect, it } from "vite-plus/test";

import { linkCodexVisuals, placeCodexVisuals } from "./codexVisuals.ts";
import { readAloudText } from "./readAloud.ts";
import { searchableMessageSegments } from "./threadFindText.ts";

const reference = (value: unknown) => `\uE200visualize\uE202${JSON.stringify(value)}\uE201`;
const CUBE = reference({ path: "/work/cube.html" });
const cube = { path: "/work/cube.html", title: "cube" };

describe("placeCodexVisuals", () => {
  it("replaces each reference with a directive of the same length", () => {
    const titled = reference({ path: "C:\\work\\plan.htm", title: "Floor plan" });
    const reply = `Before.\n${CUBE}\n- item\n  ${titled}\n\nAfter.`;
    const placed = placeCodexVisuals(reply);
    expect(placed.markdown).toHaveLength(reply.length);
    expect(placed.markdown.replace(/ +$/gm, "")).toBe(
      "Before.\n::codex-visual{index=\uE2000}\n- item\n  ::codex-visual{index=\uE2001}\n\nAfter.",
    );
    expect(placed.visuals).toEqual([cube, { path: "C:\\work\\plan.htm", title: "Floor plan" }]);
  });

  it.each([
    `Inline ${CUBE} text`,
    `\`\`\`\n${CUBE}\n\`\`\``,
    reference({ path: "cube.html" }),
    reference({ path: "/work/secrets.txt" }),
    "\uE200visualize\uE202{\uE201",
  ])("leaves %j as written", (reply) => {
    expect(placeCodexVisuals(reply)).toEqual({ markdown: reply, visuals: [] });
  });

  it("hides a reference until all of it has streamed", () => {
    for (let length = 1; length < CUBE.length; length += 1) {
      const { markdown, visuals } = placeCodexVisuals(`Here:\n${CUBE.slice(0, length)}`, true);
      expect([markdown.trimEnd(), visuals]).toEqual(["Here:", []]);
    }
    expect(placeCodexVisuals(`Here:\n${CUBE}`, true).visuals).toEqual([cube]);
  });
});

it("reads, finds and copies a reply without the visual's reference", () => {
  const text = `Here it is.\n\n${CUBE}\n\nDone.`;
  expect(readAloudText(text, true)).toBe("Here it is.\nDone.");
  expect(searchableMessageSegments({ role: "assistant", text, streaming: false })?.join(" ")).toBe(
    "Here it is. Done.",
  );
  expect(linkCodexVisuals(text)).toBe("Here it is.\n\n[cube](</work/cube.html>)\n\nDone.");
});

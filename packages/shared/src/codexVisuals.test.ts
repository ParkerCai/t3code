import { describe, expect, it } from "vite-plus/test";

import { linkCodexVisuals, splitCodexVisuals } from "./codexVisuals.ts";
import { readAloudText } from "./readAloud.ts";
import { searchableMessageSegments } from "./threadFindText.ts";

const reference = (value: unknown) => `\uE200visualize\uE202${JSON.stringify(value)}\uE201`;
const CUBE = reference({ path: "/work/cube.html" });
const cube = { path: "/work/cube.html", title: "cube" };

describe("splitCodexVisuals", () => {
  it("places each visual between the text around it and keeps every offset", () => {
    const titled = reference({ path: "C:\\work\\plan.htm", title: "Floor plan" });
    const reply = `Before.\n${CUBE}\n\nBetween.\n\n${titled}`;
    const segments = splitCodexVisuals(reply);
    expect(segments).toEqual([
      { kind: "markdown", markdown: "Before.\n", offset: 0 },
      { kind: "visual", visual: cube, offset: reply.indexOf(CUBE) },
      { kind: "markdown", markdown: "\n\nBetween.\n\n", offset: reply.indexOf("\n\nBetween") },
      {
        kind: "visual",
        visual: { path: "C:\\work\\plan.htm", title: "Floor plan" },
        offset: reply.indexOf(titled),
      },
    ]);
  });

  it.each([
    `Inline ${CUBE} text`,
    `\`\`\`\n${CUBE}\n\`\`\``,
    reference({ path: "cube.html" }),
    reference({ path: "/work/secrets.txt" }),
    "\uE200visualize\uE202{\uE201",
  ])("leaves %j as written", (reply) => {
    expect(splitCodexVisuals(reply)).toEqual([{ kind: "markdown", markdown: reply, offset: 0 }]);
  });

  it("hides a reference until all of it has streamed", () => {
    const opening = { kind: "markdown", markdown: "Here:\n", offset: 0 };
    for (let length = 1; length < CUBE.length; length += 1) {
      expect(splitCodexVisuals(`Here:\n${CUBE.slice(0, length)}`, true)).toMatchObject([
        { kind: "markdown", markdown: expect.stringMatching(/^Here:\n?$/) },
      ]);
    }
    expect(splitCodexVisuals(`Here:\n${CUBE}`, true)).toEqual([
      opening,
      { kind: "visual", visual: cube, offset: opening.markdown.length },
    ]);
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

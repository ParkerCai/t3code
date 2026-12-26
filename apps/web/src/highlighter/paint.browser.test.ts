import { toHtml } from "hast-util-to-html";
import { expect, it, vi } from "vite-plus/test";
import { wordsHast } from "../markdown/wordsHast";
import { attachHighlighter } from "./paint";
import { themeFor } from "./rules";
import "./highlighter.css";

function painted(name: string) {
  return [...(CSS.highlights.get("reply-" + name) ?? [])].map((range) => range.toString());
}

function fixture(html: string) {
  const root = document.createElement("div");
  root.innerHTML = html;
  document.body.append(root);
  return { root, [Symbol.dispose]: () => root.remove() };
}

it("colors quotes across inline Markdown and numbered options, leaving code blocks and tables alone", () => {
  using row = fixture(
    "<p>The bug is in <code>parse()</code>: it misses <b>tabs</b>.</p>" +
      '<p><a href="/docs">Tests</a> passed.</p><p>Which fix?</p>' +
      "<ol><li>Patch the regex.</li><li>Rewrite the parser.</li></ol>" +
      '<div class="chat-markdown-codeblock"><pre>Warnings #111111</pre></div>' +
      "<table><tbody><tr><td>Other warnings #222222</td></tr></tbody></table>",
  );
  const before = row.root.innerHTML;
  const dispose = attachHighlighter(row.root, {
    theme: "auto",
    colorCodes: true,
    quotes: [
      { mark: "key", text: "The bug is in parse(): it misses **tabs**." },
      { mark: "done", text: "[Tests](/docs) passed." },
      { mark: "decide", text: "Which fix? 1. Patch the regex. 2. Rewrite the parser." },
      { mark: "warn", text: "Warnings #111111" },
      { mark: "warn", text: "Other warnings #222222" },
    ],
  });
  try {
    expect(painted("key")).toEqual(["The bug is in parse(): it misses tabs."]);
    expect(painted("done")).toEqual(["Tests passed."]);
    expect(painted("decide")).toEqual(["Which fix?", "Patch the regex.", "Rewrite the parser."]);
    expect(painted("warn")).toEqual([]);
    expect(painted("swatch-111111")).toEqual([]);
    expect(painted("swatch-222222")).toEqual([]);
    expect(row.root.innerHTML).toEqual(before);
  } finally {
    dispose?.();
  }
});

it.each([false, true])(
  "keeps the green conclusion after a Markdown table (repeated in table: %s)",
  (repeated) => {
    const done =
      "The second run produces the same estimate within noise on both samples.";
    const markdown = [
      "Results are stable.",
      "**Comparison**",
      "| Capture | Result |\n| --- | --- |\n| 1 | " + (repeated ? done : "Within noise") + " |",
      done + " The next sentence is plain.",
      "Choose a camera.",
    ].join("\n\n");
    const tree = wordsHast(markdown, {
      math: false,
      breaks: false,
      escapeHtml: false,
      insights: true,
      questions: true,
      extensions: {},
    });
    using row = fixture(toHtml(tree));
    expect(row.root.querySelector("table")).not.toBeNull();
    row.root.style.colorScheme = "dark";
    const dispose = attachHighlighter(row.root, {
      theme: themeFor({ theme: "auto", mode: "auto" }, "codex"),
      colorCodes: false,
      quotes: [
        { mark: "key", text: "Results are stable." },
        { mark: "done", text: done },
        { mark: "decide", text: "Choose a camera." },
      ],
    });
    try {
      expect(painted("key")).toEqual(["Results are stable."]);
      expect(painted("done")).toEqual([done]);
      expect(painted("decide")).toEqual(["Choose a camera."]);
      const range = [...CSS.highlights.get("reply-done")!][0]!;
      expect(range.startContainer.parentElement?.localName).toBe("p");
      expect(range.startContainer.parentElement?.textContent).toBe(
        done + " The next sentence is plain.",
      );
      const style = (mark: string) =>
        getComputedStyle(range.startContainer.parentElement!, "::highlight(reply-" + mark + ")");
      expect(style("key").color).toBe("rgb(0, 102, 204)");
      expect(style("done").color).toBe("rgb(18, 160, 94)");
      expect(style("decide").backgroundColor).toBe("rgb(255, 224, 102)");
    } finally {
      dispose?.();
    }
  },
);

it("restores replaced ranges without removing another row's swatches on unmount", async () => {
  using first = fixture("<p>Use <code>#0066cc80</code> or rgb(300, 1, 2).</p>");
  using second = fixture("<p>Use rgba(0, 102, 204, 0.5).</p>");
  const dispose1 = attachHighlighter(first.root, { theme: "dark", quotes: [], colorCodes: true });
  const dispose2 = attachHighlighter(second.root, { theme: "light", quotes: [], colorCodes: true });
  try {
    expect(painted("swatch-0066CC")).toEqual(["#0066cc80", "rgba(0, 102, 204, 0.5)"]);
    first.root.textContent = "Use #FFE066.";
    await vi.waitFor(() => expect(painted("swatch-FFE066")).toEqual(["#FFE066"]));
    expect(painted("swatch-0066CC")).toEqual(["rgba(0, 102, 204, 0.5)"]);
  } finally {
    dispose1?.();
    dispose2?.();
  }
  expect(CSS.highlights.has("reply-swatch-0066CC")).toBe(false);
  expect(CSS.highlights.has("reply-swatch-FFE066")).toBe(false);
});

import {
  COLORS,
  colorOf,
  lettersOf,
  locate,
  widen,
  type Mark,
  type Quote,
} from "@t3tools/shared/highlighter/marks";
import { THREAD_FIND_BLOCK_TAGS } from "@t3tools/shared/threadFindBlockTags";

export interface HighlightOptions {
  readonly quotes: readonly Quote[];
  readonly colorCodes: boolean;
  readonly theme: "auto" | "dark" | "light";
  readonly streaming?: boolean | undefined;
}

// Keep find, citations and the active spoken word above all persistent highlights.
const priority = { done: -8, key: -7, warn: -6, decide: -5, swatch: -4 };
const skip =
  "svg,script,style,button,[role=button],[role=toolbar],[hidden],[aria-hidden=true],.sr-only," +
  "[data-thread-find-ignore],[data-footnote-ref],[data-footnote-backref],[data-markdown-math],.katex";
const swatchStyles = new WeakMap<Highlight, HTMLStyleElement>();

interface Run {
  text: string;
  nodes: Text[];
}

// Walk the rendered Markdown. A run can span links, inline code and emphasis. Avoid
// traversing the thousands of syntax spans that a single fenced block can contain.
function readRuns(root: HTMLElement, includeFences: boolean) {
  const runs: Run[] = [];
  let active: Run | undefined;
  const visit = (node: Node) => {
    if (node.nodeType === 3) {
      const text = node as Text;
      if (!text.length) return;
      if (!active) {
        active = { text: "", nodes: [] };
        runs.push(active);
      }
      active.text += text.data;
      active.nodes.push(text);
      return;
    }
    if (node.nodeType !== 1) return;
    const element = node as HTMLElement;
    if (element.matches(skip)) {
      active = undefined;
      return;
    }
    if (element.matches("pre, table, .chat-markdown-codeblock, [data-language]")) {
      active = undefined;
      // Preserve the words for a quote spanning this block, but never paint them.
      if (includeFences) {
        runs.push({ text: (element.querySelector("pre") ?? element).textContent ?? "", nodes: [] });
      }
      return;
    }
    const block = THREAD_FIND_BLOCK_TAGS.has(element.localName);
    if (block) active = undefined;
    for (let child = element.firstChild; child; child = child.nextSibling) visit(child);
    if (block) active = undefined;
  };
  visit(root);
  return runs;
}

function rangeOf(run: Run, start: number, end: number) {
  let offset = 0;
  let range: Range | undefined;
  for (const node of run.nodes) {
    const next = offset + node.length;
    if (!range && start < next) {
      range = node.ownerDocument.createRange();
      range.setStart(node, start - offset);
    }
    if (range && end <= next) {
      range.setEnd(node, end - offset);
      return range;
    }
    offset = next;
  }
  return undefined;
}

function matchQuotes(
  runs: Run[],
  quotes: readonly Quote[],
  add: (range: Range, mark: Mark) => void,
) {
  let letters = "";
  const offsets: number[] = [];
  const spans = runs.map((run) => {
    const first = letters.length;
    if (run.nodes.length) {
      let index = 0;
      for (const char of run.text) {
        const lower = lettersOf(char);
        for (let n = 0; n < lower.length; n++) offsets[letters.length + n] = index;
        letters += lower;
        index += char.length;
      }
    } else {
      letters += lettersOf(run.text);
    }
    return { run, first, end: letters.length };
  });
  for (const quote of quotes) {
    const display = quote.text.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1");
    let match = locate(letters, display);
    for (const { run, first, end } of spans) {
      if (!match || first >= match[1]) break;
      if (first === end || end <= match[0]) continue;
      if (!run.nodes.length) {
        // A table or code sample may repeat a conclusion also stated in the prose.
        if (first <= match[0] && match[1] <= end) {
          const next = locate(letters.slice(end), display);
          match = next && [end + next[0], end + next[1]];
        }
        continue;
      }
      const [from, to] = widen(
        run.text,
        offsets[Math.max(first, match[0])]!,
        offsets[Math.min(end, match[1]) - 1]!,
      );
      const range = rangeOf(run, from, to);
      if (range) add(range, quote.mark);
    }
  }
}

function inkOn(color: string) {
  const channel = (at: number) => {
    const c = Number.parseInt(color.slice(at, at + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5) > 0.18 ? "#111" : "#fff";
}

function paint(root: HTMLElement, { quotes, colorCodes, theme }: HighlightOptions) {
  const doc = root.ownerDocument;
  const view = doc.defaultView!;
  const registry = view.CSS.highlights;
  const painted: { name: string; highlight: Highlight; range: Range }[] = [];
  const add = (range: Range, mark: Mark | "swatch", color?: string) => {
    const name = color ? "reply-swatch-" + color.slice(1) : "reply-" + mark;
    let highlight = registry.get(name);
    if (!highlight) {
      highlight = new view.Highlight();
      highlight.priority = priority[mark];
      registry.set(name, highlight);
      if (color) {
        // colorOf always returns normalized six-digit hex. Never inject raw reply text.
        const style = doc.createElement("style");
        style.textContent =
          `[data-reply-highlighter]::highlight(${name}),[data-reply-highlighter] ::highlight(${name})` +
          `{color:${inkOn(color)};background-color:${color};text-shadow:none}`;
        doc.head.append(style);
        swatchStyles.set(highlight, style);
      }
    }
    highlight.add(range);
    painted.push({ name, highlight, range });
  };
  const runs = readRuns(root, quotes.length > 0);
  if (quotes.length) matchQuotes(runs, quotes, add);
  if (colorCodes) {
    let count = 0;
    for (const run of runs) {
      if (!run.nodes.length) continue;
      for (const match of run.text.matchAll(COLORS)) {
        if (count >= 128) break;
        const color = colorOf(match[0]);
        if (!color) continue;
        const range = rangeOf(run, match.index, match.index + match[0].length);
        if (!range) continue;
        add(range, "swatch", color);
        count++;
      }
      if (count >= 128) break;
    }
  }
  if (painted.length) root.dataset.replyHighlighter = theme;
  return () => {
    for (const { name, highlight, range } of painted) {
      highlight.delete(range);
      if (highlight.size === 0) {
        if (registry.get(name) === highlight) registry.delete(name);
        swatchStyles.get(highlight)?.remove();
      }
    }
    if (painted.length) delete root.dataset.replyHighlighter;
  };
}

export function attachHighlighter(root: HTMLElement, options: HighlightOptions) {
  const view = root.ownerDocument.defaultView;
  if (
    !view?.CSS?.highlights ||
    !view.Highlight ||
    (!options.colorCodes && !options.quotes.length)
  ) {
    return;
  }
  let clear = paint(root, options);
  let timer: number | undefined;
  // Markdown can resolve after the row mounts or be replaced while streaming.
  const observer = new view.MutationObserver(() => {
    if (timer !== undefined) return;
    timer = view.setTimeout(
      () => {
        timer = undefined;
        clear();
        clear = paint(root, options);
      },
      options.streaming ? 240 : 0,
    );
  });
  observer.observe(root, { childList: true, characterData: true, subtree: true });
  return () => {
    observer.disconnect();
    view.clearTimeout(timer);
    clear();
  };
}

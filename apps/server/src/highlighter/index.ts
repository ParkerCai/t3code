// oxlint-disable effecttsgo/node-builtin-import -- The on-disk selector cache also runs in CLI-only tests outside the T3 server runtime.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import {
  readLine,
  locate,
  tableSummaries,
  type Mark,
  type Quote,
} from "@t3tools/shared/highlighter/marks";
import { ask } from "@t3tools/shared/highlighter/select";
import { defaultModel, runCli, selectWithSubscription, type Provider, type Run } from "./Cli.ts";

type Selection = {
  readonly provider: Provider;
  readonly request: string;
  readonly reply: string;
  readonly model?: string | undefined;
  readonly cachedOnly?: boolean | undefined;
  readonly manual?: boolean | undefined;
};
type Range = { mark: Mark; start: number; end: number };
type Cache = Map<string, Range[]>;
const KEEP = 500;
const MAX_LENGTH = 48_000;
const MAX_PENDING = 8;
const MAX_CLI_RUNS = 2;

function isRange(value: unknown): value is Range {
  if (!value || typeof value !== "object") return false;
  const { mark, start, end } = value as Partial<Range>;
  return (
    (mark === "decide" || mark === "key" || mark === "warn" || mark === "done") &&
    typeof start === "number" &&
    Number.isInteger(start) &&
    start >= 0 &&
    typeof end === "number" &&
    Number.isInteger(end) &&
    end > start &&
    end <= MAX_LENGTH &&
    end - start <= 600
  );
}

// Normalize formatting once per paragraph so cached ranges contain only displayed characters.
function displayText(reply: string) {
  return reply
    .split(/\r?\n/)
    .map((line) =>
      line.length > 4096
        ? line
        : readLine(line)
            .spans.map((span) => span.text)
            .join(""),
    )
    .join("\n");
}

// Cache positions rather than prompts or the model's quotes, which can include secrets.
function rangesFor(reply: string, quotes: Quote[]): Range[] {
  const ranges: Range[] = [];
  let plain: { text: string; positions: number[] } | undefined;
  for (const { text, mark } of quotes) {
    const start = reply.indexOf(text);
    let range = { mark, start, end: start + text.length };
    if (start < 0) {
      // Models often copy visible text without Markdown delimiters.
      if (!plain) {
        const positions: number[] = [];
        let letters = "";
        for (const match of reply.matchAll(/[\p{L}\p{N}]/gu)) {
          const ch = match[0];
          const lower = ch.toLowerCase();
          letters += lower;
          for (let i = 0; i < lower.length; i++)
            positions.push(match.index + Math.min(i, ch.length - 1));
        }
        plain = { text: letters, positions };
      }
      const found = locate(plain.text, text);
      if (!found) continue;
      range = {
        mark,
        start: plain.positions[found[0]]!,
        end: plain.positions[found[1] - 1]! + 1,
      };
    }
    if (
      !isRange(range) ||
      ranges.some(
        (r) =>
          (mark === "key" && r.mark === "key") ||
          (r.mark === mark && r.start === range.start && r.end === range.end),
      )
    )
      continue;
    ranges.push(range);
  }
  return ranges;
}

// A comparison can have a separate headline, a measured result and a decision.
// Recover a skipped measurement on both fresh and cached selections without a second call.
const measuredAgreement =
  /\b(?:same|equivalent|unchanged|match(?:es|ed)?|agree(?:s|d)?)\b.{0,100}\bwithin (?:the )?(?:(?:experimental|measurement|statistical|run-to-run) )?(?:noise|error bars|margin of error)\b/i;
const uncertain =
  /\b(?:if|unless|whether|may|might|could|would|should|will|must|expect\w*|plan\w*|predict\w*|assum\w*|seems?|unconfirmed|unverified|not|no|never|cannot|failed|without|but|except)\b|n['’]t\b/i;

function restore(raw: string, plain: string, ranges: Range[]): Quote[] {
  const quotes = ranges.flatMap(({ mark, start, end }) =>
    end <= plain.length ? [{ mark, text: plain.slice(start, end) }] : [],
  );
  if (
    quotes.length < 1 ||
    quotes.length >= 3 ||
    quotes.some((q) => q.mark === "done") ||
    !raw.includes("|") ||
    !measuredAgreement.test(plain)
  )
    return quotes;
  for (const paragraph of tableSummaries(raw)) {
    const sentence = /^[^.!?]{1,260}\.(?=\s|$)/.exec(paragraph)?.[0];
    if (!sentence || !measuredAgreement.test(sentence) || uncertain.test(sentence)) continue;
    const start = plain.indexOf(sentence);
    if (
      start < 0 ||
      start !== plain.lastIndexOf(sentence) ||
      ranges.some((r) => r.start < start + sentence.length && start < r.end)
    )
      continue;
    quotes.push({ mark: "done", text: sentence });
    break;
  }
  return quotes;
}

async function load(path: string): Promise<Cache> {
  const cache: Cache = new Map();
  try {
    if ((await NodeFSP.stat(path)).size > 512 * 1024) return cache;
    const rows: unknown = JSON.parse(await NodeFSP.readFile(path, "utf8"));
    if (!Array.isArray(rows)) return cache;
    for (const row of rows.slice(-KEEP)) {
      if (!Array.isArray(row)) continue;
      const [key, ranges] = row;
      if (
        typeof key === "string" &&
        /^[a-f0-9]{64}$/.test(key) &&
        Array.isArray(ranges) &&
        ranges.length <= 12 &&
        ranges.every(isRange)
      ) {
        cache.set(
          key,
          ranges.map(({ mark, start, end }) => ({ mark, start, end })),
        );
      }
    }
  } catch {
    // Loading a missing or damaged cache never blocks a chat.
  }
  return cache;
}

async function persist(path: string, cache: Cache) {
  const next = path + "." + NodeCrypto.randomUUID();
  try {
    await NodeFSP.writeFile(next, JSON.stringify([...cache]), { mode: 0o600, flag: "wx" });
    await NodeFSP.rename(next, path);
  } catch {
    await NodeFSP.unlink(next).catch(() => undefined);
  }
}

export function createHighlighter({ dataDir, run = runCli }: { dataDir: string; run?: Run }) {
  const dir = NodePath.join(dataDir, "highlighter");
  const path = NodePath.join(dir, "ranges-v1.json");
  const pending = new Map<string, Promise<Quote[]>>();
  // A row can mount repeatedly as the user scrolls. Keep only hashes of failed requests.
  const retryAfter = new Map<string, number>();
  const queue: Array<() => void> = [];
  const lifetime = new AbortController();
  let loading: Promise<Cache> | undefined;
  let writing = Promise.resolve();
  let active = 0;

  async function compute(
    key: string,
    cache: Cache,
    provider: Provider,
    model: string,
    input: string,
    reply: string,
  ) {
    if (active >= MAX_CLI_RUNS) await new Promise<void>((ready) => queue.push(ready));
    else active++;
    try {
      if (lifetime.signal.aborted) return [];
      const signal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(35_000)]);
      await NodeFSP.mkdir(dir, { recursive: true, mode: 0o700 });
      const picks = await selectWithSubscription(run, provider, model, input, dir, signal);
      if (!picks || signal.aborted) return [];
      const plain = displayText(reply);
      const ranges = rangesFor(plain, picks);
      if (picks.length > 0 && ranges.length === 0) return [];
      cache.set(key, ranges);
      if (cache.size > KEEP) cache.delete(cache.keys().next().value!);
      writing = writing.then(() => persist(path, cache));
      await writing;
      return restore(reply, plain, ranges);
    } catch {
      // Do not relay CLI errors: they can include user text, login details and paths.
      return [];
    } finally {
      if (!cache.has(key) && !lifetime.signal.aborted) {
        retryAfter.set(key, performance.now() + 60_000);
        if (retryAfter.size > KEEP) retryAfter.delete(retryAfter.keys().next().value!);
      }
      const next = queue.shift();
      if (next) next();
      else active--;
      pending.delete(key);
    }
  }

  async function select({
    provider,
    model,
    request,
    reply,
    cachedOnly,
    manual,
  }: Selection): Promise<Quote[]> {
    if (
      lifetime.signal.aborted ||
      (provider !== "claude" && provider !== "codex") ||
      reply.length > MAX_LENGTH ||
      reply.trim().length < 80
    )
      return [];
    const name = model?.trim() || defaultModel[provider];
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/.test(name)) return [];
    const input = ask(request, reply);
    const key = NodeCrypto.createHash("sha256")
      .update(JSON.stringify([provider, name, input]))
      .digest("hex");
    const cache = await (loading ??= load(path));
    const saved = cache.get(key);
    if (saved) return restore(reply, displayText(reply), saved);
    const current = pending.get(key);
    if (current) return current;
    if (cachedOnly || lifetime.signal.aborted || pending.size >= MAX_PENDING) return [];
    if (!manual && (retryAfter.get(key) ?? 0) > performance.now()) return [];
    retryAfter.delete(key);
    const task = compute(key, cache, provider, name, input, reply);
    pending.set(key, task);
    return task;
  }

  return { select, dispose: () => lifetime.abort() };
}

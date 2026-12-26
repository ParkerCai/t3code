// oxlint-disable effecttsgo/node-builtin-import -- These tests inspect real cache files in isolated temporary directories.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { expect, it } from "vite-plus/test";

import { type Run, resolveProgram, subscriptionEnvironment } from "./Cli.ts";
import { createHighlighter } from "./index.ts";

const message = {
  provider: "codex" as const,
  request: "Which package is failing? " + "secret-request".repeat(400),
  reply:
    "The **missing package** caused the build failure. I corrected the import and verified that all 42 tests pass.",
};
const cached = { ...message, cachedOnly: true };
const login = { ok: true, stdout: "", stderr: "Logged in using ChatGPT\n" };
const answer = {
  ok: true,
  stdout: JSON.stringify([
    { mark: "key", quote: "The missing package" },
    { mark: "key", quote: "build failure" },
    { mark: "other", quote: "corrected" },
    { mark: "warn", quote: "invented warning" },
    { mark: "done", quote: "all 42 tests pass" },
  ]),
  stderr: "",
};
const expected = [
  { mark: "key", text: "The missing package" },
  { mark: "done", text: "all 42 tests pass" },
];

async function fixture() {
  const dataDir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "highlighter-"));
  return {
    dataDir,
    path: NodePath.join(dataDir, "highlighter", "ranges-v1.json"),
    async [Symbol.asyncDispose]() {
      await NodeFSP.rm(dataDir, { recursive: true, force: true });
    },
  };
}

it("can use the managed Codex install without a global CLI", async () => {
  await using files = await fixture();
  const program = NodePath.join(files.dataDir, "managed", "codex.exe");
  expect(await resolveProgram("codex", { PATH: files.dataDir }, async () => program)).toBe(program);
});

it.skipIf(NodePath.sep !== "\\")("resolves npm shims without starting a shell", async () => {
  await using files = await fixture();
  const env = { PATH: files.dataDir, PATHEXT: ".EXE;.CMD" };
  for (const provider of ["codex", "claude"] as const) {
    await NodeFSP.writeFile(NodePath.join(files.dataDir, provider + ".cmd"), "exit /b 1");
    const entry = NodePath.join(
      files.dataDir,
      "node_modules",
      provider === "codex"
        ? "@openai/codex/bin/codex.js"
        : "@anthropic-ai/claude-code/bin/claude.exe",
    );
    await NodeFSP.mkdir(NodePath.dirname(entry), { recursive: true });
    await NodeFSP.writeFile(entry, "");
    expect(await resolveProgram(provider, env)).toBe(entry);
  }
});

it("uses stdin and isolated CLI authentication, deduplicates simultaneous requests and stores only offsets", async () => {
  await using files = await fixture();
  const calls: Parameters<Run>[] = [];
  const run: Run = async (...args) => {
    calls.push(args);
    return args[1][0] === "login" ? login : answer;
  };
  const worker = createHighlighter({ dataDir: files.dataDir, run });
  expect(await worker.select(cached)).toEqual([]);
  expect(await worker.select({ ...message, reply: "Done." })).toEqual([]);
  expect(await worker.select({ ...message, model: "--help" })).toEqual([]);
  expect(calls).toHaveLength(0);

  const picks = await Promise.all([worker.select(message), worker.select(message)]);
  expect(picks).toEqual([expected, expected]);
  expect(calls).toHaveLength(2);
  const [provider, args, input, cwd] = calls[1]!;
  expect(provider).toBe("codex");
  expect(args).toEqual(
    expect.arrayContaining([
      "exec",
      "--ephemeral",
      "read-only",
      "--ignore-user-config",
      "features.hooks=false",
      "features.shell_tool=false",
      "features.apps=false",
      "features.plugins=false",
      "-",
    ]),
  );
  expect(args.join(" ")).not.toMatch(/secret-request|missing package/);
  expect(input).toContain(message.reply);
  expect(input.length).toBeLessThan(4300);
  expect(cwd).toBe(NodePath.join(files.dataDir, "highlighter"));
  const persisted = await NodeFSP.readFile(files.path, "utf8");
  expect(persisted).not.toMatch(/secret-request|missing|42 tests/);
  expect(JSON.parse(persisted)).toHaveLength(1);

  const restarted = createHighlighter({ dataDir: files.dataDir, run });
  expect(await restarted.select(cached)).toEqual(expected);
  expect(await restarted.select({ ...cached, request: "Other context" })).toEqual([]);
  expect(await restarted.select({ ...cached, provider: "claude" })).toEqual([]);
  expect(calls).toHaveLength(2);
});

it("keeps the verified result below a table on a fresh selection and a cache-only reopen", async () => {
  await using files = await fixture();
  const headline = "The shorter run was faster.";
  const decision = "Which change should I keep?";
  const result = "The second run produces the same estimate within noise on both samples.";
  const table = "| Run | Time |\n| --- | --- |\n| A | 10 |\n| B | 8 |";
  const picks = [
    { mark: "key", text: headline },
    { mark: "decide", text: decision },
  ];
  let calls = 0;
  const run: Run = async (_provider, _args, stdin) => {
    calls++;
    if (!stdin) return login;
    return {
      ...answer,
      stdout: JSON.stringify(picks.map(({ mark, text }) => ({ mark, quote: text }))),
    };
  };
  const worker = createHighlighter({ dataDir: files.dataDir, run });
  const input = (body: string) => ({ ...message, reply: [headline, body, decision].join("\n\n") });
  const sample = input(table + "\n\n" + result + " Only one baseline was run.");
  const wanted = [...picks, { mark: "done", text: result }];
  expect(await worker.select(sample)).toEqual(wanted);
  const restarted = createHighlighter({ dataDir: files.dataDir, run });
  expect(await restarted.select({ ...sample, cachedOnly: true })).toEqual(wanted);
  expect(calls).toBe(2);
  for (const body of [
    table + "\n\nThe outputs should match within noise.",
    table + "\n\nThe outputs did not match within measurement noise.",
    table + "\n\n> " + result,
    table + "\n\n`" + result + "`",
    "~~~\n" + table + "\n\n" + result + "\n~~~",
    table + "\n| A | " + result + " |",
  ])
    expect(await worker.select(input(body))).toEqual(picks);
  const alternative = "Both runs matched within the margin of error.";
  expect(await worker.select(input(table + "\n\n" + alternative))).toContainEqual({
    mark: "done",
    text: alternative,
  });
});

it("does not forward API credentials, launch flags or unverified subscription prompts", async () => {
  await using files = await fixture();
  const env = subscriptionEnvironment({
    PATH: "bin",
    USERPROFILE: "home",
    NODE_OPTIONS: "--import=untrusted",
    OPENAI_API_KEY: "secret",
    CODEX_API_KEY: "secret",
    ANTHROPIC_API_KEY: "secret",
    ANTHROPIC_BASE_URL: "https://example.org",
    CLAUDE_CODE_OAUTH_TOKEN: "secret",
  });
  expect(env).toEqual({ PATH: "bin", USERPROFILE: "home" });
  const sent: string[] = [];
  const run: Run = async (provider, _args, stdin) => {
    sent.push(stdin);
    const stdout =
      provider === "codex"
        ? "Logged in using API key"
        : JSON.stringify({ loggedIn: true, authMethod: "api_key" });
    return { ok: true, stdout, stderr: "" };
  };
  const worker = createHighlighter({ dataDir: files.dataDir, run });
  expect(await worker.select(message)).toEqual([]);
  expect(await worker.select({ ...message, provider: "claude" })).toEqual([]);
  expect(sent).toEqual(["", ""]);
});

it("isolates the Claude side call from installed hooks and retries unavailable Haiku only within Claude", async () => {
  await using files = await fixture();
  const calls: Parameters<Run>[] = [];
  const run: Run = async (...args) => {
    calls.push(args);
    if (!args[2])
      return { ok: true, stdout: '{"loggedIn":true,"authMethod":"claude.ai"}', stderr: "" };
    if (args[1].includes("haiku")) return answer;
    return { ok: false, stdout: "", stderr: "model_not_found" };
  };
  const worker = createHighlighter({ dataDir: files.dataDir, run });
  expect(await worker.select({ ...message, provider: "claude" })).toEqual(expected);
  expect(calls).toHaveLength(3);
  for (const [provider, args] of calls.slice(1)) {
    expect(provider).toBe("claude");
    expect(args).toEqual(
      expect.arrayContaining([
        "--safe-mode",
        "--restricted",
        "--strict-mcp-config",
        "--no-session-persistence",
        "--disallowedTools",
        "mcp__*",
        "dontAsk",
      ]),
    );
    expect(args[args.indexOf("--tools") + 1]).toBe("");
  }
});

it("backs off after invalid output, lets a manual retry through and evicts the oldest pick", async () => {
  await using files = await fixture();
  await NodeFSP.mkdir(NodePath.join(files.dataDir, "highlighter"));
  const prior = Array.from({ length: 500 }, (_, i) => [i.toString(16).padStart(64, "0"), []]);
  await NodeFSP.writeFile(files.path, JSON.stringify(prior));
  let replies = 0;
  const run: Run = async (_provider, _args, stdin) => {
    if (!stdin) return login;
    replies++;
    return replies === 1 ? { ok: true, stdout: "not valid JSON", stderr: "" } : answer;
  };
  const worker = createHighlighter({ dataDir: files.dataDir, run });
  expect(await worker.select(message)).toEqual([]);
  expect(await worker.select(message)).toEqual([]);
  expect(replies).toBe(1);
  expect(await worker.select({ ...message, manual: true })).toEqual(expected);
  expect(replies).toBe(2);
  const after = JSON.parse(await NodeFSP.readFile(files.path, "utf8"));
  expect(after).toHaveLength(500);
  expect(after[0]).toEqual(prior[1]);
});

it("limits outstanding calls and drops queued jobs on disposal", async () => {
  await using files = await fixture();
  const ready = Promise.withResolvers<void>();
  let starts = 0;
  const run: Run = async (_provider, _args, _stdin, _cwd, signal) => {
    if (++starts === 2) ready.resolve();
    await new Promise<void>((resolve) =>
      signal.addEventListener("abort", () => resolve(), { once: true }),
    );
    return { ok: false, stdout: "", stderr: "" };
  };
  const worker = createHighlighter({ dataDir: files.dataDir, run });
  const pending = Array.from({ length: 12 }, (_, i) =>
    worker.select({ ...message, request: String(i) }),
  );
  await ready.promise;
  worker.dispose();
  expect(await Promise.all(pending)).toEqual(pending.map(() => []));
  expect(starts).toBe(2);
});

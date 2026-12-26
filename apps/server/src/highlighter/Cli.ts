// oxlint-disable effecttsgo/node-builtin-import -- execFile bounds output and accepts a shared AbortSignal for both native CLIs.
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import { SpawnExecutableResolution } from "@t3tools/shared/shell";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import { resolveClaudeSdkExecutablePath } from "../provider/Drivers/ClaudeExecutable.ts";
import type { Quote } from "@t3tools/shared/highlighter/marks";
import { ALIAS, MODEL, readQuotes, SELECT } from "@t3tools/shared/highlighter/select";

export type Provider = "codex" | "claude";
export type Run = (
  provider: Provider,
  args: string[],
  input: string,
  cwd: string,
  signal: AbortSignal,
) => Promise<{ stdout: string; stderr: string; ok: boolean }>;

export function subscriptionEnvironment(source: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  // Never forward an API key, endpoint override, remote agent, hook or T3 credential.
  const allowed =
    /^(?:PATH|PATHEXT|SYSTEMROOT|WINDIR|COMSPEC|PROGRAMFILES(?:\(X86\))?|PROGRAMDATA|USERPROFILE|USER|USERNAME|APPDATA|LOCALAPPDATA|HOMEDRIVE|HOMEPATH|HOME|TEMP|TMP|TMPDIR|LANG|LC_ALL|XDG_(?:CONFIG|CACHE|DATA|RUNTIME)_HOME|XDG_RUNTIME_DIR|DBUS_SESSION_BUS_ADDRESS|CODEX_HOME|CLAUDE_CONFIG_DIR|SSL_CERT_(?:FILE|DIR)|NODE_EXTRA_CA_CERTS|HTTPS?_PROXY|NO_PROXY)$/i;
  return Object.fromEntries(Object.entries(source).filter(([key]) => allowed.test(key)));
}

// Never pass a command shim or the prompt through cmd.exe. Use the package's
// actual entry point, or leave highlighting unavailable for unknown shims.
export async function resolveProgram(
  provider: Provider,
  env: NodeJS.ProcessEnv,
  managedCodex?: (() => Promise<string | undefined>) | undefined,
) {
  const platform = await Effect.runPromise(HostProcess.Platform);
  const find = await Effect.runPromise(SpawnExecutableResolution);
  if (platform === "win32" && provider === "claude") {
    const executable = await Effect.runPromise(resolveClaudeSdkExecutablePath(provider, env));
    return NodePath.isAbsolute(executable) && /\.(?:exe|m?js)$/i.test(executable)
      ? executable
      : undefined;
  }
  const found = await find(provider, platform, env);
  if (!found) return provider === "codex" ? managedCodex?.() : undefined;
  if (platform !== "win32" || /\.exe$/i.test(found)) return found;
  const script = NodePath.join(
    NodePath.dirname(found),
    "node_modules",
    "@openai",
    "codex",
    "bin",
    "codex.js",
  );
  return (await NodeFSP.stat(script).catch(() => null))?.isFile() ? script : undefined;
}

export const makeRunCli =
  (managedCodex?: () => Promise<string | undefined>): Run =>
  async (provider, args, input, cwd, signal) => {
    const env = subscriptionEnvironment(process.env);
    const program = await resolveProgram(provider, env, managedCodex);
    if (!program || signal.aborted) return { ok: false, stdout: "", stderr: "" };
    const script = NodePath.sep === "\\" && /\.m?js$/i.test(program);
    if (script && process.versions.electron) env.ELECTRON_RUN_AS_NODE = "1";
    return new Promise((resolve) => {
      const child = NodeChildProcess.execFile(
        script ? process.execPath : program,
        script ? [program, ...args] : args,
        {
          cwd,
          env,
          shell: false,
          windowsHide: true,
          signal,
          killSignal: "SIGKILL",
          maxBuffer: 128 * 1024,
          encoding: "utf8",
        },
        (error, stdout, stderr) => resolve({ ok: !error, stdout, stderr }),
      );
      // A process exiting before it reads stdin can close the pipe with EPIPE.
      child.stdin?.on("error", () => {}).end(input);
    });
  };

export const runCli = makeRunCli();

const CLAUDE_ISOLATION = ["--safe-mode", "--restricted", "--strict-mcp-config"];

function isClaudeSubscription(stdout: string): boolean {
  const auth: unknown = JSON.parse(stdout);
  return (
    typeof auth === "object" &&
    auth !== null &&
    "loggedIn" in auth &&
    auth.loggedIn === true &&
    "authMethod" in auth &&
    auth.authMethod === "claude.ai" &&
    (!("apiProvider" in auth) || auth.apiProvider === "firstParty")
  );
}

const CODEX_ISOLATION = [
  "--ephemeral",
  "--skip-git-repo-check",
  "--ignore-user-config",
  "--sandbox",
  "read-only",
  "--web-search",
  "disabled",
  "--no-read-memories",
  "--no-subagents",
  "--effort",
  "low",
  "--color",
  "never",
  ...[
    'approval_policy="never"',
    "project_doc_max_bytes=0",
    "skills.include_instructions=false",
    "features.skip_host_skill_discovery=true",
    "features.hooks=false",
    "features.plugins=false",
    "features.apps=false",
    "features.connectors=false",
    "features.multi_agent_v2=false",
    "features.shell_tool=false",
    "features.unified_exec=false",
    "features.shell_snapshot=false",
    "features.image_generation=false",
    "features.view_image=false",
    "features.memories=false",
    "features.js_repl=false",
    "features.code_mode=false",
    "features.browser_use=false",
    "features.computer_use=false",
    "tools.update_plan.enabled=false",
    "tools.experimental_request_user_input.enabled=false",
    "developer_instructions=" + JSON.stringify(SELECT),
  ].flatMap((entry) => ["-c", entry]),
];

export const defaultModel = { claude: MODEL, codex: "gpt-6-luna" };

export async function selectWithSubscription(
  run: Run,
  provider: Provider,
  model: string,
  input: string,
  cwd: string,
  signal: AbortSignal,
): Promise<Quote[] | undefined> {
  const call = (args: string[], stdin = "") => run(provider, args, stdin, cwd, signal);
  let result;
  if (provider === "claude") {
    const auth = await call([...CLAUDE_ISOLATION, "auth", "status", "--json"]);
    if (!auth.ok || !isClaudeSubscription(auth.stdout)) return;
    const select = (name: string) =>
      call(
        [
          ...CLAUDE_ISOLATION,
          "-p",
          "--model",
          name,
          "--no-session-persistence",
          "--no-chrome",
          "--tools",
          "",
          "--disallowedTools",
          "mcp__*",
          "--permission-mode",
          "dontAsk",
          "--system-prompt",
          SELECT,
          "--output-format",
          "text",
        ],
        input,
      );
    result = await select(model);
    if (
      !result.ok &&
      model !== ALIAS &&
      /model_not_found|model.+(?:not (?:available|found)|does not exist|retired)/i.test(
        result.stdout + result.stderr,
      )
    ) {
      result = await select(ALIAS);
    }
  } else {
    const auth = await call(["login", "status"]);
    if (!auth.ok || !/^Logged in using ChatGPT\b/im.test(auth.stdout + "\n" + auth.stderr)) return;
    result = await call(["exec", ...CODEX_ISOLATION, "--model", model, "-"], input);
  }
  if (!result.ok) return;
  // Only a real array (including []) is a successful answer. Never cache error output.
  const body = result.stdout.trim().replace(/^```(?:json)?\s*|\s*```$/gi, "");
  const parsed: unknown = JSON.parse(body);
  if (!Array.isArray(parsed)) return;
  const quotes = readQuotes(body);
  return parsed.length === 0 || quotes.length > 0 ? quotes : undefined;
}

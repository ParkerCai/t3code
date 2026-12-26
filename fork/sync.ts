#!/usr/bin/env bun
// Run from this checkout. Never stage in the user's index or execute upstream scripts.
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";

const usage = [
  "bun fork/sync.ts --check [vX.Y.Z|main]    Check only (local upstream base by default)",
  "bun fork/sync.ts --export ../fork.patch   Save a local patch to a new file",
  "bun fork/sync.ts --review main            Make a sibling for resolving conflicts",
  "bun fork/sync.ts vX.Y.Z                   Prepare a new sibling for this release",
  "bun fork/sync.ts main                     Prepare a preview from upstream main",
].join("\n");

const root = realpathSync(resolve(import.meta.dirname, ".."));
const baseMarker = "highlighter-base";
const source =
  /^(?:apps\/(?:desktop|web|server|mobile|mobile-nitro)|packages\/(?:shared|contracts|client-runtime|ssh)|scripts)\/[\w/.$@()[\]-]+\.(?:ts|tsx|mjs|css|json)$/;
const forkSource =
  /^(?:fork|apps\/(?:server|web)\/src\/highlighter|packages\/shared\/src\/highlighter)\/[\w][\w.-]*\.(?:ts|tsx|css|mjs|md)$/;
const forkFiles = new Set([
  "fork/WindowsLauncher.cs",
  "fork/win-x64.lock",
  "fork/mac-arm64.lock",
  "fork/mac-x64.lock",
  "fork/mac-entry.cjs",
  "fork/package-mac.py",
  "third-party-licenses.config.json",
  "Start P3.cmd",
  "apps/web/index.html",
  "apps/web/public/manifest.webmanifest",
  "fork/bun.lock",
  "apps/server/src/highlighterRuntime.ts",
  "packages/shared/src/highlighter/LICENSE",
  "scripts/check-privacy.ts",
  "Start Highlighter.cmd",
]);

function include(path: string, tracked: boolean) {
  if (path.split("/").some((p) => p.startsWith("."))) return false;
  if (/(?:^|[./_-])(?:credentials?|secrets?|private[-_]?key)(?:[./_-]|$)/i.test(path)) return false;
  if (forkFiles.has(path) || forkSource.test(path)) return true;
  return (
    tracked && (source.test(path) || ["package.json", "pnpm-lock.yaml", "README.md"].includes(path))
  );
}

function sync(temp: string, check: boolean, version?: string, output?: string, review = false) {
  for (const key of [
    "GIT_DIR",
    "GIT_COMMON_DIR",
    "GIT_WORK_TREE",
    "GIT_INDEX_FILE",
    "GIT_OBJECT_DIRECTORY",
  ]) {
    if (process.env[key]) throw new Error("Unset " + key + " before syncing.");
  }
  const sourceIndex: NodeJS.ProcessEnv = {};
  const git = (
    args: string[],
    input?: Buffer,
    env: NodeJS.ProcessEnv = sourceIndex,
    cwd = root,
  ) => {
    const result = spawnSync(
      "git",
      [
        "-c",
        "core.hooksPath=" + temp,
        "-c",
        "core.fsmonitor=false",
        "-c",
        "submodule.recurse=false",
        "-c",
        "maintenance.auto=false",
        "-c",
        "filter.lfs.smudge=",
        "-c",
        "filter.lfs.clean=",
        "-c",
        "filter.lfs.process=",
        "-c",
        "filter.lfs.required=false",
        ...args,
      ],
      {
        cwd,
        input,
        windowsHide: true,
        maxBuffer: 64 * 1024 * 1024,
        env: {
          ...process.env,
          GIT_OPTIONAL_LOCKS: "0",
          GIT_LITERAL_PATHSPECS: "1",
          GIT_TERMINAL_PROMPT: "0",
          GIT_LFS_SKIP_SMUDGE: "1",
          ...env,
        },
      },
    );
    if (result.error) throw result.error;
    if (result.status !== 0) {
      const detail = result.stderr
        .toString()
        .replace(/^Applied patch .* cleanly\.\r?\n/gm, "")
        .trim();
      throw new Error(detail || "Git failed during " + args[0]);
    }
    return result.stdout;
  };
  const read = (...args: string[]) => git(args).toString().trim();
  const list = (...args: string[]) => git(args).toString().split("\0").filter(Boolean);
  if (realpathSync(read("rev-parse", "--show-toplevel")) !== root) {
    throw new Error("Run from a Git worktree with fork/sync.ts at its root.");
  }
  // Even commands that only inspect staged files can refresh the index's stat cache.
  const index = join(temp, "source-index");
  copyFileSync(read("rev-parse", "--path-format=absolute", "--git-path", "index"), index);
  sourceIndex.GIT_INDEX_FILE = index;

  // A newly prepared worktree records its own upstream base, including main previews.
  const marker = join(read("rev-parse", "--absolute-git-dir"), baseMarker);
  const head = read("rev-parse", "--verify", "HEAD");
  const base = existsSync(marker)
    ? readFileSync(marker, "utf8").trim()
    : read(
        "rev-parse",
        "--verify",
        read("describe", "--first-parent", "--tags", "--match", "v[0-9]*", "--abbrev=0", "HEAD") +
          "^{commit}",
      );
  if (!/^[a-f0-9]{40}$/.test(base)) throw new Error("Invalid upstream base.");
  git(["merge-base", "--is-ancestor", base, head]);
  if (read("ls-files", "--unmerged"))
    throw new Error("Resolve existing Git conflicts before syncing.");
  const names = ["--no-ext-diff", "--no-textconv", "--no-renames", "--name-only", "-z"];
  const staged = new Set(list("diff", "--cached", ...names));
  const mixed = list("diff", ...names).filter((p) => staged.has(p) && include(p, true));
  if (mixed.length)
    throw new Error(
      "Resolve staged and unstaged versions of " + mixed.join(", ") + " before syncing.",
    );

  const files = new Set<string>();
  for (const [tracked, paths] of [
    [true, list("diff", ...names, base, "--")],
    [false, list("ls-files", "--others", "--exclude-standard", "-z")],
  ] as const) {
    for (const path of paths) {
      if (!include(path, tracked)) {
        console.warn("Excluded " + JSON.stringify(path));
        continue;
      }
      const full = resolve(root, path);
      const stat = lstatSync(full, { throwIfNoEntry: false });
      if (stat && (!stat.isFile() || realpathSync(full) !== full || stat.size > 10 * 1024 * 1024)) {
        throw new Error("Expected a regular local source file at " + path);
      }
      files.add(path);
    }
  }
  if (!files.has("fork/sync.ts")) throw new Error("The fork patch is missing fork/sync.ts.");
  const isolated = {
    GIT_INDEX_FILE: join(temp, "index"),
    GIT_OBJECT_DIRECTORY: join(temp, "objects"),
    GIT_ALTERNATE_OBJECT_DIRECTORIES: read(
      "rev-parse",
      "--path-format=absolute",
      "--git-path",
      "objects",
    ),
  };
  mkdirSync(isolated.GIT_OBJECT_DIRECTORY);
  const trial = (args: string[], input?: Buffer) => git(args, input, isolated);
  const diff = (from: string) =>
    trial([
      "diff",
      "--cached",
      "--binary",
      "--full-index",
      "--src-prefix=a/",
      "--dst-prefix=b/",
      "--no-textconv",
      "--no-ext-diff",
      "--no-renames",
      from,
      "--",
    ]);

  trial(["read-tree", base]);
  trial(
    ["add", "--all", "--force", "--pathspec-from-file=-", "--pathspec-file-nul"],
    Buffer.from([...files].join("\0") + "\0"),
  );
  const patch = diff(base);
  const risky =
    /^GIT binary patch$|^\+.*(?:-----BEGIN [A-Z ]*PRIVATE KEY-----|(?:gh[pousr]_|github_pat_|sk-(?:ant-|proj-)?)[A-Za-z0-9_-]{24,}|AKIA[A-Z0-9]{16})/m;
  if (risky.test(patch.toString()))
    throw new Error(
      "Patch contains binary data or a possible secret. Inspect the source files first.",
    );
  console.log("Fork base " + base + " (" + files.size + " files)");
  if (output) {
    writeFileSync(output, patch, { flag: "wx", mode: 0o600 });
    console.log("Saved " + output + ". Review the patch before sharing.");
    return;
  }

  let target = base;
  if (version) {
    if (
      !/^https:\/\/github\.com\/pingdotgg\/t3code(?:\.git)?$/i.test(
        read("remote", "get-url", "upstream"),
      )
    ) {
      throw new Error("Expected upstream to be https://github.com/pingdotgg/t3code.git");
    }
    const remote = version === "main" ? "refs/heads/main" : "refs/tags/" + version;
    const local = version === "main" ? "refs/remotes/upstream/main" : remote;
    console.log("Fetching " + remote + " from upstream");
    git([
      "-c",
      "credential.helper=",
      "-c",
      "protocol.allow=never",
      "-c",
      "protocol.https.allow=always",
      "fetch",
      "--no-recurse-submodules",
      "--no-write-fetch-head",
      "--no-tags",
      "--depth=1",
      "upstream",
      // A depth-one fetch cannot establish ancestry. Refresh only the remote
      // tracking ref in this case. Never replace a release tag or local branch.
      (version === "main" ? "+" : "") + remote + ":" + local,
    ]);
    target = read("rev-parse", "--verify", local + "^{commit}");
  }

  console.log("Checking target " + target);
  let replay: Buffer | undefined;
  trial(["read-tree", "--reset", target]);
  try {
    trial(["apply", "--cached", "--3way", "--whitespace=nowarn"], patch);
    replay = diff(target);
  } catch (error) {
    if (!review)
      throw new Error(
        String(error) +
          "\nReplay failed. No new worktree created. Use --review with the target to resolve conflicts in a sibling.",
      );
    console.warn("Preparing a separate conflict review. The active tree is unchanged.");
  }
  if (replay) {
    if (!replay.length) throw new Error("The target already contains these changes.");
    trial(["read-tree", "--reset", target]);
    trial(["apply", "--cached", "--check", "--whitespace=nowarn"], replay);
  }
  if (check) {
    console.log("Replay passed. No worktree created.");
    return;
  }

  const parent = dirname(root);
  const name = "t3code-" + version + "-" + target.slice(0, 8);
  let dest = join(parent, name);
  for (let i = 2; ; i++) {
    if (dirname(dest) !== parent) throw new Error("Invalid worktree path.");
    try {
      mkdirSync(dest);
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      dest = join(parent, name + "-" + i);
    }
  }
  console.log("Preparing " + dest);
  git(["worktree", "add", "--detach", dest, target], undefined, {});
  const newGit = git(["rev-parse", "--absolute-git-dir"], undefined, {}, dest).toString().trim();
  writeFileSync(join(newGit, baseMarker), target + "\n", { flag: "wx" });
  if (!replay) {
    // A renamed file may have no .rej. Keep the entire patch and Git's report
    // in the new worktree's private metadata, outside its working files.
    writeFileSync(join(newGit, "highlighter.patch"), patch, { flag: "wx" });
    try {
      git(["apply", "--reject", "--whitespace=nowarn"], patch, {}, dest);
    } catch (error) {
      const report = join(newGit, "highlighter-conflicts.txt");
      writeFileSync(report, String(error), { flag: "wx" });
      throw new Error(
        "Partial replay in " +
          dest +
          ". Review .rej files and missing paths in " +
          report +
          " before building.",
      );
    }
    console.warn("Applied without a three-way merge. Inspect every change before building.");
    return;
  }
  git(["apply", "--whitespace=nowarn"], replay, {}, dest);
  console.log(
    "Ready. Review this detached worktree before running setup. No commit, push, or install.",
  );
}

function main() {
  const args = process.argv.slice(2);
  if (args.length === 1 && ["--help", "-h"].includes(args[0]!)) return console.log(usage);
  const check = args[0] === "--check";
  const review = args[0] === "--review";
  const exporting = args[0] === "--export";
  const version = exporting ? undefined : args[check || review ? 1 : 0];
  if (
    exporting
      ? args.length !== 2 || !args[1]?.endsWith(".patch")
      : args.length > (check || review ? 2 : 1) ||
        (!check && !version) ||
        (version !== undefined &&
          (version.length > 60 ||
            !/^(?:main|v\d+\.\d+\.\d+(?:-[0-9A-Za-z]+(?:\.[0-9A-Za-z]+)*)?)$/.test(version)))
  ) {
    throw new Error(usage);
  }
  const temp = mkdtempSync(join(tmpdir(), "t3-fork-sync-"));
  try {
    sync(temp, check, version, exporting ? resolve(args[1]!) : undefined, review);
  } finally {
    if (dirname(temp) === resolve(tmpdir()) && basename(temp).startsWith("t3-fork-sync-")) {
      rmSync(temp, { recursive: true, force: true });
    }
  }
}

try {
  main();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}

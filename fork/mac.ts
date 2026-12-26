// Build from the same release bundles as Windows. Only the runtime packages are platform-specific.
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { selectCliRuntimeExternalDependencies } from "../scripts/lib/cli-external-packages";
import { selectDesktopRuntimeExternalDependencies } from "../scripts/lib/desktop-external-packages";
import { makeMacIcon } from "./icons";

const root = resolve(import.meta.dir, "..");
const cache = resolve(process.env.P3_MAC_CACHE || join(root, ".generated/fork-mac"));
const out = resolve(process.env.P3_MAC_OUT || join(cache, "artifacts"));
const manifest = (file: string) => JSON.parse(readFileSync(join(root, file), "utf8"));
const desktop = manifest("apps/desktop/package.json");
const server = manifest("apps/server/package.json");
const build = manifest(".generated/fork/package.json");
const version = manifest("node_modules/electron/package.json").version;
const checksums = manifest("node_modules/electron/checksums.json");
if (version !== desktop.dependencies.electron)
  throw Error("Run bun fork/setup.ts before packaging.");
const targets = process.argv.slice(2).filter((a) => !a.startsWith("--"));
if (targets.length === 0) targets.push("arm64", "x64");
if (targets.some((cpu) => cpu !== "arm64" && cpu !== "x64")) throw Error("Expected arm64 or x64");
const preparing = process.argv.includes("--prepare");
mkdirSync(cache, { recursive: true });
mkdirSync(out, { recursive: true });

function run(args: string[], cwd = root) {
  const result = Bun.spawnSync(args, { cwd, stdout: "inherit", stderr: "inherit" });
  if (result.exitCode !== 0) throw Error("Failed: " + args.join(" "));
}

async function fetchVerified(file: string, url: string, digest: string) {
  const dst = join(cache, file);
  const data = existsSync(dst)
    ? readFileSync(dst)
    : await (async () => {
        const response = await fetch(url);
        if (!response.ok) throw Error("Download failed for " + file + ": " + response.status);
        return Buffer.from(await response.arrayBuffer());
      })();
  if (!digest || createHash("sha256").update(data).digest("hex") !== digest) {
    throw Error("Unexpected checksum for " + file);
  }
  if (!existsSync(dst)) writeFileSync(dst, data, { flag: "wx" });
}

if (!preparing) {
  run([process.execPath, "run", "scripts/check-privacy.ts"]);
  await makeMacIcon(join(cache, "P3.icns"));
  if (process.platform !== "darwin") {
    const file = "apple-codesign-0.29.0-x86_64-unknown-linux-musl.tar.gz";
    await fetchVerified(
      file,
      "https://github.com/indygreg/apple-platform-rs/releases/download/apple-codesign%2F0.29.0/" +
        file,
      "dbe85cedd8ee4217b64e9a0e4c2aef92ab8bcaaa41f20bde99781ff02e600002",
    );
  }
}

function posix(path: string) {
  if (process.platform !== "win32") return path;
  const p = Bun.spawnSync(["wsl.exe", "--exec", "wslpath", "-a", "-u", path.replaceAll("\\", "/")]);
  if (p.exitCode !== 0) throw Error("WSL could not translate " + path);
  return p.stdout.toString().trim();
}

for (const cpu of targets) {
  const name = "electron-v" + version + "-darwin-" + cpu + ".zip";
  await fetchVerified(
    name,
    "https://github.com/electron/electron/releases/download/v" + version + "/" + name,
    checksums[name],
  );
  const dir = join(cache, cpu);
  mkdirSync(dir, { recursive: true });
  const deps: Record<string, string> = {};
  for (const dependency of Object.keys({
    ...selectCliRuntimeExternalDependencies(server.dependencies),
    ...selectDesktopRuntimeExternalDependencies(desktop.dependencies),
  })) {
    const pin = build.dependencies[dependency];
    if (!pin) throw Error("Missing dependency pin: " + dependency);
    deps[dependency] = pin;
  }
  deps["@ff-labs/fff-bin-darwin-" + cpu] = deps["@ff-labs/fff-node"]!;
  const patchedDependencies = Object.fromEntries(
    Object.entries<string>(build.patchedDependencies).filter(([pkg]) =>
      Object.keys(deps).some((name) => pkg === name + "@" + deps[name]),
    ),
  );
  for (const file of Object.values(patchedDependencies)) {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    copyFileSync(join(root, file), join(dir, file));
  }
  const pkg = {
    name: "p3",
    productName: "P3",
    version: desktop.version,
    private: true,
    main: "p3.cjs",
    dependencies: deps,
    patchedDependencies,
  };
  writeFileSync(join(dir, "package.json"), JSON.stringify(pkg, null, 2) + "\n");
  const lock = join(root, "fork/mac-" + cpu + ".lock");
  if (existsSync(lock)) copyFileSync(lock, join(dir, "bun.lock"));
  run(
    [
      process.execPath,
      "install",
      "--os=darwin",
      "--cpu=" + cpu,
      "--ignore-scripts",
      "--linker=hoisted",
      ...(existsSync(lock) && !process.argv.includes("--refresh") ? ["--frozen-lockfile"] : []),
    ],
    dir,
  );
  if (!existsSync(lock) || process.argv.includes("--refresh"))
    copyFileSync(join(dir, "bun.lock"), lock);
  if (preparing) continue;
  const interpreter = process.platform === "win32" ? ["wsl.exe", "--exec", "python3"] : ["python3"];
  run([
    ...interpreter,
    posix(join(root, "fork/package-mac.py")),
    posix(root),
    posix(cache),
    posix(out),
    name,
    cpu,
  ]);
}

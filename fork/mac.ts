// Build from the same release bundles as Windows. Only the runtime packages are platform-specific.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { checksums, installRuntime, run, version } from "./runtime";
import { makeMacIcon } from "./icons";

const root = resolve(import.meta.dir, "..");
const cache = resolve(process.env.P3_MAC_CACHE || join(root, ".generated/fork-mac"));
const out = resolve(process.env.P3_MAC_OUT || join(cache, "artifacts"));
const targets = process.argv.slice(2).filter((a) => !a.startsWith("--"));
if (targets.length === 0) targets.push("arm64", "x64");
if (targets.some((cpu) => cpu !== "arm64" && cpu !== "x64")) throw Error("Expected arm64 or x64");
const preparing = process.argv.includes("--prepare");
mkdirSync(cache, { recursive: true });
mkdirSync(out, { recursive: true });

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
  installRuntime(dir, "darwin", cpu);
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

// Both packages use the same native dependency list and platform-specific frozen locks.
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { selectCliRuntimeExternalDependencies } from "../scripts/lib/cli-external-packages";
import { selectDesktopRuntimeExternalDependencies } from "../scripts/lib/desktop-external-packages";

const root = resolve(import.meta.dir, "..");
const manifest = (file: string) => JSON.parse(readFileSync(join(root, file), "utf8"));
export const desktop = manifest("apps/desktop/package.json");
const server = manifest("apps/server/package.json");
const build = manifest(".generated/fork/package.json");
export const version = manifest("node_modules/electron/package.json").version;
export const checksums = manifest("node_modules/electron/checksums.json");
if (version !== desktop.dependencies.electron)
  throw Error("Run bun fork/setup.ts before packaging.");

export function run(args: string[], cwd = root) {
  const result = Bun.spawnSync(args, { cwd, stdout: "inherit", stderr: "inherit" });
  if (result.exitCode !== 0) throw Error("Failed: " + args.join(" "));
}

export function installRuntime(dir: string, os: "darwin" | "win32", cpu: string) {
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
  deps["@ff-labs/fff-bin-" + os + "-" + cpu] = deps["@ff-labs/fff-node"]!;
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
  const lock = join(root, "fork/" + (os === "darwin" ? "mac-" : "win-") + cpu + ".lock");
  if (existsSync(lock)) copyFileSync(lock, join(dir, "bun.lock"));
  run(
    [
      process.execPath,
      "install",
      "--os=" + os,
      "--cpu=" + cpu,
      "--ignore-scripts",
      "--linker=hoisted",
      ...(existsSync(lock) && !process.argv.includes("--refresh") ? ["--frozen-lockfile"] : []),
    ],
    dir,
  );
  if (!existsSync(lock) || process.argv.includes("--refresh"))
    copyFileSync(join(dir, "bun.lock"), lock);
}

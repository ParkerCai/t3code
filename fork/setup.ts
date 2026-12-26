// Keep the upstream manifests unmodified. Resolve desktop packages with Bun,
// using the upstream lock for direct dependencies and Bun's lock for transitives.
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
  copyFileSync,
} from "node:fs";
import { join, resolve, dirname } from "node:path";

const root = resolve(import.meta.dir, "..");
const dest = join(root, ".generated", "fork");
mkdirSync(dest, { recursive: true });
const lock = readFileSync(join(root, "pnpm-lock.yaml"), "utf8")
  .replaceAll("\r", "")
  .split("---\n")
  .at(-1)!;
const { importers } = Bun.YAML.parse(
  lock.slice(lock.indexOf("importers:"), lock.indexOf("\npackages:")),
) as any;
const { overrides, catalog, patchedDependencies } = Bun.YAML.parse(
  readFileSync(join(root, "pnpm-workspace.yaml"), "utf8"),
) as any;
const deps: Record<string, string> = {};
const locals = new Map<string, string>();
for (const [rel, info] of Object.entries<any>(importers)) {
  if (!/^packages\/|^apps\/(web|server|desktop)$|^scripts$|^\.$/.test(rel)) continue;
  const dir = join(root, rel);
  if (rel.startsWith("packages/"))
    locals.set(JSON.parse(readFileSync(join(dir, "package.json"), "utf8")).name, dir);
  for (const [name, item] of Object.entries<any>({
    ...info.dependencies,
    ...info.devDependencies,
  })) {
    const v = String(item.version).split("(")[0]!;
    if (v.startsWith("link:")) continue;
    if (name === "diff" && rel === "apps/web") {
      deps["diff-web"] = "npm:diff@" + v;
      continue;
    }
    if (v.startsWith("file:")) {
      const src = v.slice(5);
      mkdirSync(dirname(join(dest, src)), { recursive: true });
      copyFileSync(join(root, src), join(dest, src));
      deps[name] = v;
    } else deps[name] = /^\d/.test(v) ? v : "npm:" + v;
  }
}
const pins = Object.fromEntries(
  Object.entries(overrides)
    .filter(([k]) => !k.includes(">"))
    .map(([k, v]) => [k, v === "catalog:" ? catalog[k] : v]),
);
pins["micromark-extension-math"] = "npm:micromark-extension-llm-math@3.1.0";
// This is the version covered by the upstream third-party notices.
pins["@nodable/entities"] = "2.1.1";
const patches: Record<string, string> = {};
for (const [k, p] of Object.entries<string>(patchedDependencies)) {
  if (/^(?:react-native|@react-|@expo|expo-|@clerk\/expo|@alchemy|nitro-)/.test(k)) continue;
  mkdirSync(dirname(join(dest, p)), { recursive: true });
  copyFileSync(join(root, p), join(dest, p));
  patches[k] = p;
}
const manifest = {
  name: "highlighter-build",
  private: true,
  dependencies: deps,
  overrides: pins,
  patchedDependencies: patches,
};
writeFileSync(join(dest, "package.json"), JSON.stringify(manifest, null, 2) + "\n");
const pinFile = join(root, "fork", "bun.lock");
if (existsSync(pinFile)) copyFileSync(pinFile, join(dest, "bun.lock"));
const install = Bun.spawnSync(
  [
    process.execPath,
    "install",
    "--ignore-scripts",
    "--linker=hoisted",
    ...(existsSync(pinFile) && !process.argv.includes("--refresh") ? ["--frozen-lockfile"] : []),
  ],
  { cwd: dest, stdout: "inherit", stderr: "inherit" },
);
if (install.exitCode) process.exit(install.exitCode);
function link(from: string, to: string) {
  if (existsSync(to)) {
    if (realpathSync(to) === realpathSync(from)) return;
    throw new Error("Refusing to overwrite existing directory: " + to);
  }
  mkdirSync(dirname(to), { recursive: true });
  symlinkSync(from, to, process.platform === "win32" ? "junction" : "dir");
}
const modules = join(dest, "node_modules");
for (const [name, path] of locals) link(path, join(modules, name));
link(modules, join(root, "node_modules"));
link(join(modules, "diff-web"), join(root, "apps/web/node_modules/diff"));
// Upstream's tsconfig resolves two private Words entry points from this path.
link(join(modules, "@pierre/words"), join(root, "apps/web/node_modules/@pierre/words"));
copyFileSync(join(dest, "bun.lock"), pinFile);
console.log("Bun dependencies and workspace links ready.");

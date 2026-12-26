// Produce an extract-and-run P3 directory with an unmodified Electron runtime.
import {
  constants,
  copyFileSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { desktop, installRuntime, run, version } from "./runtime";

if (process.platform !== "win32" || process.arch !== "x64")
  throw Error("Package Windows x64 on a Windows x64 machine.");
const root = resolve(import.meta.dir, "..");
const cache = resolve(process.env.P3_WIN_CACHE || join(root, ".generated/fork-win"));
const out = resolve(process.env.P3_WIN_OUT || join(cache, "artifacts"));
const zip = join(out, "P3-Windows-x64.zip");
if (existsSync(zip)) throw Error("Choose another P3_WIN_OUT directory to avoid replacing " + zip);
const electron = join(root, "node_modules/electron/dist");
if (readFileSync(join(electron, "version"), "utf8").trim() !== version)
  throw Error("Run bun fork/build.ts to prepare the matching Electron runtime.");
const client = readFileSync(join(root, "apps/server/dist/client/index.html"), "utf8");
if (!client.includes("<title>P3</title>")) throw Error("Missing P3 web build.");
run([process.execPath, "run", "scripts/check-privacy.ts"]);
mkdirSync(out, { recursive: true });
const dir = join(cache, "x64");
installRuntime(dir, "win32", "x64");
const stage = mkdtempSync(join(cache, "stage-"));
const bundle = join(stage, "P3");
const app = join(bundle, "app");

function copyTree(source: string, target: string, modules = false) {
  cpSync(source, target, {
    recursive: true,
    filter(path) {
      const name = relative(source, path).split(sep).join("/");
      if (/(?:^|\/)\.|\.map$|\.pdb$|\.dylib$|\.so$/i.test(name)) return false;
      if (modules) {
        if (/^(?:typescript|node-pty\/third_party|@cursor\/sdk\/dist\/(?:esm|bundled))$/.test(name))
          return false;
        if (/(?:^|\/)prebuilds\/(?!win32-x64(?:\/|$))/.test(name)) return false;
        if (/^onnxruntime-node\/bin\/napi-v6\/(?!win32(?:\/x64(?:\/|$)|$))/.test(name))
          return false;
      }
      if (lstatSync(path).isSymbolicLink()) throw Error("Unexpected link in bundle: " + name);
      if (
        !modules &&
        /\.[cm]?js$/.test(name) &&
        /ingest\.t3\.codes|phc_[a-z0-9]{20,}|api\.axiom\.co|expo-observe|\/v1\/mobile\/observe|t3code\.analytics\.device-id/i.test(
          readFileSync(path, "utf8"),
        )
      )
        throw Error("Reporting marker found in " + name);
      return true;
    },
  });
}

copyTree(electron, join(bundle, "runtime"));
for (const sub of ["apps/desktop/dist-electron", "apps/server/dist"]) {
  copyTree(join(root, sub), join(app, sub));
}
copyTree(join(dir, "node_modules"), join(app, "node_modules"), true);
writeFileSync(
  join(app, "apps/desktop/package.json"),
  JSON.stringify({
    name: "p3",
    productName: "P3",
    version: desktop.version,
    main: "dist-electron/main.cjs",
  }) + "\n",
);
const brand = ".generated/fork/brand";
mkdirSync(join(app, brand), { recursive: true });
for (const file of ["P3.ico", "p3-512.png"]) {
  copyFileSync(join(root, brand, file), join(app, brand, file));
}
copyFileSync(join(root, "LICENSE"), join(bundle, "LICENSE.txt"));
copyFileSync(
  join(root, "packages/shared/src/highlighter/LICENSE"),
  join(bundle, "Highlighter-LICENSE.txt"),
);
for (const file of [
  "apps/server/dist/bin.mjs",
  "apps/desktop/dist-electron/preload.cjs",
  "node_modules/playwright-core/index.js",
  "node_modules/node-pty/prebuilds/win32-x64/conpty.node",
  "node_modules/node-pty/prebuilds/win32-x64/conpty/conpty.dll",
  "node_modules/node-pty/prebuilds/win32-x64/conpty/OpenConsole.exe",
  "node_modules/@napi-rs/keyring-win32-x64-msvc/keyring.win32-x64-msvc.node",
  "node_modules/@yuuang/ffi-rs-win32-x64-msvc/ffi-rs.win32-x64-msvc.node",
  "node_modules/@ff-labs/fff-bin-win32-x64/fff_c.dll",
  "node_modules/@koromix/koffi-win32-x64/win32_x64/koffi.node",
]) {
  if (!existsSync(join(app, file))) throw Error("Missing runtime component: " + file);
}
const windows = process.env.SystemRoot!;
run([
  join(windows, "Microsoft.NET/Framework64/v4.0.30319/csc.exe"),
  "/nologo",
  "/target:winexe",
  "/platform:x64",
  "/optimize+",
  "/reference:System.Windows.Forms.dll",
  "/win32icon:" + join(root, brand, "P3.ico"),
  "/out:" + join(bundle, "P3.exe"),
  join(root, "fork/WindowsLauncher.cs"),
]);
// Exercise both real launchers. Passing a .cjs file to Electron silently reports
// the runtime version and makes SSH request a nonexistent server archive.
for (const launcher of [[process.execPath, "fork/start.ts"], [join(bundle, "P3.exe")]]) {
  const result = Bun.spawnSync([...launcher, "--version"], {
    cwd: root,
    env: { ...process.env, LOCALAPPDATA: join(stage, "version-check") },
    timeout: 30_000,
  });
  const actual = result.stdout.toString().trim();
  if (result.exitCode !== 0 || actual !== desktop.version) {
    throw Error(
      launcher.join(" ") +
        " reported " +
        JSON.stringify(actual) +
        ", expected " +
        desktop.version +
        ". " +
        result.stderr.toString().trim(),
    );
  }
  console.log(launcher.join(" ") + " verified desktop version " + actual);
}
const archive = join(stage, "P3-Windows-x64.zip");
run([join(windows, "System32/tar.exe"), "-a", "-cf", archive, "-C", stage, "P3"]);
copyFileSync(archive, zip, constants.COPYFILE_EXCL);
console.log("Created " + zip);

import { existsSync, mkdirSync } from "node:fs";
import { resolve, join } from "node:path";

const root = resolve(import.meta.dir, "..");
if (process.platform !== "win32") throw new Error("This desktop launcher is for Windows.");
const home = join(process.env.LOCALAPPDATA!, "Highlighter Desktop");
const exe = join(root, "node_modules/electron/dist/electron.exe");
const desktop = join(root, "apps/desktop");
const versionOnly = process.argv.length === 3 && process.argv[2] === "--version";
for (const file of [
  exe,
  join(desktop, "package.json"),
  join(desktop, "dist-electron/boot.cjs"),
  join(desktop, "dist-electron/main.cjs"),
  join(root, "apps/server/dist/client/index.html"),
]) {
  if (!existsSync(file)) throw new Error("Run bun fork/build.ts first. Missing " + file);
}
if (!versionOnly) mkdirSync(home, { recursive: true });
const env = { ...process.env };
for (const name of Object.keys(env)) {
  if (/^(?:T3CODE_|ELECTRON_RUN_AS_NODE$|VITE_DEV_SERVER_URL$)/i.test(name)) delete env[name];
}
Object.assign(env, {
  T3CODE_HOME: join(home, "data"),
  T3CODE_DESKTOP_USER_DATA_DIR: join(home, "profile"),
  T3CODE_DESKTOP_APP_USER_MODEL_ID: "local.p3.desktop",
  T3CODE_TELEMETRY_ENABLED: "false",
  T3CODE_DISABLE_AUTO_UPDATE: "true",
});
// Electron reads the desktop version for SSH only when launched with the package directory.
const child = Bun.spawn([exe, ".", ...(versionOnly ? ["--version"] : [])], {
  cwd: desktop,
  env,
  stdout: "inherit",
  stderr: "inherit",
});
process.exit(await child.exited);

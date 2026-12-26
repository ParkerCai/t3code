// Finder starts P3 without a shell. Set these before loading the main process and its server.
const { mkdirSync } = require("node:fs");
const { homedir } = require("node:os");
const { join } = require("node:path");

const home = homedir();
const base = join(home, "Library", "Application Support", "P3");
for (const name of Object.keys(process.env)) {
  if (/^(?:T3CODE_|VITE_DEV_SERVER_URL$)/i.test(name)) delete process.env[name];
}
Object.assign(process.env, {
  T3CODE_HOME: join(base, "data"),
  T3CODE_DESKTOP_USER_DATA_DIR: join(base, "profile"),
  T3CODE_TELEMETRY_ENABLED: "false",
  T3CODE_DISABLE_AUTO_UPDATE: "true",
});
for (const part of ["profile", "data"]) {
  mkdirSync(join(base, part), { recursive: true, mode: 0o700 });
}
const dirs = [
  ...(process.env.PATH || "").split(":"),
  "/opt/homebrew/bin",
  "/usr/local/bin",
  join(home, ".local", "bin"),
  join(home, ".bun", "bin"),
  join(home, ".npm-global", "bin"),
  "/usr/bin",
  "/bin",
  "/usr/sbin",
  "/sbin",
];
process.env.PATH = [...new Set(dirs.filter(Boolean))].join(":");
require("./apps/desktop/dist-electron/boot.cjs");

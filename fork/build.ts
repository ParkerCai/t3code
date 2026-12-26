import { cpSync, existsSync } from "node:fs";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dir, "..");
const env = {
  ...process.env,
  T3CODE_TELEMETRY_ENABLED: "false",
  T3CODE_DISABLE_AUTO_UPDATE: "true",
};
async function run(cwd: string, ...args: string[]) {
  const child = Bun.spawn([process.execPath, "run", ...args], {
    cwd: join(root, cwd),
    env,
    stdout: "inherit",
    stderr: "inherit",
  });
  const status = await child.exited;
  if (status) throw new Error("Failed in " + cwd + " running " + args.join(" "));
}
if (!existsSync(join(root, "node_modules/@t3tools/contracts"))) await run(".", "fork/setup.ts");
const { makeIcons, installWebIcons } = await import("./icons");
await run(".", "scripts/check-privacy.ts");
await makeIcons();
await run("apps/desktop", "scripts/ensure-electron-runtime.mjs");
await run("apps/desktop", "scripts/build-preview-annotation-css.mjs");
await Promise.all([
  run("apps/desktop", "vp", "pack"),
  run("apps/server", "vp", "pack"),
  run("apps/web", "vp", "build"),
]);
installWebIcons();
cpSync(join(root, "apps/web/dist"), join(root, "apps/server/dist/client"), { recursive: true });
// Check the actual client and server bundles as well as the TypeScript sources.
// Shared contracts can otherwise pull in endpoints used by other products.
const forbidden =
  /ingest\.t3\.codes|phc_[a-z0-9]{20,}|api\.axiom\.co|expo-observe|\/v1\/mobile\/observe|t3code\.analytics\.device-id/i;
let checked = 0;
for (const folder of ["apps/desktop/dist-electron", "apps/server/dist"]) {
  const cwd = join(root, folder);
  const bundles = new Bun.Glob("**/*.{cjs,mjs,js}");
  for await (const file of bundles.scan({ cwd, onlyFiles: true })) {
    if (forbidden.test(await Bun.file(join(cwd, file)).text())) {
      throw new Error("Review a reporting endpoint in " + folder + "/" + file);
    }
    checked++;
  }
}
if (!checked) throw new Error("No compiled bundles to inspect.");
console.log("Reporting endpoint scan passed for " + checked + " compiled files.");
console.log("Desktop build is ready. Run bun fork/start.ts.");

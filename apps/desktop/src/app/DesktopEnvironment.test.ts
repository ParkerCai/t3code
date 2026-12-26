import * as NodePath from "@effect/platform-node/NodePath";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as DesktopEnvironment from "./DesktopEnvironment.ts";
import * as DesktopConfig from "./DesktopConfig.ts";
import * as Legacy from "./DesktopLegacyLocalStorage.ts";

const defaultInput = {
  dirname: "/repo/apps/desktop/dist-electron",
  homeDirectory: "/Users/alice",
  platform: "darwin",
  processArch: "arm64",
  appVersion: "0.0.22",
  appPath: "/Applications/T3 Code.app/Contents/Resources/app.asar",
  isPackaged: false,
  resourcesPath: "/Applications/T3 Code.app/Contents/Resources",
  runningUnderArm64Translation: false,
} satisfies DesktopEnvironment.MakeDesktopEnvironmentInput;

const layerEnvironment = (
  overrides: Partial<DesktopEnvironment.MakeDesktopEnvironmentInput> = {},
  env: Record<string, string | undefined> = {},
) =>
  DesktopEnvironment.layer({
    ...defaultInput,
    ...overrides,
  }).pipe(
    Layer.provide(
      Layer.mergeAll(NodeServices.layer, NodePath.layerPosix, DesktopConfig.layerTest(env)),
    ),
  );

const makeEnvironment = (
  overrides: Partial<DesktopEnvironment.MakeDesktopEnvironmentInput> = {},
  env: Record<string, string | undefined> = {},
) => DesktopEnvironment.DesktopEnvironment.pipe(Effect.provide(layerEnvironment(overrides, env)));

describe("DesktopEnvironment", () => {
  it.effect("skips the legacy profile import and its marker for private profiles", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const home = yield* fs.makeTempDirectoryScoped();
      const profile = home + "/P3/profile";
      const stock = home + "/t3code/Local Storage/leveldb";
      yield* fs.makeDirectory(profile, { recursive: true });
      yield* fs.makeDirectory(stock, { recursive: true });
      yield* fs.writeFileString(stock + "/000001.log", "stock draft");
      const environment = yield* makeEnvironment(
        { isPackaged: true },
        { T3CODE_DESKTOP_USER_DATA_DIR: profile },
      );
      const legacy = yield* Legacy.DesktopLegacyLocalStorage.pipe(
        Effect.provide(Legacy.layer),
        Effect.provideService(DesktopEnvironment.DesktopEnvironment, {
          ...environment,
          appDataDirectory: home,
        }),
      );
      yield* legacy.load(profile);
      assert.isTrue(Option.isNone(yield* legacy.take));
      yield* legacy.complete;
      assert.deepEqual(yield* fs.readDirectory(profile), []);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("uses P3's own data and browser profile when launched as a packaged Mac app", () =>
    Effect.gen(function* () {
      const base = "/Users/alice/Library/Application Support/P3";
      const appPath = "/Applications/P3.app/Contents/Resources/app";
      const environment = yield* makeEnvironment(
        { isPackaged: true, appPath },
        {
          T3CODE_HOME: base + "/data",
          T3CODE_DESKTOP_USER_DATA_DIR: base + "/profile",
          T3CODE_DISABLE_AUTO_UPDATE: "true",
        },
      );
      assert.equal(environment.displayName, "P3");
      assert.equal(environment.userDataDirectoryOverride, base + "/profile");
      assert.equal(environment.stateDir, base + "/data/userdata");
      assert.equal(environment.backendEntryPath, appPath + "/apps/server/dist/bin.mjs");
    }),
  );

  it.effect("uses the packaged Windows server sidecar as the backend root", () =>
    Effect.gen(function* () {
      const environment = yield* makeEnvironment({
        platform: "win32",
        isPackaged: true,
        appPath: "/install/resources/app.asar",
        resourcesPath: "/install/resources",
      });

      assert.equal(environment.appRoot, "/install/resources/app.asar");
      assert.equal(environment.serverRoot, "/install/resources/server.asar");
      assert.equal(
        environment.backendEntryPath,
        "/install/resources/server.asar/apps/server/dist/bin.mjs",
      );
      assert.equal(
        environment.clientAssetsDir,
        "/install/resources/server.asar/apps/server/dist/client",
      );
    }),
  );

  it.effect("keeps implicit development state separate from production state", () =>
    Effect.gen(function* () {
      const development = yield* makeEnvironment(
        {},
        { VITE_DEV_SERVER_URL: "http://localhost:5173" },
      );
      const production = yield* makeEnvironment();

      assert.equal(development.stateDir, "/Users/alice/.t3/dev");
      assert.equal(production.stateDir, "/Users/alice/.t3/userdata");
    }),
  );
});

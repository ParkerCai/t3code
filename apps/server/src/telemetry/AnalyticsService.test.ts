import { assert, it } from "@effect/vitest";
import { sendingTelemetryTier } from "@t3tools/contracts/server";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { AnalyticsService, layer } from "./AnalyticsService.ts";

it.effect("reports a permanent off lock and rejects local and synced opt-ins", () =>
  Effect.gen(function* () {
    const analytics = yield* AnalyticsService;
    const status = yield* analytics.status;
    assert.equal(status.configuredTier, "off");
    assert.equal(status.lockedBy, "environment");
    assert.equal(sendingTelemetryTier(status), "off");
    assert.deepEqual(yield* Stream.runCollect(analytics.statusChanges), [status]);
    for (const input of [{ tier: "full" }, { tier: "minimal", source: "fleet_sync" }] as const) {
      const error = yield* analytics.setTier(input).pipe(Effect.flip);
      assert.equal(error._tag, "TelemetryLockedError");
    }
    assert.deepEqual(yield* analytics.status, status);
  }).pipe(Effect.provide(layer)),
);

it.effect("drops events and errors without a network, credential or storage service", () =>
  Effect.gen(function* () {
    const analytics = yield* AnalyticsService;
    yield* analytics.recordOwners([{ source: "device", ownerId: "local" }], "client");
    yield* analytics.watchOwners([{ source: "connect", ownerId: "local" }], "client");
    assert.isFalse(yield* analytics.record("server.boot.heartbeat"));
    assert.isFalse(yield* analytics.record("agent.feedback", { expected: "local" }));
    assert.isFalse(
      yield* analytics.recordError({ runtime: "server", source: "test", errorTag: "test" }),
    );
    yield* analytics.flush;
  }).pipe(
    Effect.provide(layer),
    Effect.provideService(
      ConfigProvider.ConfigProvider,
      ConfigProvider.fromEnvRecord({ T3CODE_TELEMETRY_ENABLED: "true" }),
    ),
    Effect.scoped,
  ),
);

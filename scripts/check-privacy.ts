// Run after merging upstream with `bun run scripts/check-privacy.ts`.
// This guard targets the fork's clients and server, excluding provider implementations and tests.
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  ClientSettingsSchema,
  DEFAULT_TELEMETRY_TIER,
  ServerSettings,
} from "@t3tools/contracts/settings";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { FetchHttpClient } from "effect/http";

import * as MobileTracing from "../apps/mobile/src/features/observability/tracing.ts";
import { isAgentActivityPublishingEnabledValue } from "../apps/server/src/cloud/config.ts";
import * as Activity from "../apps/server/src/relay/AgentAwarenessRelay.ts";
import * as Analytics from "../apps/server/src/telemetry/AnalyticsService.ts";
import { isRelayTracingEnabled } from "../packages/shared/src/otelEnvironment.ts";
import * as Tracing from "../packages/shared/src/relayTracing.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const violations: string[] = [];
const files: string[] = [];

const disallowed = [
  /ingest\.t3\.codes|api\.axiom\.co|X-Axiom-Dataset|phc_[a-z0-9]{20,}/i,
  /T3CODE_TELEMETRY_(HOST|KEY|FLUSH_BATCH_SIZE|MAX_BUFFERED_EVENTS)/,
  /VITE_RELAY_OTLP_|EXPO_PUBLIC_OTLP_|expo-observe|expo-app-metrics|\/v1\/mobile\/observe/,
  /posthog-(?:js|node)|@sentry\/|@vercel\/analytics|navigator\.sendBeacon\(/,
  /t3code\.analytics\.device-id|loadOrCreateAnalyticsDeviceId|getTelemetryIdentity/,
  /searchParams\.(?:append|set)\(["']client(?:Owner|Device|DeviceModel|Browser|OsMajorVersion)["']/,
  /\b(?:DelegatedTaskAnalytics|ProviderUsageAnalytics|HealthTelemetry)\.layer\b/,
  /\bpublishAgentActivity:\s*true\b/,
];

async function checkFile(path: string) {
  const source = await readFile(join(root, path), "utf8");
  for (const pattern of disallowed) {
    const match = pattern.exec(source);
    if (match)
      violations.push(`${path}:${source.slice(0, match.index).split("\n").length}: ${pattern}`);
  }
}

function checkSources(directory: string) {
  for (const entry of readdirSync(join(root, directory), { withFileTypes: true })) {
    const path = `${directory}/${entry.name}`;
    if (entry.isDirectory()) {
      if (!["__tests__", "__fixtures__", "node_modules", "dist"].includes(entry.name)) {
        checkSources(path);
      }
    } else if (
      entry.isFile() &&
      /\.[cm]?[jt]sx?$/.test(entry.name) &&
      !/\.(test|spec|generated)\./.test(entry.name)
    ) {
      files.push(path);
    }
  }
}

for (const project of [
  "apps/desktop",
  "apps/server",
  "apps/web",
  "apps/mobile",
  "apps/mobile-nitro",
  "packages/client-runtime",
  "packages/ssh",
  "packages/shared",
]) {
  files.push(`${project}/package.json`);
  checkSources(`${project}/src`);
}
files.push("apps/mobile/app.config.ts", "apps/mobile/index.ts");
for (let start = 0; start < files.length; start += 32) {
  await Promise.all(files.slice(start, start + 32).map(checkFile));
}
assert.deepEqual(
  violations,
  [],
  "Inspect reintroduced telemetry code before distributing this build",
);

assert.equal(DEFAULT_TELEMETRY_TIER, "off");
for (const { fields } of [ClientSettingsSchema, ServerSettings]) {
  const decode = Schema.decodeUnknownSync(fields.telemetryTier);
  for (const tier of ["off", "minimal", "full", "unknown"]) assert.equal(decode(tier), "off");
  assert.equal(Schema.encodeSync(fields.telemetryTier)("full"), "off");
}
assert.equal(
  isRelayTracingEnabled({ T3CODE_TELEMETRY_ENABLED: "true" }, { configuredTier: "full" }),
  false,
);
assert.equal(isAgentActivityPublishingEnabledValue("true"), false);
let calls = 0;
const tracing = Tracing.layer(
  { tracesUrl: "https://receiver.invalid", tracesDataset: "test", tracesToken: "test" },
  { serviceName: "privacy-test", runtime: "node", serviceInstanceId: "test", client: "test" },
  { consent: Tracing.makeConsent(() => true) },
).pipe(
  Layer.provide(FetchHttpClient.layer),
  Layer.provide(
    Layer.succeed(FetchHttpClient.Fetch, async () => {
      calls++;
      return new Response(null, { status: 202 });
    }),
  ),
);

await Effect.runPromise(
  Effect.gen(function* () {
    const analytics = yield* Analytics.make;
    assert.equal((yield* analytics.status).configuredTier, "off");
    assert.equal((yield* analytics.status).effectiveTier, "off");
    assert.equal(
      (yield* Effect.flip(analytics.setTier({ tier: "full" })))._tag,
      "TelemetryLockedError",
    );
    assert.equal(
      yield* analytics.recordError({ runtime: "server", source: "test", errorTag: "test" }),
      false,
    );
    yield* analytics.recordOwners([{ source: "device", ownerId: "test" }], "client");
    assert.equal(yield* analytics.record("server.boot.heartbeat"), false);
    assert.equal(yield* analytics.record("agent.feedback", {}, { anonymous: true }), false);
    yield* analytics.flush;

    const activity = yield* Activity.make;
    yield* activity.start();
    yield* activity.publishThread(ThreadId.make("privacy-test"));
    yield* activity.requestCatchUp();
    yield* activity.drain;

    assert.ok(Option.isNone(yield* Tracing.RelayClientTracer));
    yield* Effect.void.pipe(Effect.withSpan("privacy-test"), Tracing.withRelayClientTracing);
  }).pipe(Effect.provide(tracing), Effect.scoped),
);
const mobileTracing = MobileTracing.layerFromConfig({
  tracesUrl: "https://receiver.invalid",
  tracesDataset: "test",
  tracesToken: "test",
}).pipe(Layer.provide(FetchHttpClient.layer));
const mobileTracer = await Effect.runPromise(
  Effect.service(Tracing.RelayClientTracer).pipe(Effect.provide(mobileTracing)),
);
assert.ok(Option.isNone(mobileTracer), "Mobile installed a product tracer");
assert.equal(calls, 0, "A relay trace was sent");
console.log(
  `Privacy checks passed for ${files.length} files and the analytics, activity, and trace services.`,
);

import {
  TelemetryLockedError,
  type ServerSetTelemetryTierInput,
  type ServerTelemetryStatus,
} from "@t3tools/contracts/server";
import type { ServerSettingsError } from "@t3tools/contracts/settings";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Function from "effect/Function";
import * as Layer from "effect/Layer";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import type { TelemetryOwner } from "./Identify.ts";

export interface AnalyticsErrorReport {
  readonly runtime: "server" | "web" | "desktop";
  readonly source: string;
  readonly errorTag: string;
  readonly appFrames?: ReadonlyArray<string> | undefined;
  readonly provider?: string | undefined;
  readonly rawModel?: string | undefined;
}

export class AnalyticsService extends Context.Service<
  AnalyticsService,
  {
    readonly status: Effect.Effect<ServerTelemetryStatus>;
    readonly statusChanges: Stream.Stream<ServerTelemetryStatus>;
    readonly record: (
      event: string,
      properties?: Readonly<Record<string, unknown>>,
      options?: { readonly anonymous?: boolean },
    ) => Effect.Effect<boolean>;
    readonly recordError: (report: AnalyticsErrorReport) => Effect.Effect<boolean>;
    readonly setTier: (
      input: ServerSetTelemetryTierInput,
    ) => Effect.Effect<ServerTelemetryStatus, TelemetryLockedError | ServerSettingsError>;
    readonly flush: Effect.Effect<void>;
    readonly recordOwners: (
      owners: ReadonlyArray<TelemetryOwner>,
      observedBy: "server" | "client",
    ) => Effect.Effect<void>;
    readonly watchOwners: (
      owners: ReadonlyArray<TelemetryOwner>,
      observedBy: "server" | "client",
    ) => Effect.Effect<void, never, Scope.Scope>;
  }
>()("t3/telemetry/AnalyticsService") {}

// Retain the RPC contract without any identity, settings, queue, network or worker dependency.
// Saved choices, environment variables and fleet sync cannot enable reporting.
const lock = {
  lockedBy: "environment",
  lockDetail: "this build",
  effectiveTier: "off",
} as const;
const status: ServerTelemetryStatus = Object.freeze({ ...lock, configuredTier: "off" });
const dropped = Function.constant(Effect.succeed(false));
export const make = Effect.succeed(
  AnalyticsService.of({
    status: Effect.succeed(status),
    statusChanges: Stream.make(status),
    setTier: Function.constant(Effect.failSync(() => new TelemetryLockedError(lock))),
    record: dropped,
    recordError: dropped,
    recordOwners: Function.constant(Effect.void),
    watchOwners: Function.constant(Effect.void),
    flush: Effect.void,
  }),
);

export const layer = Layer.effect(AnalyticsService, make);

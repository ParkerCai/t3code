import type { ManagedPolicySummary } from "@t3tools/contracts/managedPolicy";
import type { TelemetryTier } from "@t3tools/contracts/settings";
import type * as Effect from "effect/Effect";
import * as RelayTracing from "@t3tools/shared/relayTracing";

export const allowedFor = (
  _env: Readonly<Record<string, string | undefined>>,
  _policy: ManagedPolicySummary | undefined,
  _configuredTier?: TelemetryTier,
): boolean => false;

export const relayLayer = <E, R>(
  resource: Omit<RelayTracing.RelayClientTracingResource, "serviceInstanceId">,
  _savedTier?: (set: (tier: TelemetryTier) => void) => Effect.Effect<void, E, R>,
  _tracingConfig?: RelayTracing.RelayClientTracingConfig | null,
) => RelayTracing.layer(null, { ...resource, serviceInstanceId: "" });

export const layerHeadlessRelayClient = relayLayer({
  serviceName: "t3code-server",
  runtime: "node",
  client: "headless-cli",
});

export const layerServerRelayBroker = relayLayer({
  serviceName: "t3code-server",
  runtime: "node",
  client: "environment-server",
  component: "relay-broker",
});

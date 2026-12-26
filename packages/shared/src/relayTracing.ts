import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import type * as Tracer from "effect/Tracer";
import type * as HttpClient from "effect/http/HttpClient";

export interface RelayClientTracingConfig {
  readonly tracesUrl: string;
  readonly tracesDataset: string;
  readonly tracesToken: string;
}

export interface RelayClientTracingResource {
  readonly serviceName: string;
  readonly serviceVersion?: string;
  readonly runtime: string;
  readonly serviceInstanceId: string;
  readonly client: string;
  readonly component?: string;
  readonly attributes?: Readonly<Record<string, string>> | undefined;
}

export class RelayClientTracer extends Context.Reference(
  "@t3tools/shared/relayTracing/RelayClientTracer",
  {
    defaultValue: () => Option.none<Tracer.Tracer>(),
  },
) {}

// Relay operations stay on the caller's existing local tracing context.
export const withRelayClientTracing = <A, E, R>(effect: Effect.Effect<A, E, R>) => effect;

export const withLocalTracing = withRelayClientTracing;

// Keep the upstream interface, but no client or host can grant consent to export.
export interface RelayTracingConsent {
  readonly current: () => number | null;
  readonly update: () => void;
}

export function makeConsent(_isAllowed: () => boolean): RelayTracingConsent {
  return { current: () => null, update: () => {} };
}

export function layer(
  _config: RelayClientTracingConfig | null,
  _resource: RelayClientTracingResource,
  _options?: { readonly consent?: RelayTracingConsent },
): Layer.Layer<never, never, HttpClient.HttpClient> {
  return Layer.succeed(RelayClientTracer, Option.none());
}

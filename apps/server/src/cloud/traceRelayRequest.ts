import type * as Effect from "effect/Effect";
import type * as HttpServerRequest from "effect/http/HttpServerRequest";

// Retain local spans without propagating remote parents or emitting authentication timings.
export const traceRelayRequest = <A, E, R>(effect: Effect.Effect<A, E, R>) => effect;

export const traceAuthenticatedRelayRequest = <A, E, R>(
  effect: Effect.Effect<A, E, R>,
  _authentication: { readonly startTime: bigint; readonly endTime: bigint },
): Effect.Effect<A, E, R | HttpServerRequest.HttpServerRequest> => effect;

export const traceLocalHandlerWork = traceRelayRequest;

import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Function from "effect/Function";
import * as Layer from "effect/Layer";
import type * as Scope from "effect/Scope";

export class AgentAwarenessRelay extends Context.Service<
  AgentAwarenessRelay,
  {
    readonly publishThread: (threadId: ThreadId) => Effect.Effect<void>;
    readonly forgetLink: Effect.Effect<void>;
    readonly drain: Effect.Effect<void>;
    readonly requestCatchUp: () => Effect.Effect<void>;
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
  }
>()("t3/relay/AgentAwarenessRelay") {}

// Keep Connect pairing and local notifications independent of cloud activity publishing.
// This service never subscribes to threads or starts a relay worker.
export const make = Effect.succeed(
  AgentAwarenessRelay.of({
    publishThread: Function.constant(Effect.void),
    requestCatchUp: Function.constant(Effect.void),
    forgetLink: Effect.void,
    drain: Effect.void,
    start: Function.constant(Effect.void),
  }),
);

export const layer = Layer.effect(AgentAwarenessRelay, make);

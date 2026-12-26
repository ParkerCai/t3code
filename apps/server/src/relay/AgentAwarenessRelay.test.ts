import { assert, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";

import { isAgentActivityPublishingEnabledValue } from "../cloud/config.ts";
import { AgentAwarenessRelay, layer } from "./AgentAwarenessRelay.ts";

it.effect("ignores old opt-ins and runs without a relay, client, or thread store", () =>
  Effect.gen(function* () {
    assert.isFalse(isAgentActivityPublishingEnabledValue("true"));
    const relay = yield* AgentAwarenessRelay;
    yield* relay.start();
    yield* relay.requestCatchUp();
    yield* relay.publishThread(ThreadId.make("private-thread"));
    yield* relay.drain;
    yield* relay.forgetLink;
  }).pipe(Effect.provide(layer)),
);

import { expect, it } from "@effect/vitest";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import { vi } from "vite-plus/test";
import { layer, makeConsent, withRelayClientTracing } from "./relayTracing.ts";

it.effect.each([true, false])(
  "never exports relay spans, even when opted in at flush (%s)",
  (enabledAtFlush) => {
    const fetchFn = vi.fn<typeof fetch>(async () => new Response(null, { status: 202 }));
    let enabled = true;
    return Effect.logWarning("private error detail").pipe(
      Effect.withSpan("relay.request", {
        attributes: {
          "url.full": "http://studio-mac.local:3773/api/threads?cursor=secret",
          "url.path": "/api/threads",
          "url.query": "cursor=secret",
          "server.address": "studio-mac.local",
          "server.port": 3773,
        },
      }),
      withRelayClientTracing,
      Effect.andThen(Effect.sync(() => (enabled = enabledAtFlush))),
      Layer.effectDiscard,
      Layer.provide(
        layer(
          { tracesUrl: "https://traces.example.com", tracesDataset: "relay", tracesToken: "token" },
          { serviceName: "t3code-test", runtime: "node", serviceInstanceId: "id", client: "test" },
          { consent: makeConsent(() => enabled) },
        ),
      ),
      Layer.provide(FetchHttpClient.layer),
      Layer.provide(Layer.succeed(FetchHttpClient.Fetch, fetchFn)),
      Layer.provide(
        ConfigProvider.layer(
          ConfigProvider.fromEnvRecord({ OTEL_RESOURCE_ATTRIBUTES: "host.name=private-host" }),
        ),
      ),
      Layer.build,
      Effect.scoped,
      Effect.andThen(
        Effect.sync(() => {
          expect(fetchFn).not.toHaveBeenCalled();
        }),
      ),
    );
  },
);

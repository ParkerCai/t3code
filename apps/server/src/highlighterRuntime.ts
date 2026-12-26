import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { CodexInstallation } from "./provider/CodexInstallation.ts";
import { makeRunCli } from "./highlighter/Cli.ts";
import { createHighlighter } from "./highlighter/index.ts";

// Connections to the same server share the queue, in-flight requests and the cache writer.
// The selector itself opens no files and launches no CLI until the first request.
const hosts = new Map<
  string,
  { selector: ReturnType<typeof createHighlighter>; clients: number }
>();

export function acquireHighlighter(dataDir: string) {
  return Effect.acquireRelease(
    Effect.gen(function* () {
      const codex = yield* Effect.serviceOption(CodexInstallation);
      const runPromise = Effect.runPromiseWith(yield* Effect.context<never>());
      const run = makeRunCli(async () => {
        if (Option.isNone(codex)) return undefined;
        const resolved = await runPromise(codex.value.resolve());
        return resolved.source === "managed" ? resolved.executablePath : undefined;
      });
      const host = hosts.get(dataDir) ?? {
        selector: createHighlighter({ dataDir, run }),
        clients: 0,
      };
      host.clients++;
      hosts.set(dataDir, host);
      return host.selector;
    }),
    (selector) =>
      Effect.sync(() => {
        const host = hosts.get(dataDir);
        if (host && --host.clients === 0) {
          hosts.delete(dataDir);
          selector.dispose();
        }
      }),
  );
}

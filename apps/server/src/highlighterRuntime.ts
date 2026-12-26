import * as Effect from "effect/Effect";
import { createHighlighter } from "./highlighter/index.ts";

// Connections to the same server share the queue, in-flight requests and the cache writer.
// The selector itself opens no files and launches no CLI until the first request.
const hosts = new Map<
  string,
  { selector: ReturnType<typeof createHighlighter>; clients: number }
>();

export function acquireHighlighter(dataDir: string) {
  return Effect.acquireRelease(
    Effect.sync(() => {
      const host = hosts.get(dataDir) ?? { selector: createHighlighter({ dataDir }), clients: 0 };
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

import { assert, it } from "@effect/vitest";
import * as Identity from "./Identify.ts";

it("exposes no runtime identity readers to analytics callers", () => {
  assert.notProperty(Identity, "getTelemetryIdentity");
  assert.notProperty(Identity, "getServerOwners");
});

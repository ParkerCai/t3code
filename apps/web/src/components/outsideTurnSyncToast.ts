import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { OrchestrationV2SyncOutsideTurnsResult } from "@t3tools/contracts/orchestrationV2";
import { type M, msg, plural, part } from "gt-react";

import { stackedThreadToast } from "./ui/toast";

export function outsideTurnSyncToast(
  result: AtomCommandResult<OrchestrationV2SyncOutsideTurnsResult, unknown>,
  m: M,
) {
  if (result._tag === "Failure") {
    if (isAtomCommandInterrupted(result)) return null;
    return stackedThreadToast({
      type: "error",
      title: m(msg("Could not sync from Codex")),
      description:
        thrownErrorMessage(squashAtomCommandFailure(result), m) ?? m(msg("An error occurred.")),
    });
  }
  const { addedTurns: count, state } = result.value;
  if (state === "busy") {
    return stackedThreadToast({
      type: "info",
      title: m(msg("This thread is busy")),
      description: m(msg("Try again when its current work finishes.")),
    });
  }
  if (state === "unsupported") {
    return stackedThreadToast({
      type: "info",
      title: m(msg("Nothing to sync")),
      description: m(msg("This thread has no conversation that the Codex app can add to.")),
    });
  }
  const unfinished =
    state === "unfinished"
      ? m(msg("The latest Codex turn has not finished. It is added when it ends."))
      : undefined;
  if (count === 0) {
    return stackedThreadToast({
      type: "info",
      title: m(msg("No new turns from Codex")),
      description: unfinished ?? m(msg("This thread is up to date.")),
    });
  }
  return stackedThreadToast({
    type: "success",
    title: m(
      msg`${plural(
        { count },
        {
          one: part`Added ${{ count }} turn from Codex`,
          other: part`Added ${{ count }} turns from Codex`,
        },
      )}`,
    ),
    description: unfinished,
  });
}

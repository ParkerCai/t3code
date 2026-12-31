import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  EventId,
  NodeId,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as ByteSize from "effect/ByteSize";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as TestClock from "effect/testing/TestClock";

import {
  checkpointStoreTestLayer,
  workspaceFoldersTestLayer,
} from "../../testkit/CheckpointFixtures.ts";
import {
  makeProviderThread,
  makeRun,
  makeThread,
  providerThreadUpdatedEvent,
  runEvent,
  TEST_PROVIDER_DRIVER,
  TEST_PROVIDER_INSTANCE_ID,
  threadCreatedEvent,
} from "../../testkit/PersistenceFixtures.ts";
import { makePersistenceLayers } from "../../testkit/PersistenceLayers.ts";
import { CodexProviderCapabilities } from "./Adapters/CodexAdapterSupport.ts";
import * as ProviderInstallationGate from "../provider/ProviderInstallationGate.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as CheckpointService from "./CheckpointService.ts";
import * as EffectOutbox from "./EffectOutbox.ts";
import * as EventSink from "./EventSink.ts";
import * as ImportedHistory from "./importedHistory.ts";
import * as OutsideTurnSync from "./OutsideTurnSync.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as RuntimePolicy from "./RuntimePolicy.ts";
import * as ThreadCommandExecutor from "./ThreadCommandExecutor.ts";

const now = DateTime.makeUnsafe("2026-12-28T20:00:00.000Z");
const threadId = ThreadId.make("outside-turns");
const providerThreadId = ProviderThreadId.make("provider-thread:outside-turns");
const historyPath = "/codex/sessions/rollout.jsonl";

const nativeThread = {
  nativeThreadRef: {
    driver: TEST_PROVIDER_DRIVER,
    nativeId: "native-thread",
    strength: "strong" as const,
  },
  lastRunOrdinal: 1,
};

type ReadOutsideTurns = NonNullable<ProviderAdapter.ProviderAdapter["Service"]["readOutsideTurns"]>;

const providerTurnEvent = (input: {
  readonly id: ProviderTurnId;
  readonly providerThreadId: ProviderThreadId;
  readonly nativeTurnId: string;
  readonly startedAt: DateTime.Utc;
}) => ({
  id: EventId.make(`event:${input.nativeTurnId}`),
  type: "provider-turn.updated" as const,
  threadId,
  runId: RunId.make("run:own"),
  occurredAt: now,
  payload: {
    id: input.id,
    providerThreadId: input.providerThreadId,
    nodeId: NodeId.make("node:own"),
    runAttemptId: RunAttemptId.make("attempt:own"),
    nativeTurnRef: {
      driver: TEST_PROVIDER_DRIVER,
      nativeId: input.nativeTurnId,
      strength: "strong" as const,
    },
    ordinal: 1,
    status: "completed" as const,
    startedAt: input.startedAt,
    completedAt: input.startedAt,
  },
});

const outsideTurn = (
  nativeTurnId: string,
  minute: number,
): ProviderAdapter.ProviderAdapterOutsideTurn => {
  const at = DateTime.add(now, { minutes: minute });
  return {
    nativeTurnId,
    status: "completed",
    startedAt: at,
    completedAt: at,
    items: [
      {
        nativeItemId: "prompt",
        startedAt: at,
        completedAt: at,
        content: { type: "user_message", text: `Ask ${nativeTurnId}`, attachments: [] },
      },
      {
        nativeItemId: "command",
        startedAt: at,
        completedAt: at,
        content: { type: "command_execution", title: null, status: "completed", input: "ls" },
      },
      {
        nativeItemId: "reply",
        startedAt: at,
        completedAt: at,
        content: { type: "assistant_message", text: `Answer ${nativeTurnId}` },
      },
    ],
  };
};

const layerCheckpointService = CheckpointService.layer.pipe(
  Layer.provide(
    Layer.mergeAll(
      IdAllocator.layer,
      NodeServices.layer,
      workspaceFoldersTestLayer(),
      checkpointStoreTestLayer(),
    ),
  ),
  Layer.provide(NodeCrypto.layer),
);

const makeInstallationGate = () =>
  ProviderInstallationGate.make({
    isInstalling: () => Effect.succeed(false),
    hold: () => Effect.void,
  });

const setup = Effect.fn(function* (
  readOutsideTurns: ReadOutsideTurns,
  historyFile: { readonly modifiedAtMs: number } = { modifiedAtMs: 0 },
  installationGate = makeInstallationGate(),
) {
  const sink = yield* EventSink.EventSinkV2;
  const ids = yield* IdAllocator.IdAllocatorV2;
  const runId = RunId.make("run:own");
  yield* sink.write({
    events: [
      threadCreatedEvent(
        "thread",
        makeThread(threadId, now, { activeProviderThreadId: providerThreadId }),
      ),
      providerThreadUpdatedEvent(
        "provider-thread",
        makeProviderThread(threadId, providerThreadId, now, nativeThread),
      ),
      runEvent("run", "run.created", makeRun(threadId, runId, now, { providerThreadId })),
      runEvent(
        "removed-from-queue",
        "run.created",
        makeRun(threadId, RunId.make("run:removed-from-queue"), now, {
          ordinal: 2,
          providerThreadId,
          status: "cancelled",
          startedAt: null,
        }),
      ),
      providerTurnEvent({
        id: ids.derive.providerTurn({ driver: TEST_PROVIDER_DRIVER, nativeTurnId: "own-turn" }),
        providerThreadId,
        nativeTurnId: "own-turn",
        startedAt: now,
      }),
    ],
  });
  const context = yield* Layer.build(
    OutsideTurnSync.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.succeed(EventSink.EventSinkV2, sink),
          Layer.succeed(IdAllocator.IdAllocatorV2, ids),
          Layer.succeed(
            ProjectionStore.ProjectionStoreV2,
            yield* ProjectionStore.ProjectionStoreV2,
          ),
          ThreadCommandExecutor.layer,
          EffectOutbox.layer,
          layerCheckpointService,
          Layer.succeed(ProviderInstallationGate.ProviderInstallationGate, installationGate),
          ServerSettings.layerTest(),
          Layer.succeed(RuntimePolicy.RuntimePolicyV2, {
            resolve: () =>
              Effect.succeed({
                runtimeMode: "full-access",
                interactionMode: "default",
                cwd: "/workspace",
              }),
          }),
          ProviderAdapterRegistry.layerFromAdapters([
            {
              instanceId: TEST_PROVIDER_INSTANCE_ID,
              driver: TEST_PROVIDER_DRIVER,
              getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
              planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
              openSession: () => Effect.die("syncing must not open a session"),
              readOutsideTurns,
            },
          ]),
          FileSystem.layerNoop({
            stat: () =>
              Effect.sync(() => ({
                type: "File" as const,
                mtime: Option.some(DateTime.toDate(DateTime.makeUnsafe(historyFile.modifiedAtMs))),
                atime: Option.none(),
                birthtime: Option.none(),
                dev: 0n,
                ino: Option.none(),
                mode: 0,
                nlink: Option.none(),
                uid: Option.none(),
                gid: Option.none(),
                rdev: Option.none(),
                size: ByteSize.bytes(1),
                blksize: Option.none(),
                blocks: Option.none(),
              })),
          }),
        ),
      ),
    ),
  );
  return yield* Effect.service(OutsideTurnSync.OutsideTurnSync).pipe(Effect.provide(context));
});

const layerTest = makePersistenceLayers().layerAll;

it.effect("adds each outside turn once, after this server's own runs", () =>
  Effect.gen(function* () {
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const native = [outsideTurn("phone-1", 1), outsideTurn("phone-2", 2)];
    const known: Array<ReadonlyArray<string>> = [];
    const outsideTurnSync = yield* setup(({ knownNativeTurnIds }) =>
      Effect.sync(() => {
        known.push([...knownNativeTurnIds]);
        return {
          turns: native.filter((turn) => !knownNativeTurnIds.has(turn.nativeTurnId)),
          hasUnfinishedTurn: false,
        };
      }),
    );

    expect(yield* outsideTurnSync.sync(threadId)).toEqual({ addedTurns: 2, state: "synced" });
    expect(yield* outsideTurnSync.sync(threadId)).toEqual({ addedTurns: 0, state: "synced" });

    expect(known).toEqual([["own-turn"], ["own-turn", "phone-1", "phone-2"]]);
    const { checkpoints, runs, messages, turnItems } = yield* projections.getThreadRecords(
      threadId,
      ["checkpoints", "runs", "messages", "turnItems"],
    );
    expect(runs.map((run) => [run.ordinal, run.status])).toEqual([
      [1, "completed"],
      [2, "cancelled"],
      [3, "completed"],
      [4, "completed"],
    ]);
    expect(checkpoints.map(({ id, status }) => [id, status])).toEqual(
      runs.slice(2).map((run) => [run.checkpointId, "missing"]),
    );
    expect(messages.map((message) => [message.role, message.text])).toEqual([
      ["user", "Ask phone-1"],
      ["assistant", "Answer phone-1"],
      ["user", "Ask phone-2"],
      ["assistant", "Answer phone-2"],
    ]);
    expect(turnItems.map((item) => item.type)).toEqual([
      "user_message",
      "command_execution",
      "assistant_message",
      "user_message",
      "command_execution",
      "assistant_message",
    ]);
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

it.effect("continues an imported thread after the last turn that the import holds", () =>
  Effect.gen(function* () {
    const sink = yield* EventSink.EventSinkV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const importedThreadId = ThreadId.make("import:codex:native-thread");
    const importedProviderThreadId = ProviderThreadId.make("provider-thread:imported");
    const reads: Array<{ readonly known: ReadonlyArray<string>; readonly until: string }> = [];
    const outsideTurnSync = yield* setup(({ knownNativeTurnIds, recordedUntil }) =>
      Effect.sync(() => {
        reads.push({
          known: [...knownNativeTurnIds],
          until: DateTime.formatIso(recordedUntil),
        });
        return {
          turns: knownNativeTurnIds.has("phone") ? [] : [outsideTurn("phone", 0)],
          hasUnfinishedTurn: false,
        };
      }),
    );
    yield* sink.write({
      events: [
        threadCreatedEvent(
          "imported-thread",
          makeThread(importedThreadId, now, {
            activeProviderThreadId: importedProviderThreadId,
            historyOrigin: "v1_import",
          }),
        ),
        providerThreadUpdatedEvent(
          "imported-provider-thread",
          makeProviderThread(importedThreadId, importedProviderThreadId, now, {
            createdAt: DateTime.add(now, { milliseconds: 100 }),
            nativeThreadRef: nativeThread.nativeThreadRef,
            nativeMetadata: {
              importedThroughTurn: { nativeId: "imported", startedAt: DateTime.formatIso(now) },
            },
          }),
        ),
        ...ImportedHistory.importedMessageEvents({
          prefix: "import",
          threadId: importedThreadId,
          index: 0,
          message: {
            role: "assistant",
            text: "Imported answer",
            createdAt: DateTime.formatIso(DateTime.add(now, { milliseconds: 900 })),
          },
        }),
      ],
    });

    expect(yield* outsideTurnSync.sync(importedThreadId)).toMatchObject({ addedTurns: 1 });
    expect(yield* outsideTurnSync.sync(importedThreadId)).toMatchObject({ addedTurns: 0 });

    const until = DateTime.formatIso(now);
    expect(reads).toEqual([
      { known: ["imported"], until },
      { known: ["phone", "imported"], until },
    ]);
    const { messages } = yield* projections.getThreadRecords(importedThreadId, ["messages"]);
    expect(messages.map((message) => [message.text, message.runId === null])).toEqual([
      ["Imported answer", true],
      ["Ask phone", false],
      ["Answer phone", false],
    ]);
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

it.effect("knows the turns that another account ran in the same conversation", () =>
  Effect.gen(function* () {
    const sink = yield* EventSink.EventSinkV2;
    const otherProviderThreadId = ProviderThreadId.make("provider-thread:other-account");
    const reads: Array<{ readonly known: ReadonlySet<string>; readonly until: string }> = [];
    const outsideTurnSync = yield* setup(({ knownNativeTurnIds, recordedUntil }) =>
      Effect.sync(() => {
        reads.push({ known: knownNativeTurnIds, until: DateTime.formatIso(recordedUntil) });
        return { turns: [], hasUnfinishedTurn: false };
      }),
    );
    yield* sink.write({
      events: [
        providerThreadUpdatedEvent(
          "other-account",
          makeProviderThread(threadId, otherProviderThreadId, now, nativeThread),
        ),
        providerTurnEvent({
          id: ProviderTurnId.make("provider-turn:other-account"),
          providerThreadId: otherProviderThreadId,
          nativeTurnId: "other-account-turn",
          startedAt: DateTime.add(now, { seconds: 60, milliseconds: 850 }),
        }),
      ],
    });

    yield* outsideTurnSync.sync(threadId);

    expect(reads).toEqual([
      {
        known: new Set(["own-turn", "other-account-turn"]),
        until: DateTime.formatIso(DateTime.add(now, { minutes: 1 })),
      },
    ]);
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

it.effect("leaves the thread alone when a run starts here while the history is read", () =>
  Effect.gen(function* () {
    const sink = yield* EventSink.EventSinkV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const outsideTurnSync = yield* setup(() =>
      sink
        .write({
          events: [
            runEvent(
              "started-here",
              "run.created",
              makeRun(threadId, RunId.make("run:started-here"), now, {
                ordinal: 3,
                providerThreadId,
                status: "running",
              }),
            ),
          ],
        })
        .pipe(
          Effect.orDie,
          Effect.as({ turns: [outsideTurn("phone-1", 1)], hasUnfinishedTurn: false }),
        ),
    );

    expect(yield* outsideTurnSync.sync(threadId)).toEqual({ addedTurns: 0, state: "busy" });
    const { runs } = yield* projections.getThreadRecords(threadId, ["runs"]);
    expect(runs.map((run) => run.id)).toEqual([
      "run:own",
      "run:removed-from-queue",
      "run:started-here",
    ]);
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

it.effect("does not bring back a turn that a rewind removed while the history is read", () =>
  Effect.gen(function* () {
    const sink = yield* EventSink.EventSinkV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const outsideTurnSync = yield* setup(() =>
      sink
        .write({
          events: [
            providerThreadUpdatedEvent(
              "rewound",
              makeProviderThread(threadId, providerThreadId, now, {
                ...nativeThread,
                updatedAt: DateTime.add(now, { minutes: 2 }),
              }),
            ),
          ],
        })
        .pipe(
          Effect.orDie,
          Effect.as({ turns: [outsideTurn("discarded", 1)], hasUnfinishedTurn: false }),
        ),
    );

    expect(yield* outsideTurnSync.sync(threadId)).toEqual({ addedTurns: 0, state: "busy" });
    const { runs } = yield* projections.getThreadRecords(threadId, ["runs"]);
    expect(runs).toHaveLength(2);
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

it.effect("opens a settled and snoozed thread again only for a message sent after that", () =>
  Effect.gen(function* () {
    const sink = yield* EventSink.EventSinkV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const native: Array<ProviderAdapter.ProviderAdapterOutsideTurn> = [];
    const outsideTurnSync = yield* setup(({ knownNativeTurnIds }) =>
      Effect.sync(() => ({
        turns: native.filter((turn) => !knownNativeTurnIds.has(turn.nativeTurnId)),
        hasUnfinishedTurn: false,
      })),
    );
    const putAwayAt = DateTime.add(now, { minutes: 5 });
    const snoozedUntil = DateTime.add(now, { days: 1 });
    const { thread } = yield* projections.getThreadRecords(threadId, []);
    yield* sink.write({
      events: [
        {
          id: EventId.make("event:put-away"),
          type: "thread.settled",
          threadId,
          occurredAt: putAwayAt,
          payload: {
            ...thread,
            settledOverride: "settled",
            settledAt: putAwayAt,
            snoozedUntil,
            snoozedAt: putAwayAt,
          },
        },
      ],
    });
    const syncThread = Effect.gen(function* () {
      yield* outsideTurnSync.sync(threadId);
      const { thread } = yield* projections.getThreadRecords(threadId, []);
      return [thread.settledOverride, thread.snoozedUntil];
    });

    native.push(outsideTurn("before", 1));
    expect(yield* syncThread).toEqual(["settled", snoozedUntil]);
    native.push(outsideTurn("after", 10));
    expect(yield* syncThread).toEqual([null, null]);
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

it.effect("waits for a provider update before it reads the history", () =>
  Effect.gen(function* () {
    const installationGate = makeInstallationGate();
    const updated = yield* Deferred.make<void>();
    let reads = 0;
    const outsideTurnSync = yield* setup(
      () =>
        Effect.sync(() => {
          reads += 1;
          return { turns: [], hasUnfinishedTurn: false };
        }),
      undefined,
      installationGate,
    );
    const updating = yield* installationGate
      .update([TEST_PROVIDER_INSTANCE_ID], Deferred.await(updated))
      .pipe(Effect.forkChild({ startImmediately: true }));
    const syncing = yield* outsideTurnSync
      .sync(threadId)
      .pipe(Effect.forkChild({ startImmediately: true }));
    yield* TestClock.adjust("1 minute");
    expect(reads).toBe(0);
    yield* Deferred.succeed(updated, undefined);
    yield* Fiber.join(updating);
    expect(yield* Fiber.join(syncing)).toEqual({ addedTurns: 0, state: "synced" });
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

it.effect("adds outside turns before a message without reading an unchanged history again", () =>
  Effect.gen(function* () {
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    yield* TestClock.setTime(DateTime.toEpochMillis(DateTime.add(now, { hours: 1 })));
    const historyFile = { modifiedAtMs: DateTime.toEpochMillis(now) };
    const native = [outsideTurn("phone-1", 1)];
    let reads = 0;
    const outsideTurnSync = yield* setup(({ knownNativeTurnIds }) => {
      reads += 1;
      return Effect.succeed({
        turns: native.filter((turn) => !knownNativeTurnIds.has(turn.nativeTurnId)),
        hasUnfinishedTurn: false,
        historyPath,
      });
    }, historyFile);
    const readPrompts = projections
      .getThreadRecords(threadId, ["messages"])
      .pipe(
        Effect.map(({ messages }) =>
          messages.flatMap(({ role, text }) => (role === "user" ? text : [])),
        ),
      );

    yield* outsideTurnSync.syncBeforeMessage(threadId);
    yield* outsideTurnSync.syncBeforeMessage(threadId);
    expect([yield* readPrompts, reads]).toEqual([["Ask phone-1"], 1]);

    native.push(outsideTurn("phone-2", 2));
    historyFile.modifiedAtMs = DateTime.toEpochMillis(yield* DateTime.now);
    yield* outsideTurnSync.syncBeforeMessage(threadId);
    expect([yield* readPrompts, reads]).toEqual([["Ask phone-1", "Ask phone-2"], 2]);
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

it.effect("lets a message go out when the history cannot be read in time", () =>
  Effect.gen(function* () {
    const outsideTurnSync = yield* setup(() => Effect.never);
    const syncing = yield* outsideTurnSync.syncBeforeMessage(threadId).pipe(Effect.forkChild);
    yield* TestClock.adjust("5 seconds");
    yield* Fiber.join(syncing);
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

it.effect("reads an unfinished history again only after its file changes or a rewind", () =>
  Effect.gen(function* () {
    const sink = yield* EventSink.EventSinkV2;
    yield* TestClock.setTime(DateTime.toEpochMillis(DateTime.add(now, { hours: 1 })));
    const historyFile = { modifiedAtMs: DateTime.toEpochMillis(now) };
    let reads = 0;
    const outsideTurnSync = yield* setup(
      () =>
        Effect.sync(() => {
          reads += 1;
          return { turns: [], hasUnfinishedTurn: true, historyPath };
        }),
      historyFile,
    );
    const following = yield* Effect.all(
      [outsideTurnSync.follow(threadId), outsideTurnSync.follow(threadId)],
      { concurrency: "unbounded" },
    ).pipe(Effect.forkChild);

    yield* TestClock.adjust("1 minute");
    expect(reads).toBe(1);

    historyFile.modifiedAtMs = DateTime.toEpochMillis(yield* DateTime.now);
    yield* TestClock.adjust("6 seconds");
    expect(reads).toBe(2);

    historyFile.modifiedAtMs = DateTime.toEpochMillis(yield* DateTime.now);
    yield* TestClock.adjust("10 seconds");
    expect(reads).toBe(2);
    yield* TestClock.adjust("1 minute");
    expect(reads).toBe(3);

    yield* sink.write({
      events: [
        providerThreadUpdatedEvent(
          "rewound",
          makeProviderThread(threadId, providerThreadId, now, {
            ...nativeThread,
            updatedAt: yield* DateTime.now,
          }),
        ),
      ],
    });
    yield* TestClock.adjust("1 minute");
    expect(reads).toBe(4);
    yield* Fiber.interrupt(following);
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

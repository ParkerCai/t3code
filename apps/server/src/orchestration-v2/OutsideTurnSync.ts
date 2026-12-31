import type { ProviderSessionId, ProviderThreadId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { DEFAULT_MODEL, DEFAULT_MODEL_BY_PROVIDER } from "@t3tools/contracts/model";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import {
  OrchestrationV2SyncOutsideTurnsError,
  type OrchestrationV2AppThread,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ExecutionNode,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2ProviderTurn,
  type OrchestrationV2Run,
  type OrchestrationV2SyncOutsideTurnsResult,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import { resolveProjectProviderInstanceEnabled } from "@t3tools/contracts/settings";
import { makeProviderFailureTurnItem } from "@t3tools/provider-core/server/failure";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import { routineSpan } from "@t3tools/shared/observability";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Semaphore from "effect/Semaphore";

import * as ProviderInstallationGate from "../provider/ProviderInstallationGate.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as CheckpointService from "./CheckpointService.ts";
import { conversationProviderThread } from "./contextBoundary.ts";
import * as EffectOutbox from "./EffectOutbox.ts";
import * as EventSink from "./EventSink.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as RuntimePolicy from "./RuntimePolicy.ts";
import * as ThreadCommandExecutor from "./ThreadCommandExecutor.ts";

const UNFINISHED_RUN_STATUSES = [
  "preparing",
  "queued",
  "starting",
  "running",
  "waiting",
] as const satisfies ReadonlyArray<OrchestrationV2Run["status"]>;

const isUnfinished = ({ status }: OrchestrationV2Run) =>
  UNFINISHED_RUN_STATUSES.some((unfinished) => unfinished === status);

const PASSING_VIEW_DELAY: Duration.Input = "1 second";
const HISTORY_CHECK_INTERVAL: Duration.Input = "3 seconds";
const BUSY_RETRY_DELAY: Duration.Input = "10 seconds";
const FAILED_RETRY_DELAY: Duration.Input = "1 minute";
const MESSAGE_SYNC_TIMEOUT: Duration.Input = "5 seconds";
const HISTORY_SETTLE_MS = 2_000;
const HISTORY_RETRY_MS = 60_000;
const UNFINISHED_RETRY_MS = 20_000;
const HISTORY_RECHECK_MS = 10 * 60_000;
const CONTINUED_WITHOUT_MESSAGE = "Continued without a new message.";

type OutsideTurnItem = ProviderAdapter.ProviderAdapterOutsideTurnItem;

interface SyncTarget {
  readonly thread: OrchestrationV2AppThread;
  readonly providerThread: OrchestrationV2ProviderThread;
  readonly conversationProviderThreadIds: ReadonlySet<ProviderThreadId>;
  readonly nativeThreadId: string;
  readonly latestRunOrdinal: number;
  readonly modelSelection: ModelSelection;
}

interface RecordedTurns {
  readonly nativeTurnIds: ReadonlySet<string>;
  readonly until: DateTime.Utc;
}

interface HistoryRead {
  readonly nativeThreadId: string;
  readonly providerThreadUpdatedAt: DateTime.Utc;
  readonly path?: string;
  readonly syncedVersion?: string;
  readonly hasUnfinishedTurn?: boolean;
  readonly readAtMs: number;
}

interface HistoryFileState {
  readonly version: string;
  readonly modifiedAtMs: number;
}

export class OutsideTurnSync extends Context.Service<
  OutsideTurnSync,
  {
    /** Adds the turns that another client of the provider ran in this thread's conversation. */
    readonly sync: (
      threadId: ThreadId,
    ) => Effect.Effect<OrchestrationV2SyncOutsideTurnsResult, OrchestrationV2SyncOutsideTurnsError>;
    /**
     * Adds outside turns before a new message takes its place after them: runs are append-only, so
     * a turn that the message passes can never be added. The message goes out even if this fails.
     */
    readonly syncBeforeMessage: (threadId: ThreadId) => Effect.Effect<void>;
    /** Syncs an open thread each time its conversation changes outside T3 Code, until interrupted. */
    readonly follow: (threadId: ThreadId) => Effect.Effect<void>;
  }
>()("t3/orchestration-v2/OutsideTurnSync") {}

const laterOf = (left: DateTime.Utc, right: DateTime.Utc) =>
  DateTime.isGreaterThan(left, right) ? left : right;

const nodeKindOf = (
  type: Exclude<OutsideTurnItem["content"]["type"], "user_message" | "compaction">,
): OrchestrationV2ExecutionNode["kind"] =>
  type === "assistant_message" || type === "reasoning" ? type : "tool_call";

const latestUserMessageAt = (turns: ReadonlyArray<ProviderAdapter.ProviderAdapterOutsideTurn>) =>
  turns
    .flatMap(({ items }) => items)
    .filter(({ content }) => content.type === "user_message")
    .map(({ startedAt }) => startedAt)
    .reduce<DateTime.Utc | undefined>(
      (latest, at) => (latest === undefined ? at : laterOf(latest, at)),
      undefined,
    );

const hasConversation = (turn: ProviderAdapter.ProviderAdapterOutsideTurn) =>
  turn.failure !== undefined || turn.items.some((item) => item.content.type !== "compaction");

const make = Effect.gen(function* () {
  const eventSink = yield* EventSink.EventSinkV2;
  const fileSystem = yield* FileSystem.FileSystem;
  const ids = yield* IdAllocator.IdAllocatorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const registry = yield* ProviderAdapterRegistry.ProviderAdapterRegistryV2;
  const threadCommands = yield* ThreadCommandExecutor.ThreadCommandExecutor;
  const checkpoints = yield* CheckpointService.CheckpointServiceV2;
  const runtimePolicies = yield* RuntimePolicy.RuntimePolicyV2;
  const settings = yield* ServerSettings.ServerSettingsService;
  const effectOutbox = yield* EffectOutbox.EffectOutboxV2;
  const installationGate = yield* ProviderInstallationGate.ProviderInstallationGate;
  const syncs = yield* KeyedLock.make<ThreadId>();
  const readers = yield* Semaphore.make(2);
  const historyReads = new Map<ThreadId, HistoryRead>();
  const conversationIds = new Map<
    ThreadId,
    { readonly key: string; readonly id: ProviderThreadId | null }
  >();

  const readConversationId = Effect.fn("OutsideTurnSync.readConversationId", {
    attributes: routineSpan,
  })(function* (
    thread: OrchestrationV2AppThread,
    providerThreads: ReadonlyArray<OrchestrationV2ProviderThread>,
    latestRun: OrchestrationV2Run | undefined,
  ) {
    if (latestRun === undefined || providerThreads.length < 2) return thread.activeProviderThreadId;
    const key = `${latestRun.id}:${latestRun.status}:${thread.activeProviderThreadId}`;
    const known = conversationIds.get(thread.id);
    if (known?.key === key) return known.id;
    const records = yield* projections.getThreadRecords(
      thread.id,
      ["providerThreads", "runs", "turnItems"],
      { turnItemTypes: ["user_message"] },
    );
    const id = conversationProviderThread(records)?.id ?? null;
    conversationIds.set(thread.id, { key, id });
    return id;
  });

  const readTarget = Effect.fn("OutsideTurnSync.readTarget", { attributes: routineSpan })(
    function* (threadId: ThreadId) {
      const { thread, providerThreads, runs } = yield* projections.getThreadRecords(
        threadId,
        ["providerThreads", "runs"],
        { runStatuses: UNFINISHED_RUN_STATUSES, latestRunLimit: 1 },
      );
      if (
        thread.deletedAt !== null ||
        thread.handoff?.state === "departing" ||
        thread.handoff?.state === "departed"
      ) {
        return "unsupported" as const;
      }
      if (runs.some(isUnfinished)) return "busy" as const;
      const latestRun = runs.toSorted((left, right) => left.ordinal - right.ordinal).at(-1);
      const conversations = providerThreads.filter(
        (candidate) => candidate.appThreadId === threadId && candidate.ownerNodeId === null,
      );
      const conversationId = yield* readConversationId(thread, conversations, latestRun);
      const providerThread = conversations.find((candidate) => candidate.id === conversationId);
      const nativeThreadId = providerThread?.nativeThreadRef?.nativeId;
      if (providerThread === undefined || nativeThreadId == null) return "unsupported" as const;
      const { driver, providerInstanceId: instanceId } = providerThread;
      return {
        thread,
        providerThread,
        conversationProviderThreadIds: new Set(
          conversations.flatMap(({ id, nativeThreadRef }) =>
            nativeThreadRef?.nativeId === nativeThreadId ? id : [],
          ),
        ),
        nativeThreadId,
        latestRunOrdinal: latestRun?.ordinal ?? 0,
        modelSelection: [thread.modelSelection, latestRun?.modelSelection].find(
          (selection) => selection?.instanceId === instanceId,
        ) ?? { instanceId, model: DEFAULT_MODEL_BY_PROVIDER[driver] ?? DEFAULT_MODEL },
      } satisfies SyncTarget;
    },
  );

  const readProviderTurns = Effect.fn("OutsideTurnSync.readProviderTurns")(function* ({
    thread,
    conversationProviderThreadIds,
  }: SyncTarget) {
    const { providerTurns } = yield* projections.getThreadRecords(thread.id, ["providerTurns"]);
    return providerTurns.filter((turn) => conversationProviderThreadIds.has(turn.providerThreadId));
  });

  const readRecordedTurns = Effect.fn("OutsideTurnSync.readRecordedTurns")(function* (
    { thread, providerThread }: SyncTarget,
    providerTurns: ReadonlyArray<OrchestrationV2ProviderTurn>,
  ) {
    const importedThroughTurn = providerThread.nativeMetadata?.importedThroughTurn;
    const nativeTurnIds = new Set(
      providerTurns.flatMap((turn) => turn.nativeTurnRef?.nativeId ?? []),
    );
    let recordedAt = providerTurns.flatMap(({ startedAt }) =>
      startedAt === null ? [] : DateTime.startOf(startedAt, "second"),
    );
    if (importedThroughTurn !== undefined) {
      nativeTurnIds.add(importedThroughTurn.nativeId);
      recordedAt.push(DateTime.makeUnsafe(importedThroughTurn.startedAt));
    }
    if (recordedAt.length === 0 && thread.historyOrigin === "v1_import") {
      const { messages } = yield* projections.getThreadRecords(thread.id, ["messages"]);
      recordedAt = messages.flatMap(({ runId, createdAt }) => (runId === null ? createdAt : []));
    }
    return {
      nativeTurnIds,
      until: recordedAt.reduce(laterOf, DateTime.startOf(providerThread.createdAt, "second")),
    } satisfies RecordedTurns;
  });

  const isRewinding = Effect.fn("OutsideTurnSync.isRewinding")(function* ({
    rollbackRequestId,
  }: OrchestrationV2AppThread) {
    if (rollbackRequestId === undefined) return false;
    const effects = yield* effectOutbox.listByCommandId(rollbackRequestId);
    return effects.some(({ status }) => status === "pending" || status === "running");
  });

  const readHistoryFile = (path: string) =>
    fileSystem.stat(path).pipe(
      Effect.map((info): HistoryFileState => {
        const modifiedAtMs = Option.getOrUndefined(info.mtime)?.getTime() ?? 0;
        return { version: `${modifiedAtMs}:${info.size}`, modifiedAtMs };
      }),
      Effect.orElseSucceed(() => undefined),
    );

  const turnEvents = Effect.fn("OutsideTurnSync.turnEvents")(function* (input: {
    readonly target: SyncTarget;
    readonly cwd: string;
    readonly turn: ProviderAdapter.ProviderAdapterOutsideTurn;
    readonly runOrdinal: number;
    readonly providerTurnOrdinal: number;
  }) {
    const { turn } = input;
    const { thread, providerThread } = input.target;
    const { driver, providerInstanceId } = providerThread;
    const threadId = thread.id;
    const runId = ids.derive.run({ threadId, ordinal: input.runOrdinal });
    const attemptId = ids.derive.runAttempt({ runId, attemptOrdinal: 1 });
    const rootNodeId = ids.derive.rootNode({ runId });
    const threadTurnId = `${threadId}:${turn.nativeTurnId}`;
    const providerTurnId = ids.derive.providerTurn({ driver, nativeTurnId: threadTurnId });
    const checkpointScope = yield* checkpoints.prepareRootRunScope({
      threadId,
      runId,
      rootNodeId,
      providerThreadId: providerThread.id,
      cwd: input.cwd,
      createdAt: turn.startedAt,
    });
    const checkpoint = yield* checkpoints.capture({
      scope: checkpointScope,
      runId,
      nodeId: rootNodeId,
      ordinalWithinScope: input.runOrdinal,
      appRunOrdinal: input.runOrdinal,
      capturedAt: turn.completedAt,
      forceMissing: true,
    });
    const occurredAt = yield* DateTime.now;
    const events: Array<OrchestrationV2DomainEvent> = [];
    const eventBase = Effect.map(ids.allocate.event({ threadId }), (id) => ({
      id,
      threadId,
      runId,
      driver,
      providerInstanceId,
      occurredAt,
    }));

    const nativeItemIdOf = (item: OutsideTurnItem) => `${threadTurnId}:${item.nativeItemId}`;
    const nativeItemRefOf = (item: OutsideTurnItem) => ({
      driver,
      nativeId: item.nativeItemId,
      strength: "strong" as const,
    });
    const addMessage = Effect.fnUntraced(function* (message: OrchestrationV2ConversationMessage) {
      events.push({ ...(yield* eventBase), type: "message.updated", payload: message });
    });
    const addTurnItem = Effect.fnUntraced(function* (turnItem: OrchestrationV2TurnItem) {
      events.push({ ...(yield* eventBase), type: "turn-item.updated", payload: turnItem });
    });
    const addNode = Effect.fnUntraced(function* (node: OrchestrationV2ExecutionNode) {
      events.push({
        ...(yield* eventBase),
        nodeId: node.id,
        type: "node.updated",
        payload: node,
      });
    });

    const firstItem = turn.items.find((item) => item.content.type !== "compaction");
    const promptItem = firstItem?.content.type === "user_message" ? firstItem : undefined;
    const promptMessageId = ids.derive.messageFromProviderItem({
      driver,
      nativeItemId:
        promptItem === undefined ? `${threadTurnId}:prompt` : nativeItemIdOf(promptItem),
    });
    const addUserMessage = Effect.fnUntraced(function* (message: {
      readonly id: typeof promptMessageId;
      readonly item: OutsideTurnItem | undefined;
      readonly inputIntent: "turn_start" | "steer";
      readonly ordinal: number;
    }) {
      const content =
        message.item?.content.type === "user_message"
          ? message.item.content
          : { text: CONTINUED_WITHOUT_MESSAGE, attachments: [] };
      const at = message.item?.startedAt ?? turn.startedAt;
      const authorship = {
        createdBy: message.item === undefined ? ("agent" as const) : ("user" as const),
        creationSource: "provider" as const,
      };
      yield* addMessage({
        ...authorship,
        id: message.id,
        threadId,
        runId,
        nodeId: rootNodeId,
        role: "user",
        text: content.text,
        attachments: content.attachments,
        streaming: false,
        createdAt: at,
        updatedAt: at,
      });
      yield* addTurnItem({
        ...authorship,
        id: ids.derive.userTurnItem({ messageId: message.id }),
        threadId,
        runId,
        nodeId: rootNodeId,
        providerThreadId: providerThread.id,
        providerTurnId,
        nativeItemRef: message.item === undefined ? null : nativeItemRefOf(message.item),
        parentItemId: null,
        ordinal: message.ordinal,
        status: "completed",
        title: null,
        startedAt: at,
        completedAt: at,
        updatedAt: at,
        type: "user_message",
        messageId: message.id,
        inputIntent: message.inputIntent,
        text: content.text,
        attachments: content.attachments,
      });
    });

    events.push(
      {
        ...(yield* eventBase),
        type: "run.created",
        payload: {
          id: runId,
          threadId,
          ordinal: input.runOrdinal,
          providerInstanceId,
          modelSelection: input.target.modelSelection,
          providerThreadId: providerThread.id,
          userMessageId: promptMessageId,
          rootNodeId,
          activeAttemptId: attemptId,
          status: turn.status,
          queuePosition: null,
          requestedAt: turn.startedAt,
          startedAt: turn.startedAt,
          completedAt: turn.completedAt,
          checkpointId: checkpoint.id,
          contextHandoffId: null,
        },
      },
      {
        ...(yield* eventBase),
        nodeId: rootNodeId,
        type: "run-attempt.created",
        payload: {
          id: attemptId,
          nativeThreadId: input.target.nativeThreadId,
          runId,
          attemptOrdinal: 1,
          rootNodeId,
          providerInstanceId,
          providerThreadId: providerThread.id,
          providerTurnId,
          reason: "initial",
          status: turn.status,
          startedAt: turn.startedAt,
          completedAt: turn.completedAt,
        },
      },
    );
    yield* addNode({
      id: rootNodeId,
      threadId,
      runId,
      parentNodeId: null,
      rootNodeId,
      kind: "root_turn",
      status: turn.status,
      countsForRun: true,
      providerThreadId: providerThread.id,
      providerTurnId,
      nativeItemRef: null,
      runtimeRequestId: null,
      checkpointScopeId: checkpointScope.id,
      startedAt: turn.startedAt,
      completedAt: turn.completedAt,
    });
    events.push(
      {
        ...(yield* eventBase),
        nodeId: rootNodeId,
        type: "provider-turn.updated",
        payload: {
          id: providerTurnId,
          providerThreadId: providerThread.id,
          nodeId: rootNodeId,
          runAttemptId: attemptId,
          nativeTurnRef: { driver, nativeId: turn.nativeTurnId, strength: "strong" },
          ordinal: input.providerTurnOrdinal,
          status: turn.status,
          startedAt: turn.startedAt,
          completedAt: turn.completedAt,
        },
      },
      {
        ...(yield* eventBase),
        nodeId: rootNodeId,
        type: "checkpoint-scope.created",
        payload: checkpointScope,
      },
      {
        ...(yield* eventBase),
        nodeId: rootNodeId,
        type: "checkpoint.captured",
        payload: checkpoint,
      },
    );
    yield* addUserMessage({
      id: promptMessageId,
      item: promptItem,
      inputIntent: "turn_start",
      ordinal: 1,
    });

    for (const [index, item] of turn.items.entries()) {
      if (item === promptItem) continue;
      const ordinal = index + 2;
      const { content } = item;
      const source = { driver, nativeItemId: nativeItemIdOf(item) };
      if (content.type === "user_message") {
        yield* addUserMessage({
          id: ids.derive.messageFromProviderItem(source),
          item,
          inputIntent: "steer",
          ordinal,
        });
        continue;
      }
      const nodeId =
        content.type === "compaction" ? rootNodeId : ids.derive.nodeFromProviderItem(source);
      const common = {
        id: ids.derive.turnItemFromProviderItem(source),
        threadId,
        runId,
        nodeId,
        providerThreadId: providerThread.id,
        providerTurnId,
        nativeItemRef: nativeItemRefOf(item),
        parentItemId: null,
        ordinal,
        startedAt: item.startedAt,
        completedAt: item.completedAt,
        updatedAt: item.completedAt,
      };
      if (content.type !== "compaction") {
        yield* addNode({
          id: nodeId,
          threadId,
          runId,
          parentNodeId: rootNodeId,
          rootNodeId,
          kind: nodeKindOf(content.type),
          status: content.type === "assistant_message" ? "completed" : content.status,
          countsForRun: false,
          providerThreadId: providerThread.id,
          providerTurnId,
          nativeItemRef: common.nativeItemRef,
          runtimeRequestId: null,
          checkpointScopeId: null,
          startedAt: item.startedAt,
          completedAt: item.completedAt,
        });
      }
      if (content.type !== "assistant_message") {
        yield* addTurnItem({ ...common, ...content });
        continue;
      }
      const messageId = ids.derive.messageFromProviderItem(source);
      yield* addMessage({
        createdBy: "agent",
        creationSource: "provider",
        id: messageId,
        threadId,
        runId,
        nodeId,
        role: "assistant",
        text: content.text,
        attachments: [],
        streaming: false,
        createdAt: item.startedAt,
        updatedAt: item.completedAt,
      });
      yield* addTurnItem({
        ...common,
        ...content,
        status: "completed",
        title: null,
        messageId,
        streaming: false,
      });
    }
    if (turn.failure !== undefined) {
      yield* addTurnItem(
        makeProviderFailureTurnItem({
          driver,
          threadId,
          runId,
          nodeId: rootNodeId,
          providerThreadId: providerThread.id,
          providerTurnId,
          itemOrdinal: turn.items.length + 2,
          failure: turn.failure,
          occurredAt: turn.completedAt,
        }),
      );
    }
    return events;
  });

  const reopenEvents = Effect.fn("OutsideTurnSync.reopenEvents")(function* (
    thread: OrchestrationV2AppThread,
    userMessageAt: DateTime.Utc | undefined,
  ) {
    if (userMessageAt === undefined) return [];
    const continuedAfter = (at: DateTime.Utc | null | undefined) =>
      at == null || DateTime.isGreaterThan(userMessageAt, at);
    const occurredAt = yield* DateTime.now;
    const events: Array<OrchestrationV2DomainEvent> = [];
    let reopened = thread;
    if (reopened.settledOverride === "settled" && continuedAfter(reopened.settledAt)) {
      reopened = {
        ...reopened,
        settledOverride: null,
        settledAt: null,
        unsettledAt: occurredAt,
        updatedAt: occurredAt,
      };
      events.push({
        id: yield* ids.allocate.event({ threadId: thread.id }),
        type: "thread.unsettled",
        threadId: thread.id,
        occurredAt,
        payload: reopened,
      });
    }
    if (reopened.snoozedUntil != null && continuedAfter(reopened.snoozedAt)) {
      reopened = { ...reopened, snoozedUntil: null, snoozedAt: null, updatedAt: occurredAt };
      events.push({
        id: yield* ids.allocate.event({ threadId: thread.id }),
        type: "thread.unsnoozed",
        threadId: thread.id,
        occurredAt,
        payload: reopened,
      });
    }
    return events;
  });

  const addTurns = Effect.fn("OutsideTurnSync.addTurns")(function* (input: {
    readonly target: SyncTarget;
    readonly cwd: string;
    readonly providerSessionId: ProviderSessionId;
    readonly providerTurns: ReadonlyArray<OrchestrationV2ProviderTurn>;
    readonly outsideTurns: ReadonlyArray<ProviderAdapter.ProviderAdapterOutsideTurn>;
  }) {
    const { target, outsideTurns } = input;
    const { thread, providerThread, latestRunOrdinal } = target;
    const threadId = thread.id;
    const lastProviderTurnOrdinal = input.providerTurns.reduce(
      (latest, turn) => Math.max(latest, turn.ordinal),
      0,
    );
    const events = yield* Effect.forEach(outsideTurns, (turn, index) =>
      turnEvents({
        target,
        cwd: input.cwd,
        turn,
        runOrdinal: latestRunOrdinal + index + 1,
        providerTurnOrdinal: lastProviderTurnOrdinal + index + 1,
      }),
    );
    return yield* threadCommands.withLock(
      threadId,
      Effect.gen(function* () {
        const current = yield* readTarget(threadId);
        if (
          current === "unsupported" ||
          current === "busy" ||
          current.latestRunOrdinal !== latestRunOrdinal ||
          current.providerThread.id !== providerThread.id ||
          !DateTime.Equivalence(current.providerThread.updatedAt, providerThread.updatedAt) ||
          (yield* isRewinding(current.thread))
        ) {
          return undefined;
        }
        const updatedAt = outsideTurns.reduce(
          (latest, turn) => laterOf(latest, turn.completedAt),
          laterOf(current.thread.updatedAt, current.providerThread.updatedAt),
        );
        yield* eventSink.write({
          events: [
            ...(yield* reopenEvents(current.thread, latestUserMessageAt(outsideTurns))),
            ...events.flat(),
            {
              id: yield* ids.allocate.event({ threadId }),
              type: "provider-thread.updated",
              threadId,
              driver: providerThread.driver,
              providerInstanceId: providerThread.providerInstanceId,
              occurredAt: yield* DateTime.now,
              payload: {
                ...current.providerThread,
                providerSessionId: input.providerSessionId,
                contextUsage: null,
                firstRunOrdinal: current.providerThread.firstRunOrdinal ?? latestRunOrdinal + 1,
                lastRunOrdinal: latestRunOrdinal + outsideTurns.length,
                updatedAt,
              },
            },
          ],
        });
        return updatedAt;
      }),
    );
  });

  const newProviderSessionId = Effect.fn("OutsideTurnSync.newProviderSessionId")(function* (
    { instanceId: providerInstanceId, getCapabilities }: ProviderAdapter.ProviderAdapter["Service"],
    threadId: ThreadId,
  ) {
    const { sessions } = yield* getCapabilities();
    return sessions.supportsMultipleProviderThreadsPerSession
      ? ids.derive.providerSession({ providerInstanceId })
      : yield* ids.allocate.providerSession({ providerInstanceId, threadId });
  });

  const lastHistoryRead = ({ thread, providerThread, nativeThreadId }: SyncTarget) => {
    const last = historyReads.get(thread.id);
    return last?.nativeThreadId === nativeThreadId &&
      DateTime.Equivalence(last.providerThreadUpdatedAt, providerThread.updatedAt)
      ? last
      : undefined;
  };

  const syncTarget = Effect.fn("OutsideTurnSync.syncTarget")(function* (target: SyncTarget) {
    const { thread, providerThread, nativeThreadId } = target;
    const adapter = yield* registry.get(providerThread.providerInstanceId);
    const isEnabled = resolveProjectProviderInstanceEnabled(
      yield* settings.getSettings,
      thread.projectId,
      providerThread.providerInstanceId,
    );
    if (!isEnabled || adapter.readOutsideTurns === undefined) {
      return { addedTurns: 0, state: "unsupported" as const };
    }
    if (yield* isRewinding(thread)) return { addedTurns: 0, state: "busy" as const };
    const readStartedAtMs = DateTime.toEpochMillis(yield* DateTime.now);
    const knownPath = lastHistoryRead(target)?.path;
    const fileBefore = knownPath === undefined ? undefined : yield* readHistoryFile(knownPath);
    const providerTurns = yield* readProviderTurns(target);
    const recorded = yield* readRecordedTurns(target, providerTurns);
    const runtimePolicy = yield* runtimePolicies.resolve({
      thread,
      modelSelection: target.modelSelection,
      includeWorkspace: false,
    });
    const history = yield* installationGate
      .execute(
        providerThread.providerInstanceId,
        readers.withPermit(
          adapter.readOutsideTurns({
            threadId: thread.id,
            nativeThreadId,
            runtimePolicy,
            knownNativeTurnIds: recorded.nativeTurnIds,
            recordedUntil: recorded.until,
          }),
        ),
      )
      .pipe(
        Effect.tapError(() =>
          Effect.map(DateTime.now, (failedAt) =>
            historyReads.set(thread.id, {
              nativeThreadId,
              providerThreadUpdatedAt: providerThread.updatedAt,
              readAtMs: DateTime.toEpochMillis(failedAt),
            }),
          ),
        ),
      );
    const outsideTurns = history.turns.filter(hasConversation);
    const providerThreadUpdatedAt =
      outsideTurns.length === 0
        ? providerThread.updatedAt
        : yield* addTurns({
            target,
            cwd: runtimePolicy.cwd ?? process.cwd(),
            providerSessionId:
              providerThread.providerSessionId ?? (yield* newProviderSessionId(adapter, thread.id)),
            providerTurns,
            outsideTurns,
          });
    if (providerThreadUpdatedAt === undefined) {
      return { addedTurns: 0, state: "busy" as const };
    }

    const path = history.historyPath;
    const file =
      path === undefined || path === knownPath ? fileBefore : yield* readHistoryFile(path);
    historyReads.set(thread.id, {
      nativeThreadId,
      providerThreadUpdatedAt,
      readAtMs: readStartedAtMs,
      hasUnfinishedTurn: history.hasUnfinishedTurn,
      ...(path === undefined ? {} : { path }),
      ...(file !== undefined && file.modifiedAtMs < readStartedAtMs
        ? { syncedVersion: file.version }
        : {}),
    });
    return {
      addedTurns: outsideTurns.length,
      state: history.hasUnfinishedTurn ? ("unfinished" as const) : ("synced" as const),
    };
  });

  const sync = (threadId: ThreadId) =>
    syncs
      .withLock(
        threadId,
        Effect.gen(function* () {
          const target = yield* readTarget(threadId);
          return target === "unsupported" || target === "busy"
            ? { addedTurns: 0, state: target }
            : yield* syncTarget(target);
        }),
      )
      .pipe(
        Effect.mapError((cause) => new OrchestrationV2SyncOutsideTurnsError({ threadId, cause })),
        Effect.withSpan("OutsideTurnSync.sync"),
      );

  const syncBeforeMessage = Effect.fn("OutsideTurnSync.syncBeforeMessage", {
    attributes: routineSpan,
  })(function* (threadId: ThreadId) {
    yield* syncs
      .withLock(
        threadId,
        Effect.gen(function* () {
          const target = yield* readTarget(threadId);
          if (target === "unsupported" || target === "busy") return;
          const last = lastHistoryRead(target);
          if (last?.path !== undefined && last.syncedVersion !== undefined) {
            const file = yield* readHistoryFile(last.path);
            if (file?.version === last.syncedVersion) return;
          }
          yield* syncTarget(target);
        }),
      )
      .pipe(
        Effect.timeout(MESSAGE_SYNC_TIMEOUT),
        Effect.catchCause((cause) =>
          Effect.logWarning("Could not add outside turns before a new message.", {
            threadId,
            cause,
          }),
        ),
      );
  });

  const followOnce = Effect.fn("OutsideTurnSync.followOnce", { attributes: routineSpan })(
    function* (threadId: ThreadId) {
      const target = yield* readTarget(threadId);
      if (target === "unsupported") return FAILED_RETRY_DELAY;
      if (target === "busy") return BUSY_RETRY_DELAY;
      const last = lastHistoryRead(target);
      const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
      if (last !== undefined) {
        const readMsAgo = nowMs - last.readAtMs;
        const file = last.path === undefined ? undefined : yield* readHistoryFile(last.path);
        const canWait =
          file === undefined
            ? readMsAgo < HISTORY_RETRY_MS
            : (last.hasUnfinishedTurn === true && readMsAgo < UNFINISHED_RETRY_MS) ||
              nowMs - file.modifiedAtMs < HISTORY_SETTLE_MS ||
              (file.version === last.syncedVersion && readMsAgo < HISTORY_RECHECK_MS);
        if (canWait) return HISTORY_CHECK_INTERVAL;
      }
      const { state } = yield* syncTarget(target);
      switch (state) {
        case "synced":
        case "unfinished":
          return HISTORY_CHECK_INTERVAL;
        case "busy":
          return BUSY_RETRY_DELAY;
        case "unsupported":
          return FAILED_RETRY_DELAY;
      }
    },
  );

  const follow = Effect.fn("OutsideTurnSync.follow")(function* (threadId: ThreadId) {
    yield* Effect.sleep(PASSING_VIEW_DELAY);
    while (true) {
      const delay = yield* syncs.withLock(threadId, followOnce(threadId)).pipe(
        Effect.catch((cause) =>
          Effect.logDebug("Could not follow a thread's provider conversation.", {
            threadId,
            cause,
          }).pipe(Effect.as(FAILED_RETRY_DELAY)),
        ),
      );
      yield* Effect.sleep(delay);
    }
  });

  return OutsideTurnSync.of({ sync, syncBeforeMessage, follow });
});

export const layer = Layer.effect(OutsideTurnSync, make);

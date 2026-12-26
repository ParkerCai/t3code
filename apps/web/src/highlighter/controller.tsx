import { useEffect, useState } from "react";
import { T } from "gt-react";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { AuthProvidersManageScope } from "@t3tools/contracts/auth";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { Quote } from "@t3tools/shared/highlighter/marks";
import type { TimelineRow } from "~/components/chat/timelineRowContext";
import { toastManager } from "~/components/ui/toast";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { readThreadShell } from "~/state/entities";
import { environmentThreadDetails } from "~/state/threads";
import {
  readEnvironmentProviders,
  readPrimaryEnvironmentId,
  useConnectedEnvironmentIds,
  usePrimaryEnvironmentId,
} from "~/state/environments";
import { serverEnvironment } from "~/state/server";
import { readEnvironmentScope, useEnvironmentScope } from "~/state/session";
import { automaticSince, preferences, usePreferences } from "./preferences";
import {
  finishedReply,
  parseHighlightCommand,
  providerFor,
  recentReplies,
  requestBefore,
  themeFor,
} from "./rules";
import { useHighlighter } from "./useHighlighter";
import { HighlightPreview } from "./preview";

type Message = NonNullable<ReturnType<typeof finishedReply>>;
type Row = Extract<TimelineRow, { kind: "message" }>;
const none: readonly Quote[] = [];
const watchers = new Map<string, Set<(quotes: readonly Quote[]) => void>>();
const jobs = new Map<string, Promise<readonly Quote[]>>();
// The timeline's structural view omits assistant text. Backfill needs the full replies.
const readThreadTurnItems = (ref: ScopedThreadRef) =>
  appAtomRegistry.get(environmentThreadDetails.visibleTurnItemsAtom(ref));

function replyDriver(ref: ScopedThreadRef, message?: Message) {
  if (message?.nativeItemRef?.driver) return message.nativeItemRef.driver;
  const instance = readThreadShell(ref)?.providerInstanceId;
  return (
    readEnvironmentProviders(ref.environmentId)?.find((p) => p.instanceId === instance)?.driver ??
    instance
  );
}

function selection(ref: ScopedThreadRef, message: Message) {
  const { environmentId } = ref;
  if (
    environmentId !== readPrimaryEnvironmentId() ||
    !readEnvironmentScope(environmentId, AuthProvidersManageScope)
  )
    return null;
  const prefs = preferences();
  const provider = providerFor(prefs.mode, replyDriver(ref, message));
  if (!provider) return null;
  return { provider, model: prefs[provider].trim() };
}

const keyFor = (ref: ScopedThreadRef, message: Message) =>
  JSON.stringify([ref.environmentId, ref.threadId, message.id]);

async function pick(
  ref: ScopedThreadRef,
  message: Message,
  reply: string,
  cachedOnly: boolean,
  manual = false,
) {
  const target = selection(ref, message);
  if (!target || reply.length > 48_000 || reply.trim().length < 80) return none;
  const key = keyFor(ref, message);
  const jobKey = JSON.stringify([key, target, reply.length, cachedOnly, manual]);
  const running = jobs.get(jobKey);
  if (running) return running;
  const request = requestBefore(readThreadTurnItems(ref), message);
  const task = runAtomCommand(
    appAtomRegistry,
    serverEnvironment.selectHighlights,
    {
      environmentId: ref.environmentId,
      input: { ...target, request, reply, cachedOnly, manual },
    },
    { reportFailure: false },
  )
    .then((result) => {
      const current = selection(ref, message);
      if (!current || current.provider !== target.provider || current.model !== target.model)
        return none;
      const quotes = result._tag === "Success" ? result.value : none;
      if (quotes.length) watchers.get(key)?.forEach((listener) => listener(quotes));
      return quotes;
    })
    .catch(() => none)
    .finally(() => jobs.delete(jobKey));
  jobs.set(jobKey, task);
  return task;
}

export function useReplyHighlighter(ref: ScopedThreadRef | null, row: Row, id: string) {
  const prefs = usePreferences();
  const [paint, setPaint] = useState<{
    id: string;
    quotes: readonly Quote[];
    driver: string | undefined;
  } | null>(null);
  const message =
    (row.showAssistantMeta || row.assistantMetaBelow) &&
    !row.assistantCopyStreaming &&
    !row.message.streaming
      ? finishedReply(row.projectedItem)
      : null;
  const reply = message ? row.message.text : "";
  const updated = row.message.updatedAt;
  const identity = JSON.stringify([id, prefs.mode, prefs.codex, prefs.claude, updated]);
  const environmentId = ref?.environmentId;
  const threadId = ref?.threadId;
  // A cached timeline can mount before the local server has authenticated on reload.
  const primary = usePrimaryEnvironmentId();
  const connected = useConnectedEnvironmentIds();
  const authorized = useEnvironmentScope(
    message ? (environmentId ?? null) : null,
    AuthProvidersManageScope,
  );
  const ready = authorized && environmentId === primary && connected.includes(primary);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribe to late side-model results only while this completed reply is mounted
  useEffect(() => {
    if (!ready || !message || !environmentId || !threadId || prefs.mode === "off" || !reply) return;
    const scope = { environmentId, threadId };
    const key = keyFor(scope, message);
    const receive = (quotes: readonly Quote[]) =>
      setPaint({ id: identity, quotes, driver: replyDriver(scope, message) });
    const listeners = watchers.get(key) ?? new Set();
    listeners.add(receive);
    watchers.set(key, listeners);
    const cachedOnly = !(Date.parse(updated) >= automaticSince());
    void pick(scope, message, reply, cachedOnly);
    return () => {
      listeners.delete(receive);
      if (!listeners.size) watchers.delete(key);
    };
  }, [ready, message, environmentId, threadId, prefs.mode, identity, reply, updated]);
  return useHighlighter({
    quotes: paint?.id === identity ? paint.quotes : none,
    theme: themeFor(prefs, paint?.driver),
    colorCodes: prefs.mode !== "off" && prefs.swatches,
    streaming: row.message.streaming,
  });
}

export function runHighlightCommand(
  input: string,
  ref: ScopedThreadRef | null,
): boolean | "invalid" {
  const prefs = preferences();
  const command = parseHighlightCommand(input, prefs.recent);
  if (command === null) return false;
  const info = (title: string) => toastManager.add({ type: "info", title });
  if (command === "invalid") {
    info("Use /highlight with a count from 1 to 20.");
    return "invalid";
  }
  if (command === "preview") {
    toastManager.add({
      type: "info",
      title: <T>Reply highlights</T>,
      description: <HighlightPreview theme={themeFor(prefs, ref ? replyDriver(ref) : undefined)} />,
    });
  } else if (!ref) info("Open a conversation with a completed reply first.");
  else if (prefs.mode === "off") info("Enable reply highlights in Settings under Appearance.");
  else {
    const replies = recentReplies(readThreadTurnItems(ref), command).filter((msg) =>
      selection(ref, msg),
    );
    if (!replies.length) info("No eligible replies in the local conversation.");
    else {
      info("Checking " + replies.length + (replies.length === 1 ? " reply…" : " replies…"));
      void (async () => {
        let marked = 0;
        for (const msg of replies) {
          if (preferences() !== prefs) break;
          if ((await pick(ref, msg, msg.text, false, true)).length) marked++;
        }
        info(
          marked
            ? "Highlighted " + marked + (marked === 1 ? " reply." : " replies.")
            : "No highlights returned. Check the CLI login and model if this persists.",
        );
      })();
    }
  }
  return true;
}

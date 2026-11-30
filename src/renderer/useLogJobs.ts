import { useCallback, useEffect, useRef, useState } from "react";
import type { LogTab, QueryRequest, Workspace } from "../shared/contracts";
import { requestSource, sourceIdentity } from "../shared/source-identity";
import {
  mergeEvents,
  requestMatchesTab,
  resolveTimeRange,
} from "../shared/query-state";
import { newRequest, timeIdentity } from "./log-request";
import {
  emptyRuntime,
  missedFrom,
  updatedRuntime,
  withOlderPage,
  type TabRuntime,
} from "./log-runtime";

const BEAT_MS = 10_000;
/** Hidden windows run timers once a minute; a longer pause is a suspend. */
const SUSPEND_MS = 150_000;

export function useLogJobs(
  workspace: Workspace,
  ready: boolean,
  onCleanupError?: (message: string) => void,
  awsEnabled = false,
  liveAsleep = false,
) {
  const previousAccess = useRef({ ready, awsEnabled });
  const workspaceRef = useRef(workspace);
  workspaceRef.current = workspace;
  const cleanupErrorRef = useRef(onCleanupError);
  cleanupErrorRef.current = onCleanupError;
  const [runtimes, setRuntimes] = useState<Record<string, TabRuntime>>({});
  const runtimesRef = useRef(runtimes);
  runtimesRef.current = runtimes;
  const mounted = useRef(true);
  const sequence = useRef(0);
  const operations = useRef(new Map<string, number>());
  const operationSources = useRef(new Map<string, string>());
  const observedSources = useRef(new Map<string, string>());
  const requests = useRef(
    new Map<
      string,
      {
        tabId: string;
        live: boolean;
        generation: number;
        stopping?: boolean;
        /** Loads an earlier Recent page beside Live. */
        older?: QueryRequest;
      }
    >(),
  );
  /** The earlier-page request of each Live view. */
  const olderJobs = useRef(new Map<string, string>());
  const reloadRecent = useRef<(tab: LogTab) => Promise<void>>(async () => {});
  const current = useRef(new Map<string, string>());
  const latestRequest = useRef(
    new Map<string, { requestId: string; generation: number }>(),
  );
  const autoStarted = useRef(new Set<string>());
  const sleepingLive = useRef(new Set<string>());
  // Hidden tabs defer their automatic run until they are first shown.
  const staleHidden = useRef(new Set<string>());
  const isVisible = useCallback(
    (tabId: string) =>
      workspaceRef.current.panes.some((pane) => pane.tabId === tabId),
    [],
  );
  const liveAsleepRef = useRef(liveAsleep);
  liveAsleepRef.current = liveAsleep;
  const canStream = useCallback(
    (tabId: string) => isVisible(tabId) && !liveAsleepRef.current,
    [isVisible],
  );
  /** Last time the app was certainly running, unlike a suspended computer. */
  const lastBeat = useRef(Date.now());
  const observedTimeRanges = useRef(new Map<string, string>());
  const pendingTimeRefresh = useRef(
    new Map<string, ReturnType<typeof setTimeout>>(),
  );

  const ownsOperation = useCallback((tabId: string, generation: number) => {
    if (!mounted.current || operations.current.get(tabId) !== generation)
      return false;
    const state = workspaceRef.current;
    const tab = state.tabs.find((item) => item.id === tabId);
    return Boolean(
      tab &&
      operationSources.current.get(tabId) ===
        sourceIdentity(tab.connectionId, tab.sources, state.connections),
    );
  }, []);
  const ownsRequest = useCallback(
    (tabId: string, generation: number, requestId: string) =>
      ownsOperation(tabId, generation) &&
      latestRequest.current.get(tabId)?.generation === generation &&
      latestRequest.current.get(tabId)?.requestId === requestId,
    [ownsOperation],
  );
  const cancelQuietly = useCallback(async (requestId: string) => {
    try {
      await window.explorer.cancel(requestId);
    } catch (error) {
      // Retired operations cannot update a tab, but cleanup failures must remain visible.
      cleanupErrorRef.current?.(
        error instanceof Error
          ? error.message
          : "Could not stop the previous query. The server query may still be running.",
      );
    }
  }, []);
  /** Stops a Live view's earlier-page request. */
  const dropOlder = useCallback(
    (tabId: string) => {
      const id = olderJobs.current.get(tabId);
      if (!id) return;
      olderJobs.current.delete(tabId);
      requests.current.delete(id);
      void cancelQuietly(id);
    },
    [cancelQuietly],
  );

  useEffect(() => {
    mounted.current = true;
    const unsubscribe = window.explorer.onUpdate((update) => {
      const job = requests.current.get(update.requestId);
      const now = Date.now();
      const beat = lastBeat.current;
      if (job?.older) {
        const request = job.older;
        const owns = () =>
          ownsOperation(job.tabId, job.generation) &&
          olderJobs.current.get(job.tabId) === update.requestId;
        if (!owns()) return;
        setRuntimes((previous) => {
          const prior = previous[job.tabId];
          if (!owns() || !prior?.live) return previous;
          return {
            ...previous,
            [job.tabId]: withOlderPage(
              prior,
              update,
              request,
              workspaceRef.current.preferences.maxEvents,
            ),
          };
        });
        if (["complete", "error", "cancelled"].includes(update.state)) {
          requests.current.delete(update.requestId);
          olderJobs.current.delete(job.tabId);
        }
        return;
      }
      if (
        !job ||
        (job.live && !canStream(job.tabId)) ||
        !ownsRequest(job.tabId, job.generation, update.requestId)
      )
        return;
      setRuntimes((previous) => {
        // React may evaluate this updater after another run has taken ownership.
        if (
          (job.live && !canStream(job.tabId)) ||
          !ownsRequest(job.tabId, job.generation, update.requestId)
        )
          return previous;
        return {
          ...previous,
          [job.tabId]: updatedRuntime(
            previous[job.tabId] ?? emptyRuntime(),
            update,
            {
              live: job.live,
              stopping: Boolean(job.stopping),
              now,
              beat,
              maxEvents: workspaceRef.current.preferences.maxEvents,
            },
          ),
        };
      });
      if (
        ["complete", "error", "cancelled"].includes(update.state) &&
        requests.current.get(update.requestId) === job
      )
        requests.current.delete(update.requestId);
    });
    return () => {
      mounted.current = false;
      unsubscribe();
      const ids = new Set([
        ...requests.current.keys(),
        ...current.current.values(),
        ...olderJobs.current.values(),
      ]);
      olderJobs.current.clear();
      operations.current.clear();
      operationSources.current.clear();
      observedSources.current.clear();
      requests.current.clear();
      current.current.clear();
      latestRequest.current.clear();
      autoStarted.current.clear();
      sleepingLive.current.clear();
      observedTimeRanges.current.clear();
      for (const timer of pendingTimeRefresh.current.values())
        clearTimeout(timer);
      pendingTimeRefresh.current.clear();
      for (const id of ids) void cancelQuietly(id);
    };
  }, [cancelQuietly, ownsRequest, canStream]);

  const cancel = useCallback(
    async (tabId: string, pause = false) => {
      if (pause) sleepingLive.current.add(tabId);
      else sleepingLive.current.delete(tabId);
      dropOlder(tabId);
      const generation = ++sequence.current;
      const state = workspaceRef.current;
      const tab = state.tabs.find((item) => item.id === tabId);
      operations.current.set(tabId, generation);
      if (!tab || !mounted.current) return;
      operationSources.current.set(
        tabId,
        sourceIdentity(tab.connectionId, tab.sources, state.connections),
      );
      const id = current.current.get(tabId);
      if (id) latestRequest.current.set(tabId, { requestId: id, generation });
      const job = id ? requests.current.get(id) : undefined;
      // Cancellation updates belong to this operation, and may carry partial-result details.
      if (id && job)
        requests.current.set(id, { ...job, generation, stopping: !pause });
      const beat = lastBeat.current;
      if (pause)
        setRuntimes((previous) =>
          ownsOperation(tabId, generation) && previous[tabId]
            ? {
                ...previous,
                [tabId]: {
                  ...previous[tabId],
                  state: "idle",
                  live: true,
                  livePaused: true,
                  missedSince: missedFrom(previous[tabId], beat),
                  catchUp: undefined,
                },
              }
            : previous,
        );
      let cancellationError: string | undefined;
      if (id) {
        try {
          await window.explorer.cancel(id);
        } catch (error) {
          cancellationError =
            error instanceof Error ? error.message : "Cancellation failed";
        }
      }
      if (pause && cancellationError)
        cleanupErrorRef.current?.(cancellationError);
      if (
        !ownsOperation(tabId, generation) ||
        (id && current.current.get(tabId) !== id)
      )
        return;
      if (id && !cancellationError) {
        requests.current.delete(id);
        current.current.delete(tabId);
      }
      const needsRecentReload =
        !pause &&
        !cancellationError &&
        Boolean(
          runtimesRef.current[tabId]?.recentHistory &&
          runtimesRef.current[tabId]!.evicted !==
            runtimesRef.current[tabId]!.recentHistory!.evicted,
        );
      setRuntimes((previous) => {
        if (!ownsOperation(tabId, generation) || !previous[tabId])
          return previous;
        const prior = previous[tabId];
        const history =
          !pause &&
          !cancellationError &&
          prior.recentHistory &&
          prior.evicted === prior.recentHistory.evicted
            ? prior.recentHistory
            : undefined;
        return {
          ...previous,
          [tabId]: {
            ...prior,
            state:
              cancellationError || prior.state === "error"
                ? "error"
                : pause
                  ? "idle"
                  : history
                    ? "complete"
                    : "cancelled",
            live: pause && !cancellationError,
            livePaused: pause || undefined,
            ...(pause ? {} : { missedSince: undefined, catchUp: undefined }),
            liveState: pause
              ? prior.liveState
              : prior.liveState
                ? "stopped"
                : undefined,
            error: cancellationError ?? prior.error,
            ...(history && id
              ? {
                  request: { ...history.request, requestId: id },
                  cursor: history.cursor,
                  recentHistory: undefined,
                }
              : {}),
          },
        };
      });
      if (needsRecentReload && ownsOperation(tabId, generation))
        await reloadRecent.current(tab);
    },
    [ownsOperation, dropOlder],
  );

  const run = useCallback(
    async (
      tab: LogTab,
      live = false,
      more = false,
      resume = false,
      missed?: number,
    ) => {
      const prior = runtimesRef.current[tab.id];
      // Pagination callbacks can outlive the historical result that scheduled them.
      // Never let one take ownership from a newer Run, Live start, or cancellation.
      if (
        more &&
        (live ||
          !prior?.request ||
          !prior.cursor ||
          prior.state !== "complete" ||
          prior.live ||
          (prior.liveState !== undefined && prior.liveState !== "stopped") ||
          !ownsRequest(
            tab.id,
            operations.current.get(tab.id)!,
            prior.request.requestId,
          ) ||
          !requestMatchesTab(
            prior.request,
            tab,
            workspaceRef.current.connections.find(
              (item) => item.id === tab.connectionId,
            ),
            workspaceRef.current.connections,
          ))
      )
        return;
      sleepingLive.current.delete(tab.id);
      dropOlder(tab.id);
      const pending = pendingTimeRefresh.current.get(tab.id);
      if (pending) clearTimeout(pending);
      pendingTimeRefresh.current.delete(tab.id);
      // Allocate before every await: an older cancellation cannot resume over a newer action.
      const generation = ++sequence.current;
      const state = workspaceRef.current;
      const connection = state.connections.find(
        (item) => item.id === tab.connectionId,
      );
      const source = sourceIdentity(
        tab.connectionId,
        tab.sources,
        state.connections,
      );
      operations.current.set(tab.id, generation);
      operationSources.current.set(tab.id, source);
      if (!ownsOperation(tab.id, generation)) return;
      const old = current.current.get(tab.id);
      current.current.delete(tab.id);
      if (old) {
        requests.current.delete(old);
        await cancelQuietly(old);
      }
      if (!ownsOperation(tab.id, generation)) return;
      if (!connection || !tab.sources.length) {
        setRuntimes((previous) =>
          ownsOperation(tab.id, generation)
            ? { ...previous, [tab.id]: emptyRuntime() }
            : previous,
        );
        return;
      }
      if (live && !canStream(tab.id)) {
        sleepingLive.current.add(tab.id);
        setRuntimes((previous) =>
          ownsOperation(tab.id, generation)
            ? {
                ...previous,
                [tab.id]: {
                  ...(previous[tab.id] ?? emptyRuntime()),
                  state: "idle",
                  live: true,
                  livePaused: true,
                  liveState: "connecting",
                  cursor: undefined,
                  error: undefined,
                },
              }
            : previous,
        );
        return;
      }
      let request: QueryRequest | undefined;
      try {
        // Waking continues what was streaming, not an edited filter.
        const resumed =
          resume && prior?.request && requestSource(prior.request) === source
            ? prior.request
            : undefined;
        const canContinue = Boolean(
          more &&
          !live &&
          prior?.request &&
          prior.cursor &&
          prior.request.kind === "events" &&
          requestSource(prior.request) === source,
        );
        request = canContinue
          ? {
              ...prior!.request!,
              requestId: crypto.randomUUID(),
              cursor: prior!.cursor,
            }
          : resumed
            ? {
                ...resumed,
                requestId: crypto.randomUUID(),
                direction: undefined,
                cursor: undefined,
                catchUp: undefined,
              }
            : newRequest(tab, connection, state.connections, {
                live,
                maxEvents: workspaceRef.current.preferences.maxEvents,
              });
        const retainHistory =
          live &&
          prior?.request &&
          (resumed ||
            requestMatchesTab(
              prior.request,
              tab,
              connection,
              state.connections,
            ));
        // Kept events continue without a gap.
        const missedSince = retainHistory
          ? (missed ?? prior.missedSince)
          : undefined;
        if (missedSince !== undefined)
          request.catchUp = {
            from: Math.max(0, Math.floor(missedSince)),
            limit: workspaceRef.current.preferences.maxEvents,
          };
        const dispatched = request;
        current.current.set(tab.id, dispatched.requestId);
        latestRequest.current.set(tab.id, {
          requestId: dispatched.requestId,
          generation,
        });
        requests.current.set(dispatched.requestId, {
          tabId: tab.id,
          live,
          generation,
        });
        setRuntimes((previous) =>
          ownsRequest(tab.id, generation, dispatched.requestId)
            ? {
                ...previous,
                [tab.id]: {
                  ...(canContinue
                    ? (previous[tab.id] ?? emptyRuntime())
                    : emptyRuntime()),
                  ...(retainHistory
                    ? { events: prior.events, evicted: prior.evicted }
                    : {}),
                  ...(live &&
                  retainHistory &&
                  prior.request?.direction === "older" &&
                  prior.cursor
                    ? {
                        recentHistory: {
                          request: prior.request,
                          cursor: prior.cursor,
                          evicted: prior.evicted,
                        },
                      }
                    : live && prior?.recentHistory
                      ? {
                          recentHistory: {
                            ...prior.recentHistory,
                            loading: undefined,
                          },
                        }
                      : {}),
                  ...(live && retainHistory && prior.olderDone
                    ? { olderDone: true }
                    : {}),
                  state: "queued",
                  live,
                  liveState: live ? "connecting" : undefined,
                  livePaused: false,
                  liveReceived: live
                    ? resume && retainHistory
                      ? (prior?.liveReceived ?? 0)
                      : 0
                    : undefined,
                  ...(missedSince !== undefined
                    ? {
                        liveSince: prior!.liveSince,
                        missedSince,
                        catchUp: { state: "loading" as const },
                      }
                    : {}),
                  error: undefined,
                  cursor: undefined,
                  request: dispatched,
                },
              }
            : previous,
        );
        await (live
          ? window.explorer.live(dispatched)
          : window.explorer.query(dispatched));
        // A close/cancel may have reached the main process before a delayed dispatch started.
        if (!ownsRequest(tab.id, generation, dispatched.requestId)) {
          requests.current.delete(dispatched.requestId);
          await cancelQuietly(dispatched.requestId);
        }
      } catch (error) {
        const requestId = request?.requestId;
        if (
          !ownsOperation(tab.id, generation) ||
          (requestId && current.current.get(tab.id) !== requestId)
        ) {
          if (requestId) {
            requests.current.delete(requestId);
            await cancelQuietly(requestId);
          }
          return;
        }
        if (requestId) {
          requests.current.delete(requestId);
          if (current.current.get(tab.id) === requestId)
            current.current.delete(tab.id);
        }
        setRuntimes((previous) => {
          if (!ownsOperation(tab.id, generation)) return previous;
          const priorRuntime = previous[tab.id] ?? emptyRuntime();
          if (requestId && priorRuntime.request?.requestId !== requestId)
            return previous;
          return {
            ...previous,
            [tab.id]: {
              ...priorRuntime,
              state: "error",
              live: false,
              liveState: live ? "stopped" : undefined,
              cursor: undefined,
              error: error instanceof Error ? error.message : "Request failed",
            },
          };
        });
      }
    },
    [cancelQuietly, ownsOperation, ownsRequest, canStream, dropOlder],
  );

  reloadRecent.current = (tab) => run(tab);

  /** Loads the next earlier Recent page into a Live view. */
  const loadOlder = useCallback(
    async (tab: LogTab) => {
      const prior = runtimesRef.current[tab.id];
      const generation = operations.current.get(tab.id);
      const history = prior?.recentHistory;
      const state = workspaceRef.current;
      const maxEvents = state.preferences.maxEvents;
      const connection = state.connections.find(
        (item) => item.id === tab.connectionId,
      );
      if (
        !prior?.live ||
        prior.livePaused ||
        prior.olderDone ||
        !connection ||
        generation === undefined ||
        olderJobs.current.has(tab.id) ||
        !ownsOperation(tab.id, generation) ||
        (history && history.evicted !== prior.evicted) ||
        prior.events.length >= maxEvents
      )
        return;
      let base: QueryRequest;
      try {
        base = history
          ? { ...history.request, cursor: history.cursor || undefined }
          : newRequest(tab, connection, state.connections, {
              live: false,
              maxEvents,
            });
      } catch {
        return;
      }
      if (base.direction !== "older") return;
      // The page fills the free room, so Live keeps its newest events.
      const request: QueryRequest = {
        ...base,
        requestId: crypto.randomUUID(),
        limit: Math.max(
          1,
          Math.min(base.limit, maxEvents - prior.events.length),
        ),
      };
      olderJobs.current.set(tab.id, request.requestId);
      requests.current.set(request.requestId, {
        tabId: tab.id,
        live: false,
        generation,
        older: base,
      });
      setRuntimes((previous) =>
        previous[tab.id]?.live &&
        olderJobs.current.get(tab.id) === request.requestId
          ? {
              ...previous,
              [tab.id]: {
                ...previous[tab.id],
                recentHistory: {
                  ...(previous[tab.id].recentHistory ?? {
                    request: base,
                    cursor: "",
                    evicted: previous[tab.id].evicted,
                  }),
                  loading: true,
                },
              },
            }
          : previous,
      );
      try {
        await window.explorer.query(request);
      } catch {
        if (olderJobs.current.get(tab.id) !== request.requestId) return;
        olderJobs.current.delete(tab.id);
        requests.current.delete(request.requestId);
        setRuntimes((previous) => {
          const runtime = previous[tab.id];
          return runtime?.recentHistory
            ? {
                ...previous,
                [tab.id]: {
                  ...runtime,
                  recentHistory: { ...runtime.recentHistory, loading: false },
                },
              }
            : previous;
        });
      }
    },
    [ownsOperation],
  );

  useEffect(() => {
    if (!ready) return;
    const ids = new Set(workspace.tabs.map((tab) => tab.id));
    const reset = new Map<string, number>();
    const refresh = new Set<string>();
    for (const tabId of new Set([
      ...observedSources.current.keys(),
      ...operations.current.keys(),
      ...current.current.keys(),
    ])) {
      if (!ids.has(tabId)) {
        operations.current.delete(tabId);
        operationSources.current.delete(tabId);
        observedSources.current.delete(tabId);
        latestRequest.current.delete(tabId);
        autoStarted.current.delete(tabId);
        sleepingLive.current.delete(tabId);
        staleHidden.current.delete(tabId);
        observedTimeRanges.current.delete(tabId);
        const pending = pendingTimeRefresh.current.get(tabId);
        if (pending) clearTimeout(pending);
        pendingTimeRefresh.current.delete(tabId);
        const id = current.current.get(tabId);
        if (id) {
          requests.current.delete(id);
          current.current.delete(tabId);
          void cancelQuietly(id);
        }
        dropOlder(tabId);
      }
    }
    for (const tab of workspace.tabs) {
      const source = sourceIdentity(
        tab.connectionId,
        tab.sources,
        workspace.connections,
      );
      const previousSource = observedSources.current.get(tab.id);
      const sourceChanged =
        previousSource !== undefined && previousSource !== source;
      observedSources.current.set(tab.id, source);
      if (sourceChanged) {
        const pending = pendingTimeRefresh.current.get(tab.id);
        if (pending) clearTimeout(pending);
        pendingTimeRefresh.current.delete(tab.id);
        // A manual run for the new source can already own the tab.
        if (operationSources.current.get(tab.id) !== source) {
          sleepingLive.current.delete(tab.id);
          refresh.add(tab.id);
          operations.current.set(tab.id, ++sequence.current);
          operationSources.current.set(tab.id, source);
          latestRequest.current.delete(tab.id);
          const id = current.current.get(tab.id);
          if (id) {
            requests.current.delete(id);
            current.current.delete(tab.id);
            void cancelQuietly(id);
          }
        }
        reset.set(tab.id, operations.current.get(tab.id)!);
      }
    }
    setRuntimes((previous) => {
      if (!mounted.current) return previous;
      let next = previous;
      const existing = new Set(workspaceRef.current.tabs.map((tab) => tab.id));
      if (Object.keys(previous).some((id) => !existing.has(id)))
        next = Object.fromEntries(
          Object.entries(previous).filter(([id]) => existing.has(id)),
        );
      for (const [tabId, generation] of reset) {
        if (!ownsOperation(tabId, generation)) continue;
        const prior = next[tabId];
        if (
          prior?.request &&
          prior.request.kind === "events" &&
          requestSource(prior.request) === operationSources.current.get(tabId)
        )
          continue;
        next = { ...next, [tabId]: emptyRuntime() };
      }
      return next;
    });
    for (const tab of workspace.tabs) {
      if (!autoStarted.current.has(tab.id) || refresh.has(tab.id)) {
        autoStarted.current.add(tab.id);
        // This run already applies the current time fields; the date effect
        // must not issue a second query for the same workspace update.
        observedTimeRanges.current.set(tab.id, timeIdentity(tab));
        if (isVisible(tab.id)) {
          staleHidden.current.delete(tab.id);
          void run(tab);
        } else staleHidden.current.add(tab.id);
      }
    }
  }, [
    workspace.tabs,
    workspace.connections,
    ready,
    run,
    cancelQuietly,
    ownsOperation,
  ]);

  useEffect(() => {
    if (!ready) return;
    for (const tab of workspace.tabs) {
      const identity = timeIdentity(tab);
      const previous = observedTimeRanges.current.get(tab.id);
      observedTimeRanges.current.set(tab.id, identity);
      // Startup/restoration and layout changes must not launch another request.
      if (previous === undefined || previous === identity) continue;
      const pending = pendingTimeRefresh.current.get(tab.id);
      if (pending) clearTimeout(pending);
      pendingTimeRefresh.current.delete(tab.id);
      if (tab.timePreset === "custom") {
        const runtime = runtimesRef.current[tab.id];
        if (
          runtime?.live ||
          runtime?.state === "running" ||
          runtime?.state === "queued"
        )
          void cancel(tab.id);
      }
      try {
        resolveTimeRange(tab.timePreset, tab.customStart, tab.customEnd);
      } catch {
        // A partially edited, impossible, or reversed custom range is a draft.
        continue;
      }
      if (tab.timePreset !== "custom") {
        void run(tab);
        continue;
      }
      const source = sourceIdentity(
        tab.connectionId,
        tab.sources,
        workspace.connections,
      );
      pendingTimeRefresh.current.set(
        tab.id,
        setTimeout(() => {
          pendingTimeRefresh.current.delete(tab.id);
          const state = workspaceRef.current;
          const latest = state.tabs.find((item) => item.id === tab.id);
          if (
            !mounted.current ||
            !latest ||
            timeIdentity(latest) !== identity ||
            sourceIdentity(
              latest.connectionId,
              latest.sources,
              state.connections,
            ) !== source
          )
            return;
          void run(latest);
        }, 400),
      );
    }
  }, [workspace.tabs, workspace.connections, ready, run, cancel]);

  useEffect(() => {
    const limit = workspace.preferences.maxEvents;
    setRuntimes((previous) => {
      if (!mounted.current) return previous;
      let next = previous;
      for (const [tabId, runtime] of Object.entries(previous)) {
        if (runtime.events.length <= limit) continue;
        const merged = mergeEvents(runtime.events, [], limit, undefined);
        next = {
          ...next,
          [tabId]: {
            ...runtime,
            events: merged.events,
            evicted: runtime.evicted + merged.evicted,
          },
        };
      }
      return next;
    });
  }, [workspace.preferences.maxEvents]);

  useEffect(() => {
    if (!ready) return;
    for (const tab of workspace.tabs) {
      if (isVisible(tab.id)) {
        if (sleepingLive.current.has(tab.id)) {
          if (!liveAsleep) void run(tab, true, false, true);
        } else if (staleHidden.current.delete(tab.id)) {
          observedTimeRanges.current.set(tab.id, timeIdentity(tab));
          void run(tab);
        }
      }
      if (!canStream(tab.id)) {
        const id = current.current.get(tab.id);
        if (
          id &&
          requests.current.get(id)?.live &&
          !requests.current.get(id)?.stopping &&
          !sleepingLive.current.has(tab.id)
        )
          void cancel(tab.id, true);
      }
    }
  }, [
    workspace.panes,
    workspace.tabs,
    ready,
    runtimes,
    run,
    cancel,
    isVisible,
    canStream,
    liveAsleep,
  ]);
  useEffect(() => {
    if (!ready) return;
    lastBeat.current = Date.now();
    const timer = setInterval(() => {
      const beat = lastBeat.current;
      lastBeat.current = Date.now();
      if (lastBeat.current - beat < SUSPEND_MS) return;
      // The computer slept: a stream may be dead, or resume without events.
      for (const { tabId, live, stopping } of [...requests.current.values()]) {
        const tab = workspaceRef.current.tabs.find((item) => item.id === tabId);
        const runtime = runtimesRef.current[tabId];
        if (
          tab &&
          runtime &&
          live &&
          !stopping &&
          canStream(tabId) &&
          !sleepingLive.current.has(tabId)
        )
          void run(tab, true, false, true, missedFrom(runtime, beat));
      }
    }, BEAT_MS);
    return () => clearInterval(timer);
  }, [ready, run, canStream]);
  useEffect(() => {
    const previous = previousAccess.current;
    previousAccess.current = { ready, awsEnabled };
    if (!ready || !previous.ready || !awsEnabled || previous.awsEnabled) return;
    for (const tab of workspaceRef.current.tabs) {
      const ids = new Set(
        tab.sources.map((source) => source.connectionId ?? tab.connectionId),
      );
      if (
        workspaceRef.current.connections.some(
          (connection) => ids.has(connection.id) && connection.mode === "aws",
        )
      ) {
        if (isVisible(tab.id)) void run(tab);
        else staleHidden.current.add(tab.id);
      }
    }
  }, [ready, awsEnabled, run]);
  return { runtimes, run, cancel, loadOlder };
}

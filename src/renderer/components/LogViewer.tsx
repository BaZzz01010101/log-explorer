import {
  useCallback,
  useContext,
  useDeferredValue,
  useId,
  useLayoutEffect,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { createPortal } from "react-dom";
import {
  ActionIcon,
  Badge,
  Button,
  Group,
  SegmentedControl,
  Text,
  TextInput,
} from "@mantine/core";
import { Tooltip } from "./AppTooltip";
import { Menu } from "./AppMenu";
import { MenuShortcut } from "./MenuShortcut";
import {
  IconArrowLeft,
  IconArrowRight,
  IconArrowsVertical,
  IconBraces,
  IconCheck,
  IconChevronDown,
  IconChevronRight,
  IconColumns3,
  IconCopy,
  IconDownload,
  IconFold,
  IconLayoutSidebarRight,
  IconSearch,
  IconTable,
  IconTextWrap,
  IconX,
} from "@tabler/icons-react";
import {
  flexRender,
  getCoreRowModel,
  getSortedRowModel,
  useReactTable,
  type ColumnDef,
  type SortingState,
  type Updater,
} from "@tanstack/react-table";
import { useVirtualizer } from "@tanstack/react-virtual";
import type {
  ColumnConfig,
  Connection,
  LogEvent,
  LiveState,
  LogSource,
  Preferences,
  ViewConfig,
} from "../../shared/contracts";
import {
  eventColumnValue,
  compareLogValues,
  formatColumnValue,
  flattenJson,
  inferLevel,
  messagePreview,
  META_COLUMNS,
  parseLogMessage,
  propertyFilterTerm,
  serializeEvents,
  summarizeValue,
  type JsonValue,
  type LogLevel,
  type ParsedMessage,
} from "../../shared/log-data";
import "./viewer.css";
import {
  serializeSelectedEvents,
  COPY_TEXT_LIMIT,
  type SelectedEventCopyFormat,
} from "../../shared/event-copy";
import { sourceColumnConfig } from "../source-column";
import {
  insertColumn,
} from "../column-actions";
import {
  ColumnHeaderMenu,
  type ColumnHeaderMenuTarget,
} from "./ColumnHeaderMenu";
import {
  eventSourceDisplay,
  hiddenSourcePredicate,
  sourceCount,
} from "../../shared/source-labels";
import {
  clampColumnWidth,
  columnId,
  columnPath,
  DEFAULT_COLUMN_WIDTH,
  initialColumns,
  pinClass,
  pinStyle,
  titleFor,
} from "../log-columns";
import { useColumnResize } from "../useColumnResize";
import { useColumnHeaderDrag } from "../useColumnHeaderDrag";
import { useScrollPagination } from "../useScrollPagination";
import { lockCorrection, newestIndex, RECENT_HOLD_MS, RECENT_START_MS, releasedByInput, type RecentScrollLock } from "../recent-scroll";
import { useLayoutAnchor } from "../useLayoutAnchor";
import { useMeasuredVirtualRows } from "../useMeasuredVirtualRows";
import {
  useMessageExpansion,
  type MessageExpansionState,
} from "../useMessageExpansion";
import {
  HighlightText,
  MessageContent,
  objectExpansionPaths,
  JsonCursorContext,
  JsonTreeExpansionContext,
  type JsonExpansionState,
} from "./EventMessage";
import { ColumnsDialog } from "./ColumnsDialog";
import { EventInspector } from "./EventInspector";
import { LogTableHeader } from "./LogTableHeader";
import { InspectorMessage } from "./InspectorMessage";
import { ExpandedEventDetails } from "./ExpandedEventDetails";
import { ResizableFilterField } from "./ResizableFilterField";
import { FilterMatchButtons } from "./FilterMatchButtons";
import { HighlightColorPicker } from "./HighlightColorPicker";
import { highlightTextStyle } from "../highlight-text-colors";
import { useLocalFilter } from "../useLocalFilter";
import { shortcutMatches } from "../../shared/shortcuts";
import { clearEditControl } from "../scoped-edit-history";
import { regexError } from "../../shared/highlights";
import { EventOverview } from "./EventOverview";
import { QUICK_HIGHLIGHT_COLOR } from "../event-overview";
import { EventLoadingIndicator } from "./EventLoadingIndicator";
import { SurroundingContextMenu } from "./SurroundingContextMenu";
import type { ContextRange } from "../../shared/context-range";
import { contextEventIndex } from "../context-event";
import { LevelFilter } from "./LevelFilter";
import { formatTimestamp } from "../timestamp-format";
import {
  useEventSelection,
  type EventSelectionState,
} from "../useEventSelection";
import { useAppCommands } from "../app-commands";
import { highlightHelp, localFilterHelp } from "../filter-help";
import { eventSourceName, pointerMessagePath } from "../../shared/display-rules";
import { useDeserializedEvents } from "../useDeserializedEvents";
import {
  eventPageDestination,
  filterRestoreTop,
} from "../event-page-navigation";
import {
  EventHighlightContext,
  QuickHighlightContext,
  useEventHighlights,
} from "../useEventHighlights";

interface EventRow {
  event: LogEvent;
  parsed: ParsedMessage;
  level: LogLevel;
}
interface StructuredRowState {
  expanded: Set<string>;
  applied?: number;
  full?: boolean;
  revision?: number;
  choice?: boolean;
  value?: JsonValue;
}
export interface LogViewerInteractionState {
  selection: EventSelectionState;
  expansion: MessageExpansionState;
  details: {
    heights: ReadonlyMap<string, number>;
    recursive?: ReadonlySet<string>;
    onRecursiveExpand?(eventId: string): void;
    onHeightChange(eventId: string, height: number | undefined): void;
  };
}

export interface LogViewerProps {
  events: LogEvent[];
  revealEvent?: LogEvent;
  onEventRevealed?(): void;
  serverFilter?: string;
  sourceContext?: {
    sources: LogSource[];
    connections: Connection[];
    connectionId: string;
  };
  view: ViewConfig;
  onViewChange: (view: ViewConfig) => void;
  preferences: Preferences;
  onContext?: (event: LogEvent, range: ContextRange) => void;
  pagination?: { scope: string; pageKey?: string; direction?: "older"; loadingOlder?: boolean; onLoad(): void };
  loading?: boolean;
  incomplete?: boolean;
  liveState?: LiveState;
  followLive?: boolean;
  onPauseLiveFollow?(): void;
  onResumeLiveFollow?(): void;
  renderStatus?: (eventsShown: number) => React.ReactNode;
  interactionState?: LogViewerInteractionState;
  onScrollElement?: (element: HTMLDivElement | null) => void;
  onScrollPositionChange?: (element: HTMLDivElement) => void;
}
const levelColor: Record<LogLevel, string> = {
  trace: "gray",
  debug: "violet",
  info: "cyan",
  warn: "yellow",
  error: "red",
  fatal: "pink",
  unknown: "gray",
};
const parsedCache = new WeakMap<LogEvent, EventRow>();
function prepare(event: LogEvent): EventRow {
  let row = parsedCache.get(event);
  if (!row) {
    const parsed = parseLogMessage(event.message);
    row = { event, parsed, level: inferLevel(parsed, event.message, event.severity) };
    parsedCache.set(event, row);
  }
  return row;
}
function resolve<T>(updater: Updater<T>, previous: T): T {
  return typeof updater === "function"
    ? (updater as (value: T) => T)(previous)
    : updater;
}
function timeLabel(
  timestamp: number,
  timezone: Preferences["timezone"],
): string {
  return formatTimestamp(timestamp, timezone);
}

export function LogViewer({
  events,
  revealEvent,
  onEventRevealed,
  serverFilter = "",
  sourceContext,
  view,
  onViewChange,
  preferences,
  onContext,
  pagination,
  loading = false,
  incomplete,
  liveState,
  followLive = false,
  onPauseLiveFollow,
  onResumeLiveFollow,
  renderStatus,
  interactionState,
  onScrollElement,
  onScrollPositionChange,
}: LogViewerProps) {
  const commands = useAppCommands();
  const liveActive = liveState !== undefined && liveState !== "stopped";
  // Live always uses the default time order; starting it drops a column sort.
  const activeSort = liveActive ? undefined : view.sort;
  /** New events arrive at the top and older pages load at the bottom. */
  const newestFirst = !activeSort && preferences.timeOrder === "newest";
  const highlightText = view.highlightText ?? preferences.highlightText;
  const highlightColor =
    preferences.highlightTextColors?.[preferences.theme] ?? "yellow";
  const quick = useMemo(
    () => ({
      regex: view.highlightRegex ?? false,
      caseSensitive: view.highlightCaseSensitive ?? false,
    }),
    [view.highlightRegex, view.highlightCaseSensitive],
  );
  const localOptions = useMemo(
    () => ({
      regex: view.localSearchRegex ?? false,
      caseSensitive: view.localSearchCaseSensitive ?? false,
    }),
    [view.localSearchRegex, view.localSearchCaseSensitive],
  );
  const matchShortcut = (
    scope: "highlight" | "localFilter",
    option: "Regex" | "CaseSensitive",
  ) =>
    preferences.shortcuts[`${scope}${option}`] ??
    (option === "Regex" ? "Alt+E" : "Alt+C");
  const toggleMatch = (
    scope: "highlight" | "localFilter",
    option: "Regex" | "CaseSensitive",
  ) => {
    const field =
      scope === "highlight"
        ? option === "Regex"
          ? "highlightRegex"
          : "highlightCaseSensitive"
        : option === "Regex"
          ? "localSearchRegex"
          : "localSearchCaseSensitive";
    const current = currentView.current.view;
    onViewChange({ ...current, [field]: !current[field] });
  };
  const matchKeys = (
    event: ReactKeyboardEvent<HTMLInputElement>,
    scope: "highlight" | "localFilter",
  ) => {
    if (event.nativeEvent.isComposing) return;
    const option = shortcutMatches(event, matchShortcut(scope, "Regex"))
      ? "Regex"
      : shortcutMatches(event, matchShortcut(scope, "CaseSensitive"))
        ? "CaseSensitive"
        : undefined;
    if (!option) return;
    event.preventDefault();
    event.stopPropagation();
    toggleMatch(scope, option);
  };
  const localInput = useRef<HTMLInputElement>(null);
  const highlightInput = useRef<HTMLInputElement>(null);
  const recursiveRequests = useRef(new WeakMap<LogEvent, number>());
  const fittedRequests = useRef(new WeakMap<LogEvent, number>());
  const rowJsonState = useRef(
    new WeakMap<LogEvent, Map<ViewConfig["mode"], StructuredRowState>>(),
  );
  const recursiveSequence = useRef(0);
  const expansion = useMessageExpansion(view.mode, interactionState?.expansion);
  const sharedJsonExpansion = useContext(JsonTreeExpansionContext);
  const [, redrawExpansion] = useState(0);
  const structuredState = (event: LogEvent, parsed?: ParsedMessage) => {
    let modes = rowJsonState.current.get(event);
    if (!modes) {
      modes = new Map();
      rowJsonState.current.set(event, modes);
    }
    let state = modes.get(view.mode);
    if (!state) {
      state = { expanded: new Set([""]) };
      modes.set(view.mode, state);
    }
    // Global commands apply lazily, including to rows arriving later or outside
    // the virtual window. Keep manual branches until another explicit command.
    const choice =
      expansion.isExpanded(event.id) &&
      (view.mode !== "hybrid" || expansion.all);
    const value = (parsed ?? deserialized.parsedFor(event)).value;
    if (
      state.revision !== expansion.revision ||
      (view.mode !== "hybrid" && state.choice !== choice) ||
      (choice && state.value !== value)
    ) {
      state.expanded =
        choice && value !== undefined
          ? objectExpansionPaths(value)
          : new Set([""]);
      state.revision = expansion.revision;
      state.choice = choice;
      state.value = value;
      state.full = choice;
      state.applied = recursiveRequests.current.get(event);
    }
    return state;
  };
  const messageExpansionState = (
    event: LogEvent,
    parsed?: ParsedMessage,
  ): JsonExpansionState => ({
    expanded: structuredState(event, parsed).expanded,
    onChange(update) {
      const state = structuredState(event);
      state.expanded =
        typeof update === "function" ? update(state.expanded) : update;
      redrawExpansion((previous) => previous + 1);
    },
  });
  const jsonExpandRequest = (event: LogEvent) =>
    structuredState(event).applied === recursiveRequests.current.get(event)
      ? undefined
      : recursiveRequests.current.get(event);
  const appliedJsonExpansion = (event: LogEvent) => {
    structuredState(event).applied = recursiveRequests.current.get(event);
    redrawExpansion((previous) => previous + 1);
  };
  const [contextEventId, setContextEventId] = useState<string | undefined>();
  const [contextSelectedText, setContextSelectedText] = useState("");
  const scrollRef = useRef<HTMLDivElement>(null);
  const setScrollElement = useCallback(
    (element: HTMLDivElement | null) => {
      scrollRef.current = element;
      onScrollElement?.(element);
    },
    [onScrollElement],
  );
  const [positionedScope, setPositionedScope] = useState("");
  const scrollLock = useRef<RecentScrollLock | null>(null);
  /** Newest first: keeps the bar of a loading older page in view at the bottom. */
  const revealOlderBar = useRef(false);
  const recentScope = useRef("");
  if (pagination?.scope && recentScope.current !== pagination.scope) {
    recentScope.current = pagination.scope;
    // A new Recent query starts pinned to the newest event at the bottom.
    scrollLock.current =
      pagination.direction === "older" && !pagination.loadingOlder && (events.length === 0 || loading)
        ? { kind: newestFirst ? "top" : "bottom" }
        : null;
  }
  const rowsRef = useRef<string[]>([]);
  /** Re-applies the active Recent lock against the current layout. */
  const applyScrollLock = () => {
    const scroll = scrollRef.current;
    const lock = scrollLock.current;
    if (scroll && revealOlderBar.current && loadingOlder) {
      const bottom = Math.max(0, scroll.scrollHeight - scroll.clientHeight);
      if (scroll.scrollTop < bottom - 0.5) scroll.scrollTop = bottom;
    }
    if (!scroll || !lock) return;
    if (lock.kind === "bottom") {
      const bottom = Math.max(0, scroll.scrollHeight - scroll.clientHeight);
      if (Math.abs(scroll.scrollTop - bottom) > 0.5) scroll.scrollTop = bottom;
      return;
    }
    if (lock.kind === "top") {
      if (scroll.scrollTop > 0.5) scroll.scrollTop = 0;
      return;
    }
    if (performance.now() > lock.expires) {
      scrollLock.current = null;
      return;
    }
    // While the page loads the anchor only follows the viewer (see onScroll).
    if (lock.phase === "tracking") return;
    const top = scroll.getBoundingClientRect().top;
    const element = scroll.querySelector<HTMLElement>(`.virtual-event[data-event-id="${CSS.escape(lock.id)}"]`);
    if (element) {
      const correction = lockCorrection(element.getBoundingClientRect().top - top, lock.offset);
      if (correction) scroll.scrollTop += correction;
      return;
    }
    // The row is outside the rendered range: place it from measurements, then
    // the next layout pass corrects against the rendered row.
    const index = rowsRef.current.indexOf(lock.id);
    const start = index >= 0 ? virtualizer.measurementsCache[index]?.start : undefined;
    const list = scroll.querySelector<HTMLElement>(".virtual-events");
    if (start === undefined || !list) return;
    const base = list.getBoundingClientRect().top - top + scroll.scrollTop;
    scroll.scrollTop = Math.max(0, base + start - lock.offset);
  };
  const applyScrollLockRef = useRef(applyScrollLock);
  applyScrollLockRef.current = applyScrollLock;
  const releaseScrollLock = () => {
    scrollLock.current = releasedByInput(scrollLock.current);
    revealOlderBar.current = false;
  };
  const recentPaging = pagination?.direction === "older";
  useScrollPagination(scrollRef, {
    scope: pagination?.scope ?? "no-query",
    // Newer pages join the newest end of the list.
    edge: newestFirst ? "top" : "bottom",
    enabled: !recentPaging,
    targets: pagination?.pageKey && !recentPaging
      ? [{ key: pagination.pageKey, load: pagination.onLoad }]
      : [],
  });
  // Recent pages load only on explicit requests (see requestOlderPage). The
  // bar shows as soon as a page is requested, before the query state arrives.
  const [olderRequested, setOlderRequested] = useState<string | null>(null);
  const requestedOlderKey = useRef<string | null>(null);
  // Only the viewer's own scrolling (wheel, touch, scrollbar drag) reaching the
  // top asks for a page; keyboard navigation has its own triggers.
  const userScroll = useRef({ inputAt: 0, pointer: false });
  useEffect(() => {
    const release = () => { userScroll.current.pointer = false; };
    window.addEventListener("pointerup", release);
    window.addEventListener("pointercancel", release);
    return () => {
      window.removeEventListener("pointerup", release);
      window.removeEventListener("pointercancel", release);
    };
  }, []);
  const loadingOlder = Boolean(olderRequested) || Boolean(pagination?.loadingOlder);
  /**
   * Requests the next older Recent page. The current first row becomes the
   * first visible row once the page arrives; `keepPinned` keeps the initial
   * pin instead (an underfull view filling itself). Newest first, the page
   * is appended at the bottom, which moves no visible row.
   */
  const requestOlderPage = (keepPinned = false) => {
    const scroll = scrollRef.current;
    const key = pagination?.pageKey;
    if (!recentPaging || !scroll || !key || loading || requestedOlderKey.current === key || (rowsRef.current.length > 0 && positionedScope !== pagination.scope))
      return false;
    requestedOlderKey.current = key;
    const first = rowsRef.current[0];
    const pinned = scrollLock.current?.kind === "bottom" || scrollLock.current?.kind === "top";
    if (newestFirst) {
      if (!keepPinned || !pinned) {
        scrollLock.current = null;
        revealOlderBar.current = true;
      }
    } else if (!keepPinned || !pinned)
      scrollLock.current = first
        ? {
            kind: "row",
            id: first,
            offset: scroll.querySelector<HTMLElement>(".log-table-header")?.getBoundingClientRect().height ?? 0,
            phase: "tracking",
            awaitingIndicator: true,
            expires: performance.now() + RECENT_START_MS,
          }
        : null;
    setOlderRequested(key);
    pagination.onLoad();
    return true;
  };
  /** Keyboard paging at the oldest end: request a page, or keep a loading bar in view. */
  const requestOlderFromKeyboard = () => {
    const scroll = scrollRef.current;
    if (!requestOlderPage() && loadingOlder && scroll) scroll.scrollTop = newestFirst ? scroll.scrollHeight : 0;
  };
  const detailHeights = useRef(new WeakMap<LogEvent, number>());
  const [inspectorMode, setInspectorMode] = useState("structured");
  const [inspectorActionsTarget, setInspectorActionsTarget] =
    useState<HTMLDivElement | null>(null);
  const [columnsOpened, setColumnsOpened] = useState(false);
  const [notice, setNotice] = useState("");
  const [exporting, setExporting] = useState(false);
  const [copied, setCopied] = useState(false);
  const [contextPosition, setContextPosition] = useState<{
    x: number;
    y: number;
  } | null>(null);
  const [columnMenu, setColumnMenu] = useState<ColumnHeaderMenuTarget | null>(
    null,
  );
  const localSearch = useDeferredValue(view.localSearch);
  const deserialized = useDeserializedEvents(events, prepare);
  const allRows = deserialized.rows;
  // Hidden source badges drop their events here, before the local filter;
  // the sources are still queried.
  const hiddenSource = useMemo(
    () =>
      sourceContext
        ? hiddenSourcePredicate(
            sourceContext.sources,
            view.hiddenSources,
            sourceContext.connectionId,
          )
        : undefined,
    [sourceContext?.sources, sourceContext?.connectionId, view.hiddenSources],
  );
  const sourceRows = useMemo(
    () =>
      hiddenSource
        ? allRows.filter((row) => !hiddenSource(row.event))
        : allRows,
    [allRows, hiddenSource],
  );
  const localFiltered = useLocalFilter(
    sourceRows,
    localSearch,
    view.levels ?? view.level,
    localOptions,
  );
  const filteredRows = localFiltered.rows;
  const filtering = localSearch !== view.localSearch || localFiltered.pending;
  const config = useMemo(
    () =>
      sourceColumnConfig(
        view.columns.length ? view.columns : initialColumns,
        sourceCount(sourceContext?.sources ?? []) > 1,
      ).map((column) => ({
        ...column,
        width: clampColumnWidth(column.width || DEFAULT_COLUMN_WIDTH),
      })),
    [view.columns, sourceContext?.sources],
  );
  const currentView = useRef({ view, config, onViewChange });
  currentView.current = { view, config, onViewChange };
  const headerDrag = useColumnHeaderDrag(
    config,
    (columns) => {
      const current = currentView.current;
      current.onViewChange({ ...current.view, columns });
    },
    scrollRef,
  );
  useEffect(() => {
    headerDrag.cancel();
  }, [view.mode]);
  const columnResize = useColumnResize(config, (columns) => {
    const current = currentView.current;
    current.onViewChange({ ...current.view, columns });
  });
  const paths = useMemo(() => {
    const discovered = new Set<string>(META_COLUMNS);
    let limited = false;
    for (const row of allRows.slice(0, 500)) {
      if (row.parsed.kind !== "json") continue;
      const flat = flattenJson(row.parsed.value!);
      limited ||= flat.truncated;
      for (const path of Object.keys(flat.fields)) {
        if (discovered.size >= 200) {
          limited = true;
          break;
        }
        discovered.add(path);
      }
      if (discovered.size >= 200) break;
    }
    return { list: [...discovered], limited: limited || allRows.length > 500 };
  }, [allRows]);
  const applyColumns = (columns: ColumnConfig[]) => {
    onViewChange({ ...view, columns });
  };
  const setAsMessage = (event: LogEvent, path: string) =>
    commands.addMessageRule({
      source: eventSourceName(event),
      path: pointerMessagePath(path),
    });
  /** False when the path is invalid or the view is full. */
  const addColumn = (path: string): boolean => {
    if (
      path !== "" &&
      !path.startsWith("/") &&
      !META_COLUMNS.includes(path as (typeof META_COLUMNS)[number])
    ) {
      setNotice(
        "Use a JSON Pointer such as /request/id. Escape a literal slash as ~1 and a tilde as ~0.",
      );
      return false;
    }
    const existing = config.find((column) => column.path === path);
    if (existing)
      applyColumns(
        config.map((column) =>
          column.path === path ? { ...column, hidden: false } : column,
        ),
      );
    else if (config.length < 80)
      applyColumns(
        insertColumn(
          config,
          { path, width: DEFAULT_COLUMN_WIDTH },
          preferences.newColumnPosition ?? "before-message",
        ),
      );
    else {
      setNotice(
        "The view is limited to 80 configured columns. Remove a column before adding another.",
      );
      return false;
    }
    setNotice(`Column ${titleFor(path)} is visible.`);
    return true;
  };
  // Retain cell text nodes while row details open, preserving word selection.
  const cellExpansion = useRef({ expansion, messageExpansionState });
  cellExpansion.current = { expansion, messageExpansionState };
  const defs = useMemo<ColumnDef<EventRow>[]>(
    () =>
      config.map((column) => ({
        id: columnId(column.path),
        accessorFn: (row) =>
          eventColumnValue(row.event, row.parsed, column.path),
        header: titleFor(column.path),
        minSize: 70,
        maxSize: 1400,
        size: column.width,
        sortingFn: (first, second, id) => {
          const a = first.getValue<JsonValue | undefined>(id);
          const b = second.getValue<JsonValue | undefined>(id);
          return compareLogValues(a, b);
        },
        cell: (context) => {
          const row = context.row.original;
          const value = context.getValue<JsonValue | undefined>();
          const automatic = !column.format || column.format === "auto";
          if (
            column.path === "@message" &&
            view.mode === "table" &&
            cellExpansion.current.expansion.isExpanded(row.event.id)
          )
            return (
              <div className="table-message-expanded">
                <MessageContent
                  row={row}
                  highlight={highlightText}
                  expansionState={cellExpansion.current.messageExpansionState(
                    row.event,
                    row.parsed,
                  )}
                />
              </div>
            );
          if (column.path === "@source" && automatic) {
            const source = eventSourceDisplay(
              row.event,
              sourceContext?.sources ?? [],
              sourceContext?.connections ?? [],
              sourceContext?.connectionId ?? "",
              preferences.sourceNameFormats,
            );
            return <span className="event-source-label">{source.label}</span>;
          }
          if (column.path === "@timestamp" && automatic)
            return (
              <span className="event-timestamp">
                {timeLabel(row.event.timestamp, preferences.timezone)}
              </span>
            );
          if (column.path === "@level" && automatic)
            return (
              <Badge size="xs" color={levelColor[row.level]} variant="light">
                {row.level}
              </Badge>
            );
          let text = formatColumnValue(
            value,
            column.format,
            preferences.timezone,
          );
          const preview =
            automatic && column.path === "@message"
              ? messagePreview(row.parsed, row.event, preferences.messageRules)
              : undefined;
          if (preview) text = summarizeValue(preview.value, 1500);
          return (
            <span className={value === undefined ? "cell-missing" : ""}>
              <HighlightText
                text={text || (value === undefined ? "—" : "")}
                needle={highlightText}
                path={preview?.path ?? column.path}
              />
            </span>
          );
        },
      })),
    [
      config,
      preferences.timezone,
      preferences.sourceNameFormats,
      preferences.messageRules,
      highlightText,
      sourceContext,
      view.mode,
    ],
  );
  // TanStack's sorted row model resets pagination when sorting changes.
  // Keep its reference stable so that reset cannot schedule another render loop.
  const sorting = useMemo<SortingState>(
    () =>
      activeSort ? [{ id: columnId(activeSort.path), desc: activeSort.desc }] : [],
    [activeSort?.path, activeSort?.desc],
  );
  // Events are kept oldest first.
  const orderedRows = useMemo(
    () => (newestFirst ? [...filteredRows].reverse() : filteredRows),
    [filteredRows, newestFirst],
  );
  useEffect(() => {
    // Live keeps the default time order, also after it stops.
    if (liveActive && view.sort) onViewChange({ ...view, sort: undefined });
  }, [liveActive]);
  const table = useReactTable({
    data: orderedRows,
    enableSorting: !liveActive,
    columns: defs,
    getRowId: (row) => row.event.id,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
    // This view virtualizes rows; it has no client pagination to reset.
    autoResetPageIndex: false,
    enableMultiSort: false,
    columnResizeMode: "onChange",
    state: {
      sorting,
      columnOrder: config.map((column) => columnId(column.path)),
      columnVisibility: Object.fromEntries(
        config.map((column) => [columnId(column.path), !column.hidden]),
      ),
      columnSizing: columnResize.sizing,
      columnPinning: {
        left: config
          .filter((column) => column.pinned && !column.hidden)
          .map((column) => columnId(column.path)),
        right: [],
      },
    },
    onSortingChange: (updater) => {
      const result = resolve(updater, table.getState().sorting);
      onViewChange({
        ...view,
        sort: result[0]
          ? { path: columnPath(result[0].id), desc: result[0].desc }
          : undefined,
      });
    },
    onColumnSizingChange: (updater) => {
      columnResize.setSizing(resolve(updater, table.getState().columnSizing));
    },
    onColumnVisibilityChange: (updater) => {
      const visible = resolve(updater, table.getState().columnVisibility);
      applyColumns(
        config.map((column) => ({
          ...column,
          hidden: visible[columnId(column.path)] === false,
        })),
      );
    },
  });
  const rows = table.getRowModel().rows;
  rowsRef.current = rows.map((row) => row.id);
  const eventIds = useMemo(
    () => rows.map((row) => row.original.event.id),
    [rows],
  );
  const selection = useEventSelection(
    eventIds,
    true,
    interactionState?.selection,
  );
  // Hybrid field navigation: the current JSON field of the current row.
  const fieldNavigation =
    view.mode === "hybrid" && preferences.hybridFieldNavigation !== false;
  const keyboardMenu = useRef(false);
  const [fieldCursor, setFieldCursor] = useState<{
    id: string;
    path: string;
  } | null>(null);
  if (
    fieldCursor &&
    (fieldCursor.id !== selection.selectedId ||
      !fieldNavigation ||
      !expansion.isExpanded(fieldCursor.id))
  )
    setFieldCursor(null);
  const fieldLines = (id: string) => [
    ...(scrollRef.current
      ?.querySelector(`.virtual-event[data-event-id="${CSS.escape(id)}"]`)
      ?.querySelectorAll<HTMLElement>(
        ".hybrid-detail .json-line[data-json-path]",
      ) ?? []),
  ];
  const fieldLine = (id: string, path: string) =>
    fieldLines(id).find((line) => line.dataset.jsonPath === path);
  // Keeps the current field visible below the sticky header.
  useLayoutEffect(() => {
    const scroll = scrollRef.current;
    const line = fieldCursor && fieldLine(fieldCursor.id, fieldCursor.path);
    if (!scroll || !line) return;
    line.scrollIntoView({ block: "nearest" });
    const header =
      scroll.querySelector<HTMLElement>(".log-table-header")?.getBoundingClientRect()
        .bottom ?? scroll.getBoundingClientRect().top;
    const above = header - line.getBoundingClientRect().top;
    if (above > 0) scroll.scrollTop -= above;
  }, [fieldCursor]);
  /** Moves through the JSON fields of unfolded rows; false leaves the key to rows. */
  const moveField = (key: string) => {
    const id = selection.selectedId;
    if (!fieldNavigation || !id) return false;
    const current = fieldCursor?.id === id ? fieldCursor.path : null;
    const lines = expansion.isExpanded(id) ? fieldLines(id) : [];
    const at = lines.findIndex((line) => line.dataset.jsonPath === current);
    const enter = (rowId: string, line: HTMLElement | undefined) => {
      if (!line) return false;
      setFieldCursor({ id: rowId, path: line.dataset.jsonPath ?? "" });
      return true;
    };
    if (key === "ArrowDown") {
      if (enter(id, lines[current === null ? 0 : at + 1])) return true;
      setFieldCursor(null);
      return false;
    }
    if (key === "ArrowUp") {
      if (current !== null) {
        if (at > 0) return enter(id, lines[at - 1]);
        setFieldCursor(null);
        return true;
      }
      // Up from a row enters the unfolded fields of the row above.
      const previous = rows[selection.index - 1]?.original.event.id;
      if (!previous || !expansion.isExpanded(previous)) return false;
      const above = fieldLines(previous);
      if (!above.length) return false;
      selection.select(previous);
      return enter(previous, above[above.length - 1]);
    }
    if (current === null || at < 0) return false;
    const toggle = lines[at]!.querySelector<HTMLButtonElement>(
      ":scope > .json-toggle[aria-label]",
    );
    const open = toggle?.getAttribute("aria-label")?.startsWith("Collapse");
    if (key === "ArrowRight") {
      if (toggle && !open) toggle.click();
      return true;
    }
    // Left folds the field, then moves to its parent, then folds the row.
    if (toggle && open) {
      toggle.click();
      return true;
    }
    if (current === "") {
      setFieldCursor(null);
      return false;
    }
    return enter(id, fieldLine(id, current.slice(0, current.lastIndexOf("/"))));
  };
  useEffect(() => {
    // Selection changes by the viewer release the lock first, so only row
    // updates re-select the newest event here.
    const kind = scrollLock.current?.kind;
    if ((kind !== "bottom" && kind !== "top") || pagination?.direction !== "older" || !rows.length) return;
    const latest = rows[newestFirst ? 0 : newestIndex(rows.map((row) => row.original.event.timestamp))]!;
    if (selection.selectedId !== latest.original.event.id) selection.select(latest.original.event.id);
  }, [rows, pagination?.direction, pagination?.scope, loading]);
  const selectedEventIds = new Set(selection.selectedIds);
  const viewerId = useId();
  const virtualizer = useVirtualizer<HTMLDivElement, HTMLDivElement>({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    // Measurement publishes from layout effects; React batches these before
    // paint without attempting flushSync inside a lifecycle method.
    useFlushSync: false,
    estimateSize: (index) =>
      view.mode === "json"
        ? 180
        : expansion.isExpanded(rows[index]!.id)
          ? 260
          : preferences.density === "compact"
            ? 34
            : 44,
    getItemKey: (index) => rows[index]!.id,
    overscan: 7,
  });
  const layoutKey = [view.mode, view.wrap, preferences.density, preferences.fontSize, expansion.all].join(":");
  const measureRow = useMeasuredVirtualRows(virtualizer, layoutKey);
  useLayoutEffect(() => {
    if (pagination?.direction !== "older" || !pagination.scope) return;
    if (rows.length && positionedScope !== pagination.scope) setPositionedScope(pagination.scope);
    // The requested page has started (or will not): the query state drives the bar.
    if (olderRequested && pagination.pageKey !== olderRequested) setOlderRequested(null);
    const lock = scrollLock.current;
    const scroll = scrollRef.current;
    // The bar opens below the last row and stays in view until the page lands.
    if (!loadingOlder) revealOlderBar.current = false;
    if (lock?.kind !== "row" || !scroll) return;
    if (lock.phase === "tracking" && loadingOlder && lock.awaitingIndicator) {
      // The bar opens above the first row: bring it into view.
      lock.awaitingIndicator = false;
      scroll.scrollTop = 0;
    }
    if (lock.phase === "tracking" && pagination.loadingOlder) lock.expires = Infinity;
    if (lock.phase === "tracking" && lock.expires === Infinity && !pagination.loadingOlder) {
      lock.phase = "holding";
      lock.expires = performance.now() + RECENT_HOLD_MS;
    }
  }, [rows, pagination?.direction, pagination?.scope, pagination?.loadingOlder, pagination?.pageKey, positionedScope, loading, loadingOlder, olderRequested]);
  // An underfull initial view keeps loading older pages while pinned to the bottom.
  useEffect(() => {
    const scroll = scrollRef.current;
    const kind = scrollLock.current?.kind;
    if ((kind === "bottom" || kind === "top") && scroll && scroll.scrollHeight <= scroll.clientHeight + 1)
      requestOlderPage(true);
  });
  // Every render (row measurement, highlights, prepended pages) re-applies the lock.
  useLayoutEffect(() => applyScrollLock());
  useEffect(() => {
    const scroll = scrollRef.current;
    if (!scroll || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => applyScrollLockRef.current());
    observer.observe(scroll);
    const list = scroll.querySelector(".virtual-events");
    if (list) observer.observe(list);
    return () => observer.disconnect();
  }, [rows.length > 0, view.mode]);
  /**
   * Scrolls the least distance that shows the whole row between the sticky
   * header and the bottom edge. The virtualizer's "auto" alignment ignores the
   * header and the content above the list, so it treats a row clipped by up to
   * that height at the bottom as visible.
   */
  const revealToken = useRef(0);
  const revealIndex = (index: number, attempt = 0, token = ++revealToken.current) => {
    // A newer reveal (the next key press) supersedes a pending retry, and a
    // Recent scroll lock (set by Home/Up paging) owns the position once set.
    if (token !== revealToken.current || (attempt > 0 && scrollLock.current)) return;
    const scroll = scrollRef.current;
    const element = scroll?.querySelector<HTMLElement>(`.virtual-event[data-index="${index}"]`);
    if (!scroll || !element) {
      // An unrendered row (End, far jumps) is first brought near by the
      // virtualizer; its "auto" alignment can leave it under the bottom edge,
      // so the exact header-aware reveal runs once the row is rendered.
      virtualizer.scrollToIndex(index, { align: "auto" });
      if (attempt < 5) requestAnimationFrame(() => revealIndex(index, attempt + 1, token));
      return;
    }
    if (attempt > 0) virtualizer.cancelScroll();
    const top = scroll.getBoundingClientRect().top;
    const header = scroll.querySelector<HTMLElement>(".log-table-header")?.getBoundingClientRect().height ?? 0;
    const bounds = element.getBoundingClientRect();
    const rowTop = bounds.top - top, rowBottom = bounds.bottom - top;
    if (rowBottom > scroll.clientHeight + 0.5)
      // Taller-than-view rows align their top instead of their bottom.
      scroll.scrollTop += Math.min(rowBottom - scroll.clientHeight, rowTop - header);
    else if (rowTop < header - 0.5) scroll.scrollTop += rowTop - header;
  };
  /**
   * Page jumps are computed from the virtualizer's row offsets, and rows above
   * the destination are measured only after the jump renders them. Their
   * heights can change again a moment later (highlights, decoded values), and
   * while the view moves up the virtualizer deliberately skips compensating a
   * re-measured row. The destination then drifts by a few pixels, and the next
   * page key press only realigned it. Keep the destination edge aligned for a
   * short while, until the user scrolls, clicks or presses another key.
   */
  const settlePage = (index: number, direction: "up" | "down") => {
    const token = ++revealToken.current;
    const started = performance.now();
    const check = () => {
      if (
        token !== revealToken.current ||
        scrollLock.current ||
        userScroll.current.pointer ||
        userScroll.current.inputAt > started ||
        performance.now() - started > 700
      )
        return;
      const scroll = scrollRef.current;
      const element = scroll?.querySelector<HTMLElement>(`.virtual-event[data-index="${index}"]`);
      if (scroll && element) {
        const top = scroll.getBoundingClientRect().top;
        const header = scroll.querySelector<HTMLElement>(".log-table-header")?.getBoundingClientRect().height ?? 0;
        const bounds = element.getBoundingClientRect();
        const delta = direction === "up" ? bounds.top - top - header : bounds.bottom - top - scroll.clientHeight;
        // The first and last scroll positions cannot move further; the browser clamps.
        if (Math.abs(delta) > 0.5) scroll.scrollTop += delta;
      }
      requestAnimationFrame(check);
    };
    requestAnimationFrame(check);
  };
  useLayoutAnchor({
    layoutKey: `${layoutKey}:${expansion.revision}`,
    scrollRef,
    virtualizer,
    ids: eventIds,
    selectedId: selection.selectedId,
    owned: () =>
      (followLive && liveState === "streaming") ||
      scrollLock.current?.kind === "bottom" ||
      scrollLock.current?.kind === "top" ||
      scrollLock.current?.phase === "tracking",
    takeOver: () => {
      scrollLock.current = null;
      const token = ++revealToken.current;
      const started = performance.now();
      return () =>
        token === revealToken.current &&
        !scrollLock.current &&
        !userScroll.current.pointer &&
        userScroll.current.inputAt <= started;
    },
  });
  // Clearing the local filter keeps the rows that were on screen: a snapshot
  // of them (and of the selected row) is taken while the filtered rows are
  // still rendered, and the unfiltered list scrolls back to them.
  const filterRestore = useRef<{ ids: string[]; anchorId?: string } | null>(
    null,
  );
  const previousLocalSearch = useRef(view.localSearch);
  useLayoutEffect(() => {
    const previous = previousLocalSearch.current;
    previousLocalSearch.current = view.localSearch;
    if (view.localSearch.trim()) {
      filterRestore.current = null;
      return;
    }
    const scroll = scrollRef.current;
    if (!previous.trim() || filterRestore.current || !scroll) return;
    const box = scroll.getBoundingClientRect();
    const header =
      scroll.querySelector<HTMLElement>(".log-table-header")?.getBoundingClientRect()
        .height ?? 0;
    const top = box.top + header;
    const bottom = box.top + scroll.clientHeight;
    const ids = [
      ...scroll.querySelectorAll<HTMLElement>(".virtual-event[data-event-id]"),
    ]
      .filter((element) => {
        const bounds = element.getBoundingClientRect();
        const shown =
          Math.min(bounds.bottom, bottom) - Math.max(bounds.top, top);
        return shown > 0 && shown >= Math.min(bounds.height, bottom - top) / 2;
      })
      .map((element) => element.dataset.eventId!);
    filterRestore.current = {
      ids,
      ...(selection.selectedId ? { anchorId: selection.selectedId } : {}),
    };
  }, [view.localSearch]);
  useLayoutEffect(() => {
    const pending = filterRestore.current;
    if (!pending || filtering || localSearch.trim()) return;
    filterRestore.current = null;
    if (followLive && liveState === "streaming") return;
    const indexById = new Map(
      rows.map((row, index) => [row.original.event.id, index]),
    );
    const visible = pending.ids
      .map((id) => indexById.get(id))
      .filter((index): index is number => index !== undefined);
    const anchor =
      pending.anchorId === undefined
        ? undefined
        : indexById.get(pending.anchorId);
    if (!visible.length && anchor === undefined) return;
    scrollLock.current = null;
    const token = ++revealToken.current;
    const started = performance.now();
    // Rows measured after the first jump move the estimates, so the position
    // is re-planned for a few frames unless the user takes over.
    const apply = () => {
      if (
        token !== revealToken.current ||
        scrollLock.current ||
        userScroll.current.pointer ||
        userScroll.current.inputAt > started ||
        performance.now() - started > 700
      )
        return;
      const scroll = scrollRef.current;
      const list = scroll?.querySelector<HTMLElement>(".virtual-events");
      const cache = virtualizer.measurementsCache;
      if (scroll && list) {
        const header =
          scroll.querySelector<HTMLElement>(".log-table-header")?.getBoundingClientRect()
            .height ?? 0;
        const base =
          list.getBoundingClientRect().top -
          scroll.getBoundingClientRect().top +
          scroll.scrollTop;
        const span = (index: number) =>
          cache[index] ? { start: cache[index].start, end: cache[index].end } : undefined;
        const top = filterRestoreTop(
          visible.flatMap((index) => span(index) ?? []),
          anchor === undefined ? undefined : span(anchor),
          Math.max(1, scroll.clientHeight - header),
        );
        if (top !== undefined) {
          const target = Math.max(0, top + base - header);
          if (Math.abs(scroll.scrollTop - target) > 0.5) scroll.scrollTop = target;
        }
      }
      requestAnimationFrame(apply);
    };
    apply();
  }, [rows, filtering, localSearch]);
  const inspectedIndex = selection.index;
  /** The end of the list that holds the newest event, if either does. */
  const newestEnd = (): "top" | "bottom" | null => {
    if (newestFirst) return "top";
    if (!rows.length) return "bottom";
    const last = rows.at(-1)!.original.event.timestamp;
    return rows.some((row) => row.original.event.timestamp > last) ? null : "bottom";
  };
  /**
   * Keyboard navigation that reaches the newest row follows Live. Only while
   * that row ends the list: in another sort order following would jump away.
   */
  const followAtNewest = (index: number) => {
    if (liveState !== "streaming" || index < 0) return false;
    const end = newestEnd();
    if (index !== (end === "top" ? 0 : end === "bottom" ? rows.length - 1 : -1)) return false;
    onResumeLiveFollow?.();
    return Boolean(onResumeLiveFollow);
  };
  useEffect(() => {
    if (!revealEvent) return;
    const index = contextEventIndex(
      rows.map((row) => row.original.event),
      revealEvent,
    );
    if (index < 0) return;
    scrollLock.current = null;
    selection.select(rows[index]!.original.event.id);
    virtualizer.scrollToIndex(index, { align: "center" });
    onEventRevealed?.();
  }, [rows, revealEvent, virtualizer]);
  useLayoutEffect(() => {
    if (!followLive || liveState !== "streaming" || !rows.length) return;
    if (newestFirst) {
      const scroll = scrollRef.current;
      if (scroll && scroll.scrollTop > 0) scroll.scrollTop = 0;
      return;
    }
    let latest = 0;
    for (let index = 1; index < rows.length; index++)
      if (
        rows[index]!.original.event.timestamp >=
        rows[latest]!.original.event.timestamp
      )
        latest = index;
    virtualizer.scrollToIndex(latest, { align: "end" });
    return () => virtualizer.cancelScroll();
  }, [events, rows, followLive, liveState, virtualizer, layoutKey, expansion.revision, newestFirst]);
  // Rows added above the visible ones or removed from the top (Live newest
  // first, newer pages, evicted events) leave the rows on screen in place.
  const orderKey = JSON.stringify([activeSort, newestFirst, view.localSearch, view.level, view.levels, view.hiddenSources]);
  const insertAnchor = useRef<{ id: string; offset: number; started: number } | null>(null);
  const anchoredRows = useRef({ ids: eventIds, key: orderKey });
  if (anchoredRows.current.ids !== eventIds) {
    const previous = anchoredRows.current;
    anchoredRows.current = { ids: eventIds, key: orderKey };
    insertAnchor.current = null;
    const scroll = scrollRef.current;
    if (
      scroll &&
      previous.key === orderKey &&
      previous.ids.length > 0 &&
      eventIds.length > 0 &&
      previous.ids[0] !== eventIds[0] &&
      !(followLive && liveState === "streaming") &&
      !scrollLock.current
    ) {
      // The DOM still shows the previous rows here.
      const header = scroll.querySelector<HTMLElement>(".log-table-header")?.getBoundingClientRect().height ?? 0;
      const top = scroll.getBoundingClientRect().top + header;
      for (const element of scroll.querySelectorAll<HTMLElement>(".virtual-event[data-event-id]")) {
        const bounds = element.getBoundingClientRect();
        if (bounds.bottom <= top + 0.5 || (insertAnchor.current && bounds.top - top >= insertAnchor.current.offset)) continue;
        insertAnchor.current = { id: element.dataset.eventId!, offset: bounds.top - top, started: performance.now() };
      }
    }
  }
  const applyInsertAnchor = () => {
    const anchor = insertAnchor.current;
    const scroll = scrollRef.current;
    if (!anchor || !scroll) return;
    if (
      scrollLock.current ||
      (followLive && liveState === "streaming") ||
      userScroll.current.pointer ||
      userScroll.current.inputAt > anchor.started ||
      performance.now() - anchor.started > 500
    ) {
      insertAnchor.current = null;
      return;
    }
    const header = scroll.querySelector<HTMLElement>(".log-table-header")?.getBoundingClientRect().height ?? 0;
    const top = scroll.getBoundingClientRect().top + header;
    const element = scroll.querySelector<HTMLElement>(`.virtual-event[data-event-id="${CSS.escape(anchor.id)}"]`);
    if (element) {
      const delta = element.getBoundingClientRect().top - top - anchor.offset;
      if (Math.abs(delta) > 0.5) scroll.scrollTop += delta;
      return;
    }
    // Not rendered at its new index yet: place it from measurements.
    const index = eventIds.indexOf(anchor.id);
    const item = index >= 0 ? virtualizer.measurementsCache[index] : undefined;
    const list = scroll.querySelector<HTMLElement>(".virtual-events");
    if (!item || !list) {
      insertAnchor.current = null;
      return;
    }
    const base = list.getBoundingClientRect().top - top + scroll.scrollTop;
    scroll.scrollTop = Math.max(0, base + item.start - anchor.offset);
  };
  const applyInsertAnchorRef = useRef(applyInsertAnchor);
  applyInsertAnchorRef.current = applyInsertAnchor;
  useLayoutEffect(() => applyInsertAnchorRef.current());
  useEffect(() => {
    if (!insertAnchor.current) return;
    let frame = requestAnimationFrame(function settle() {
      applyInsertAnchorRef.current();
      if (insertAnchor.current) frame = requestAnimationFrame(settle);
    });
    return () => cancelAnimationFrame(frame);
  }, [eventIds]);
  useLayoutEffect(() => {
    const scroll = scrollRef.current;
    if (!loading || pagination?.direction === "older" || rows.length === 0 || !scroll) return;
    if (newestFirst) {
      if (scroll.scrollTop <= 96) scroll.scrollTop = 0;
      return;
    }
    const indicator = scroll.querySelector('[data-loading-position="more"]');
    const addedHeight = indicator?.getBoundingClientRect().height ?? 0;
    const distance =
      scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight;
    // Pagination starts within 96px of the end. Include the newly appended indicator.
    if (distance <= 96 + addedHeight) scroll.scrollTop = scroll.scrollHeight;
  }, [loading, rows.length]);
  const inspected =
    inspectedIndex >= 0 ? rows[inspectedIndex]?.original : undefined;
  const visibleItems = virtualizer.getVirtualItems();
  const overviewEvents = useMemo(
    () => allRows.map((row) => row.event),
    [allRows],
  );
  const highlighting = useEventHighlights(overviewEvents, preferences, config, {
    needle: highlightText,
    quick,
    filters: { server: serverFilter, local: localSearch, localOptions },
    priority: [
      ...visibleItems.map((item) => rows[item.index]!.original.event.id),
      ...(selection.opened && inspected ? [inspected.event.id] : []),
    ],
  });
  const overview = useEventHighlights(overviewEvents, preferences, config, {
    overview: true,
    needle: highlightText,
    quick,
  });
  const selectedSet = selection.selectedSet;
  const overviewRows = useMemo(() => {
    return rows.map(({ original: row }) => {
        const result = overview.results.get(row.event.id);
        return {
          id: row.event.id,
          level: row.level,
          colors: result?.overview ?? [],
          quick: Boolean(result?.quickMatch),
          selected: selectedSet.has(row.event.id),
        };
      });
  }, [rows, overview.results, selectedSet]);
  const pendingHighlightNavigation = useRef<{ id: string | null; direction: "next" | "previous"; needle: string } | null>(null);
  const navigateHighlight = (direction: "next" | "previous") => {
    const step = direction === "next" ? 1 : -1;
    const start = selection.index < 0 ? (step > 0 ? -1 : rows.length) : selection.index;
    for (let index = start + step; index >= 0 && index < rows.length; index += step) {
      const result = overview.results.get(rows[index]!.original.event.id);
      if (!result) {
        pendingHighlightNavigation.current = { id: selection.selectedId, direction, needle: highlightText };
        setNotice("Finding highlighted events…");
        return;
      }
      if (result.quickMatch) {
        releaseScrollLock();
        pendingHighlightNavigation.current = null;
        setNotice("");
        onPauseLiveFollow?.();
        selection.select(rows[index]!.original.event.id);
        revealIndex(index);
        return;
      }
    }
    pendingHighlightNavigation.current = null;
    setNotice(direction === "next" ? "No more highlighted events below." : "No more highlighted events above.");
  };
  useEffect(() => {
    const pending = pendingHighlightNavigation.current;
    if (!pending) return;
    if (pending.id !== selection.selectedId || pending.needle !== highlightText || overview.error) {
      pendingHighlightNavigation.current = null;
      return;
    }
    navigateHighlight(pending.direction);
  }, [overview.results, overview.error, selection.selectedId, highlightText, rows]);
  const navigateTo = (index: number) => {
    const row = rows[index];
    if (!row) return;
    releaseScrollLock();
    selection.select(row.original.event.id);
    revealIndex(index);
  };
  const closeInspector = () => {
    selection.close();
    scrollRef.current?.focus({ preventScroll: true });
  };
  const addFilter = (path: string, value: JsonValue) => {
    const term = propertyFilterTerm(path, value);
    if (term.length > 10000) {
      setNotice("This value is too long to use in a loaded-event filter.");
      return;
    }
    onViewChange({
      ...view,
      localSearch: view.localSearchRegex
        ? term
        : [view.localSearch.trim(), term].filter(Boolean).join(" "),
      localSearchRegex: false,
    });
    setNotice(`Added ${path || "root"} to the loaded-event filter.`);
  };
  const toggleExpand = (id: string, recursive = false) => {
    const event = events.find((item) => item.id === id);
    if (event && recursive) {
      structuredState(event).full = true;
      interactionState?.details.onRecursiveExpand?.(id);
      const sequence = ++recursiveSequence.current;
      recursiveRequests.current.set(event, sequence);
      if (!expansion.isExpanded(id)) expansion.toggle(id);
      redrawExpansion((previous) => previous + 1);
    } else {
      if (event) recursiveRequests.current.delete(event);
      expansion.toggle(id);
    }
  };
  const copy = async (text: string) => {
    try {
      await window.explorer.copy(text);
      setCopied(true);
      setNotice("Copied to clipboard.");
      setTimeout(() => setCopied(false), 1800);
    } catch (error) {
      setNotice(
        error instanceof Error ? error.message : "Clipboard copy failed.",
      );
    }
  };
  const copySelected = async (format: SelectedEventCopyFormat = "messages") => {
    if (
      filtering ||
      selection.selectedIds.length === 0 ||
      (format === "rows" && view.mode === "json")
    )
      return;
    try {
      const selected = rows
        .filter((row) => selectedEventIds.has(row.original.event.id))
        .map((row) => row.original.event);
      const columns = [
        ...table.getLeftVisibleLeafColumns(),
        ...table.getCenterVisibleLeafColumns(),
        ...table.getRightVisibleLeafColumns(),
      ].map((column) => columnPath(column.id));
      const columnConfig = new Map(
        config.map((column) => [column.path, column]),
      );
      const sourceLabel = (event: LogEvent) =>
        eventSourceDisplay(
          event,
          sourceContext?.sources ?? [],
          sourceContext?.connections ?? [],
          sourceContext?.connectionId ?? "",
          preferences.sourceNameFormats,
        ).label;
      await copy(
        serializeSelectedEvents(
          selected,
          format,
          columns,
          deserialized.parsedFor,
          (event, path, parsed) => {
            const column = columnConfig.get(path);
            const automatic = !column?.format || column.format === "auto";
            if (automatic) {
              if (path === "@timestamp")
                return timeLabel(event.timestamp, preferences.timezone);
              if (path === "@level")
                return inferLevel(parsed, event.message, event.severity).toUpperCase();
              if (path === "@source") return sourceLabel(event);
              if (path === "@message")
                return (
                  messagePreview(parsed, event, preferences.messageRules)
                    ?.value ?? event.message
                );
            }
            return formatColumnValue(
              eventColumnValue(event, parsed, path),
              column?.format,
              preferences.timezone,
              COPY_TEXT_LIMIT,
            );
          },
          sourceContext && sourceCount(sourceContext.sources) > 1
            ? sourceLabel
            : undefined,
          titleFor,
        ),
      );
    } catch (error) {
      setNotice(
        error instanceof Error ? error.message : "Clipboard copy failed.",
      );
    }
  };
  const exportRows = async (extension: "csv" | "json" | "jsonl") => {
    if (filtering || localFiltered.error) return;
    setExporting(true);
    try {
      const content = serializeEvents(
        rows.map((row) => row.original.event),
        extension,
        [
          ...table.getLeftVisibleLeafColumns(),
          ...table.getCenterVisibleLeafColumns(),
          ...table.getRightVisibleLeafColumns(),
        ].map((column) => columnPath(column.id)),
        deserialized.parsedFor,
      );
      const written = await window.explorer.exportData(content, extension);
      setNotice(
        written
          ? `Exported ${rows.length.toLocaleString()} locally filtered loaded events.`
          : "Export cancelled.",
      );
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Export failed.");
    } finally {
      setExporting(false);
    }
  };
  return (
    <QuickHighlightContext.Provider value={quick}>
      <div
        className={`log-viewer density-${preferences.density}`}
        style={
          {
            "--log-font-size": `${preferences.fontSize}px`,
            ...highlightTextStyle(preferences.theme, highlightColor),
          } as CSSProperties
        }
      >
        <div className="viewer-toolbar">
          <ResizableFilterField
            label="Resize local filter field"
            width={view.localSearchWidth}
            defaultWidth={360}
            onResize={(width) =>
              onViewChange({
                ...currentView.current.view,
                localSearchWidth: width,
              })
            }
          >
            <TextInput
              ref={localInput}
              className="local-search"
              aria-label="Local filter loaded events"
              placeholder="Search loaded events…"
              size="xs"
              leftSection={
                <IconSearch size={14} color="var(--mantine-color-green-6)" />
              }
              value={view.localSearch}
              spellCheck={false}
              error={Boolean(localFiltered.error)}
              data-tooltip={
                localFiltered.error || localFilterHelp(preferences.shortcuts)
              }
              data-tooltip-hover-only={localFiltered.error ? undefined : "true"}
              onKeyDown={(event) => {
                matchKeys(event, "localFilter");
                if (!event.defaultPrevented && event.key === "Escape" && !event.nativeEvent.isComposing) {
                  event.preventDefault(); event.stopPropagation();
                  scrollRef.current?.focus({ preventScroll: true });
                  return;
                }
                if (!event.defaultPrevented && event.key === "Enter" && !event.nativeEvent.isComposing && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey) {
                  event.preventDefault();
                  scrollRef.current?.focus({ preventScroll: true });
                }
              }}
              onChange={(event) =>
                onViewChange({
                  ...view,
                  localSearch: event.currentTarget.value,
                })
              }
              rightSection={
                <Group gap={2} wrap="nowrap">
                  {view.localSearch && (
                    <ActionIcon
                      aria-label="Clear local search"
                      size={22}
                      variant="subtle"
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => clearEditControl(localInput.current)}
                    >
                      <IconX size={12} />
                    </ActionIcon>
                  )}
                  <FilterMatchButtons
                    scope="local filter"
                    caseSensitive={localOptions.caseSensitive}
                    regex={localOptions.regex}
                    caseShortcut={matchShortcut("localFilter", "CaseSensitive")}
                    regexShortcut={matchShortcut("localFilter", "Regex")}
                    onCaseChange={() =>
                      toggleMatch("localFilter", "CaseSensitive")
                    }
                    onRegexChange={() => toggleMatch("localFilter", "Regex")}
                  />
                </Group>
              }
              rightSectionWidth={view.localSearch ? 78 : 54}
              rightSectionPointerEvents="all"
            />
          </ResizableFilterField>
          <ResizableFilterField
            label="Resize highlight field"
            width={view.highlightTextWidth}
            defaultWidth={300}
            onResize={(width) =>
              onViewChange({
                ...currentView.current.view,
                highlightTextWidth: width,
              })
            }
          >
            <TextInput
              ref={highlightInput}
              className="quick-highlight"
              aria-label="Highlight text in loaded events"
              placeholder="Highlight text…"
              size="xs"
              leftSection={
                <HighlightColorPicker
                  theme={preferences.theme}
                  value={highlightColor}
                  onChange={(color) =>
                    commands.setHighlightTextColor(preferences.theme, color)
                  }
                />
              }
              leftSectionPointerEvents="all"
              value={highlightText}
              maxLength={200}
              spellCheck={false}
              error={Boolean(quick.regex && regexError(highlightText))}
              data-tooltip={
                (quick.regex && regexError(highlightText)) ||
                highlightHelp(preferences.shortcuts)
              }
              data-tooltip-hover-only={
                quick.regex && regexError(highlightText) ? undefined : "true"
              }
              onKeyDown={(event) => {
                matchKeys(event, "highlight");
                if (!event.defaultPrevented && event.key === "Escape" && !event.nativeEvent.isComposing) {
                  event.preventDefault(); event.stopPropagation();
                  scrollRef.current?.focus({ preventScroll: true });
                  return;
                }
                // Ctrl+Up/Down jump between highlighted events, as in the list,
                // while the caret stays in the field for further editing.
                if (!event.defaultPrevented && highlightText && (event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && (event.key === "ArrowDown" || event.key === "ArrowUp") && !event.nativeEvent.isComposing) {
                  event.preventDefault(); event.stopPropagation();
                  navigateHighlight(event.key === "ArrowDown" ? "next" : "previous");
                  return;
                }
                if (!event.defaultPrevented && event.key === "Enter" && !event.nativeEvent.isComposing && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey) {
                  event.preventDefault();
                  scrollRef.current?.focus({ preventScroll: true });
                }
              }}
              onChange={(event) =>
                onViewChange({
                  ...view,
                  highlightText: event.currentTarget.value,
                })
              }
              rightSection={
                <Group gap={2} wrap="nowrap">
                  {highlightText ? (
                    <ActionIcon
                      aria-label="Clear text highlight"
                      size="xs"
                      variant="subtle"
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => clearEditControl(highlightInput.current)}
                    >
                      <IconX size={12} />
                    </ActionIcon>
                  ) : null}
                  <FilterMatchButtons
                    scope="highlight"
                    caseSensitive={quick.caseSensitive}
                    regex={quick.regex}
                    caseShortcut={matchShortcut("highlight", "CaseSensitive")}
                    regexShortcut={matchShortcut("highlight", "Regex")}
                    onCaseChange={() =>
                      toggleMatch("highlight", "CaseSensitive")
                    }
                    onRegexChange={() => toggleMatch("highlight", "Regex")}
                  />
                </Group>
              }
              rightSectionWidth={highlightText ? 78 : 54}
              rightSectionPointerEvents="all"
            />
          </ResizableFilterField>
          <LevelFilter
            level={view.level}
            levels={view.levels}
            onChange={(levels) =>
              onViewChange({
                ...view,
                level: levels.length === 1 ? levels[0] : "all",
                levels,
              })
            }
          />
          <span className="toolbar-spacer" />
          <SegmentedControl
            className="viewer-mode-control"
            aria-label="Event view mode"
            size="xs"
            value={view.mode}
            onChange={(value) =>
              onViewChange({ ...view, mode: value as ViewConfig["mode"] })
            }
            data={[
              {
                value: "json",
                label: (
                  <span className="viewer-mode-label">
                    <IconBraces size={13} />
                    <span>JSON</span>
                  </span>
                ),
              },
              {
                value: "table",
                label: (
                  <span className="viewer-mode-label">
                    <IconTable size={13} />
                    <span>Table</span>
                  </span>
                ),
              },
              {
                value: "hybrid",
                label: (
                  <span className="viewer-mode-label">
                    <IconColumns3 size={13} />
                    <span>Hybrid</span>
                  </span>
                ),
              },
            ]}
          />
          <Tooltip label="Configure columns">
            <ActionIcon
              aria-label="Configure columns"
              variant="default"
              onClick={() => setColumnsOpened(true)}
            >
              <IconColumns3 size={16} />
            </ActionIcon>
          </Tooltip>
          <Tooltip label={view.wrap ? "Disable line wrapping" : "Wrap lines"}>
            <ActionIcon
              aria-label="Toggle line wrap"
              aria-pressed={view.wrap}
              variant={view.wrap ? "light" : "subtle"}
              onClick={() => onViewChange({ ...view, wrap: !view.wrap })}
            >
              <IconTextWrap size={16} />
            </ActionIcon>
          </Tooltip>
          <Tooltip
            label={expansion.all ? "Fold all messages" : "Unfold all messages"}
          >
            <ActionIcon
              aria-label={
                expansion.all ? "Fold all messages" : "Unfold all messages"
              }
              aria-pressed={expansion.all}
              variant={expansion.all ? "light" : "subtle"}
              onClick={() => {
                const next = !expansion.all;
                expansion.toggleAll();
                // Preview themes share JSON branches as well as row expansion.
                if (sharedJsonExpansion)
                  for (const row of allRows)
                    if (row.parsed.kind === "json")
                      sharedJsonExpansion.onChange(
                        row.event.id,
                        next
                          ? objectExpansionPaths(row.parsed.value!)
                          : new Set([""]),
                      );
              }}
              disabled={events.length === 0}
            >
              {expansion.all ? (
                <IconFold size={16} />
              ) : (
                <IconArrowsVertical size={16} />
              )}
            </ActionIcon>
          </Tooltip>
          <Menu position="bottom-end" withinPortal>
            <Menu.Target>
              <Button
                aria-label="Export loaded filtered events"
                size="xs"
                variant="default"
                loading={exporting}
                disabled={filtering || Boolean(localFiltered.error)}
                leftSection={<IconDownload size={14} />}
              >
                Export
              </Button>
            </Menu.Target>
            <Menu.Dropdown>
              <Menu.Label>
                {rows.length.toLocaleString()} loaded matching events
              </Menu.Label>
              <Menu.Item
                disabled={filtering || Boolean(localFiltered.error)}
                onClick={() => exportRows("jsonl")}
              >
                JSON Lines · full events
              </Menu.Item>
              <Menu.Item
                disabled={filtering || Boolean(localFiltered.error)}
                onClick={() => exportRows("json")}
              >
                JSON · full events
              </Menu.Item>
              <Menu.Item
                disabled={filtering || Boolean(localFiltered.error)}
                onClick={() => exportRows("csv")}
              >
                CSV · visible columns, formula-safe
              </Menu.Item>
            </Menu.Dropdown>
          </Menu>
          <Tooltip
            label={
              selection.opened ? "Hide event inspector" : "Show event inspector"
            }
          >
            <ActionIcon
              aria-label={
                selection.opened
                  ? "Hide event inspector"
                  : "Show event inspector"
              }
              aria-pressed={selection.opened}
              variant={selection.opened ? "light" : "default"}
              onClick={() => {
                if (selection.opened) closeInspector();
                else selection.toggle();
              }}
            >
              <IconLayoutSidebarRight size={16} />
            </ActionIcon>
          </Tooltip>
        </div>
        {notice && (
          <div className="viewer-notice" role="status">
            <span>{notice}</span>
            <button aria-label="Dismiss notice" onClick={() => setNotice("")}>
              <IconX size={12} />
            </button>
          </div>
        )}
        <div
          className="event-viewer-layout"
          onKeyDown={(event) => {
            if (columnMenu) {
              if (event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                columnMenu.origin?.focus({ preventScroll: true });
                setColumnMenu(null);
              }
              return;
            }
            if (
              event.key === "Escape" &&
              !event.defaultPrevented &&
              selection.opened
            ) {
              event.preventDefault();
              event.stopPropagation();
              closeInspector();
            }
          }}
        >
          <div
            className={`event-scroll-layout${view.wrap ? " viewer-wrap" : ""}`}
          >
            <div
              className="viewer-scroll"
              ref={setScrollElement}
              // Recent paging anchors rows explicitly; native anchoring would fight it.
              style={pagination?.direction === "older" ? { overflowAnchor: "none" } : undefined}
              onScroll={(event) => {
                const scroll = event.currentTarget;
                const lock = scrollLock.current;
                if (lock?.kind === "row" && lock.phase === "tracking") {
                  // At the top the first row lands just below the header;
                  // scrolled away, the row keeps where the viewer put it.
                  const header = scroll.querySelector<HTMLElement>(".log-table-header")?.getBoundingClientRect().height ?? 0;
                  const row = scroll.querySelector<HTMLElement>(`.virtual-event[data-event-id="${CSS.escape(lock.id)}"]`);
                  if (scroll.scrollTop <= 1) lock.offset = header;
                  else if (row) lock.offset = row.getBoundingClientRect().top - scroll.getBoundingClientRect().top;
                } else if (
                  (newestFirst
                    ? scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight <= 1
                    : scroll.scrollTop <= 1) &&
                  lock?.kind !== "bottom" &&
                  lock?.kind !== "top" &&
                  (userScroll.current.pointer || performance.now() - userScroll.current.inputAt < 1000)
                )
                  requestOlderPage();
                onScrollPositionChange?.(event.currentTarget);
              }}
              role="grid"
              aria-label="Log events"
              aria-rowcount={rows.length}
              aria-busy={loading || filtering || undefined}
              aria-multiselectable="true"
              aria-activedescendant={
                selection.index >= 0
                  ? `${viewerId}-event-${selection.index}`
                  : undefined
              }
              tabIndex={0}
              onPointerDownCapture={() => {
                releaseScrollLock();
                userScroll.current.pointer = true;
              }}
              onKeyDownCapture={() => {
                insertAnchor.current = null;
              }}
              onWheel={(event) => {
                releaseScrollLock();
                userScroll.current.inputAt = performance.now();
                const scroll = event.currentTarget;
                const atTop = scroll.scrollTop <= 1;
                const atBottom = scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight <= 2;
                if (newestFirst ? event.deltaY > 0 && atBottom : event.deltaY < 0 && atTop) requestOlderPage();
                if (!event.deltaY) return;
                // Scrolling toward the end with the newest event resumes
                // following once it is reached; any other scrolling pauses it.
                const end = newestEnd();
                if (!end || (end === "top") !== event.deltaY < 0) {
                  onPauseLiveFollow?.();
                  return;
                }
                for (let nested = event.target as HTMLElement | null; nested && nested !== scroll; nested = nested.parentElement) {
                  const room = event.deltaY > 0 ? nested.scrollHeight - nested.scrollTop - nested.clientHeight : nested.scrollTop;
                  if (room > 2 && /^(auto|scroll)$/.test(getComputedStyle(nested).overflowY)) return;
                }
                // This step reaching the end counts: arriving rows can move it.
                const distance = end === "top" ? scroll.scrollTop : scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight;
                if (distance - Math.abs(event.deltaY) <= 2) onResumeLiveFollow?.();
              }}
              onTouchMove={() => {
                userScroll.current.inputAt = performance.now();
                onPauseLiveFollow?.();
              }}
              onPointerDown={(event) => {
                const element = event.currentTarget;
                if (
                  event.target === element &&
                  event.clientX >=
                    element.getBoundingClientRect().left + element.clientWidth
                )
                  onPauseLiveFollow?.();
              }}
              onContextMenu={(event) => {
                const target = event.target as HTMLElement;
                if (
                  target.closest(
                    'input,textarea,select,[contenteditable="true"]',
                  )
                )
                  return;
                let row = target.closest<HTMLElement>("[data-event-id]");
                const keyboard = !row && Boolean(selection.selectedId);
                // The context menu key opens the current field's or row's menu.
                if (keyboard) {
                  const field =
                    fieldCursor &&
                    fieldLine(fieldCursor.id, fieldCursor.path)?.querySelector<HTMLButtonElement>(
                      ".json-field-actions",
                    );
                  if (field) {
                    event.preventDefault();
                    field.click();
                    return;
                  }
                  row = event.currentTarget.querySelector<HTMLElement>(
                    `.virtual-event[data-event-id="${CSS.escape(selection.selectedId!)}"]`,
                  );
                }
                const id = row?.dataset.eventId;
                if (!row || !id) return;
                event.preventDefault();
                // Snapshot before menu focus can collapse the native selection.
                // Reject selections from the inspector or spanning other rows.
                const textSelection = window.getSelection();
                const ranges = textSelection
                  ? Array.from(
                      { length: textSelection.rangeCount },
                      (_, index) => textSelection.getRangeAt(index),
                    )
                  : [];
                setContextSelectedText(
                  ranges.length > 0 &&
                    ranges.every(
                      (range) =>
                        row.contains(range.startContainer) &&
                        row.contains(range.endContainer),
                    )
                    ? textSelection!.toString()
                    : "",
                );
                if (id && !selectedEventIds.has(id)) selection.select(id);
                setContextEventId(id);
                setColumnMenu(null);
                keyboardMenu.current = keyboard;
                const box = row.getBoundingClientRect();
                setContextPosition(
                  keyboard
                    ? { x: box.left + 24, y: Math.min(box.bottom, box.top + 34) }
                    : { x: event.clientX, y: event.clientY },
                );
              }}
              onKeyDown={(event) => {
                if (event.defaultPrevented) return;
                releaseScrollLock();
                // New navigation supersedes a reveal still waiting for its row.
                revealToken.current++;
                const target = event.target as HTMLElement;
                if (
                  target.closest(
                    'input,textarea,select,[contenteditable="true"],[role="separator"]',
                  ) ||
                  (target.closest("button") &&
                    !target.closest(".inspect-cell,.expand-event,.json-field-actions"))
                )
                  return;
                // A closed field menu returns focus to its button.
                if (target.closest(".json-field-actions"))
                  scrollRef.current?.focus({ preventScroll: true });
                if (
                  ["ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight"].includes(event.key) &&
                  !event.ctrlKey &&
                  !event.metaKey &&
                  !event.altKey &&
                  !event.shiftKey &&
                  moveField(event.key)
                ) {
                  event.preventDefault();
                  onPauseLiveFollow?.();
                  return;
                }
                if ((event.key === "PageUp" || event.key === "PageDown") && !event.ctrlKey && !event.metaKey && !event.altKey) {
                  const scroll = scrollRef.current;
                  const list = scroll?.querySelector<HTMLElement>(".virtual-events");
                  if (!scroll || !list) return;
                  const header = scroll.querySelector<HTMLElement>(".log-table-header")?.getBoundingClientRect().height ?? 0;
                  const base = list.getBoundingClientRect().top - scroll.getBoundingClientRect().top + scroll.scrollTop;
                  const viewport = Math.max(1, scroll.clientHeight - header);
                  const offset = base - header;
                  const currentTop = Math.max(0, scroll.scrollTop - offset);
                  const maxTop = Math.max(0, scroll.scrollHeight - scroll.clientHeight - offset);
                  const destination = eventPageDestination(virtualizer.measurementsCache, selection.index, currentTop, viewport, maxTop, event.key === "PageUp" ? "up" : "down");
                  if (destination) {
                    event.preventDefault();
                    onPauseLiveFollow?.();
                    scroll.scrollTop = Math.max(0, destination.scrollTop + offset);
                    selection.select(rows[destination.index]!.original.event.id, { range: event.shiftKey });
                    // Following keeps its own position at the newest row.
                    if (event.shiftKey || !followAtNewest(destination.index))
                      settlePage(destination.index, event.key === "PageUp" ? "up" : "down");
                  }
                  // Fewer rows than a page toward the oldest end: the page reaches it.
                  if (
                    event.key === (newestFirst ? "PageDown" : "PageUp") &&
                    rows.length > 0 &&
                    (destination?.index ?? selection.index) === (newestFirst ? rows.length - 1 : 0)
                  ) {
                    event.preventDefault();
                    requestOlderFromKeyboard();
                  }
                  return;
                }
                if (
                  (event.key === "ArrowLeft" || event.key === "ArrowRight") &&
                  !event.ctrlKey &&
                  !event.metaKey &&
                  !event.altKey &&
                  !event.shiftKey
                ) {
                  const id =
                    target.closest<HTMLElement>(".virtual-event")?.dataset
                      .eventId ?? selection.selectedId;
                  if (!id) return;
                  event.preventDefault();
                  if (selection.selectedId !== id) selection.select(id);
                  if (
                    expansion.isExpanded(id) !==
                    (event.key === "ArrowRight")
                  ) {
                    onPauseLiveFollow?.();
                    toggleExpand(id);
                  }
                  return;
                }
                if ((event.ctrlKey || event.metaKey) && !event.altKey) {
                  if (!event.shiftKey && highlightText && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
                    event.preventDefault(); event.stopPropagation();
                    navigateHighlight(event.key === "ArrowDown" ? "next" : "previous");
                    return;
                  }
                  if (event.key.toLowerCase() === "a") {
                    event.preventDefault();
                    window.getSelection()?.removeAllRanges();
                    selection.selectAll();
                    return;
                  }
                  if (
                    event.key.toLowerCase() === "c" &&
                    selection.selectedIds.length > 0 &&
                    !window.getSelection()?.toString()
                  ) {
                    event.preventDefault();
                    void copySelected(event.shiftKey ? "rows" : "messages");
                    return;
                  }
                }
                if (
                  event.key === "PageUp" ||
                  event.key === "PageDown" ||
                  event.key === " "
                )
                  onPauseLiveFollow?.();
                const direction = (
                  {
                    ArrowDown: "next",
                    ArrowUp: "previous",
                    Home: "first",
                    End: "last",
                  } as const
                )[event.key as "ArrowDown" | "ArrowUp" | "Home" | "End"];
                if (direction) {
                  event.preventDefault();
                  onPauseLiveFollow?.();
                  const fromOldestEnd =
                    rows.length > 0 && selection.index === (newestFirst ? rows.length - 1 : 0);
                  const index = selection.move(direction, {
                    range: event.shiftKey,
                    additive:
                      event.shiftKey && (event.ctrlKey || event.metaKey),
                  });
                  if (index >= 0) revealIndex(index);
                  if (!event.shiftKey) followAtNewest(index);
                  // Home or Up on the first row asks for older Recent events
                  // (End or Down on the last row, newest first); elsewhere
                  // Home or End only moves to that row.
                  if (
                    fromOldestEnd &&
                    (direction === (newestFirst ? "last" : "first") ||
                      (direction === (newestFirst ? "next" : "previous") && !event.shiftKey))
                  )
                    requestOlderFromKeyboard();
                } else if (event.key === "Enter" && selection.selectedId) {
                  event.preventDefault();
                  selection.inspect(selection.selectedId);
                } else if (event.key === "Escape" && selection.opened) {
                  event.preventDefault();
                  event.stopPropagation();
                  selection.close();
                }
              }}
            >
              {rows.length === 0 ? (
                filtering ? (
                  <div className="viewer-empty" role="status">
                    <Text size="sm">Filtering loaded events…</Text>
                  </div>
                ) : loading ? (
                  <EventLoadingIndicator position="empty" />
                ) : (
                  <div className="viewer-empty">
                    <IconSearch size={32} stroke={1.2} />
                    <Text size="sm" fw={600}>
                      {events.length
                        ? "No loaded events match this filter"
                        : incomplete
                          ? "No matching events found yet"
                        : liveState === "streaming"
                          ? "Waiting for new events"
                          : liveState === "stopped"
                            ? "Live stopped"
                            : "Ready to investigate"}
                    </Text>
                    <Text size="xs" c="dimmed">
                      {events.length
                        ? "Clear the local search or choose another level."
                        : incomplete
                          ? "Scroll to continue searching older events."
                        : liveState === "streaming"
                          ? "New matching events appear here automatically."
                          : liveState === "stopped"
                            ? "Start Live again or run a query to load history."
                            : "Choose a log group and run a query to see events here."}
                    </Text>
                    {events.length > 0 && (
                      <Button
                        size="xs"
                        variant="light"
                        onClick={() =>
                          onViewChange({
                            ...view,
                            localSearch: "",
                            level: "all",
                            levels: undefined,
                          })
                        }
                      >
                        Clear local filters
                      </Button>
                    )}
                  </div>
                )
              ) : (
                <>
                  {view.mode !== "json" && (
                    <LogTableHeader
                      table={table}
                      hybrid={view.mode === "hybrid"}
                      columns={config}
                      drag={headerDrag}
                      resize={columnResize}
                      onChange={applyColumns}
                      onMenu={(target) => {
                        setContextPosition(null);
                        setColumnMenu(target);
                      }}
                    />
                  )}
                  {loadingOlder && !newestFirst && <EventLoadingIndicator position="older" />}
                  {loading && newestFirst && !pagination?.loadingOlder && (
                    <EventLoadingIndicator position="more" />
                  )}
                  <div
                    className="virtual-events"
                    style={{
                      height: virtualizer.getTotalSize(),
                      minWidth:
                        view.mode === "json"
                          ? undefined
                          : table.getTotalSize() +
                            (view.mode === "hybrid" ? 32 : 0),
                    }}
                  >
                    {visibleItems.map((virtualRow) => {
                      const tableRow = rows[virtualRow.index]!;
                      const row = tableRow.original;
                      const expanded = expansion.isExpanded(row.event.id);
                      const highlight = highlighting.results.get(row.event.id);
                      const overviewResult = overview.results.get(row.event.id);
                      // A row highlight already colors the whole row.
                      const rowColor =
                        overviewResult?.row.background ||
                        overviewResult?.row.foreground;
                      const marker =
                        overviewResult?.overview?.find(
                          (color) => color !== rowColor,
                        ) ??
                        (overviewResult?.quickMatch ? QUICK_HIGHLIGHT_COLOR : undefined);
                      const highlightPending =
                        highlighting.active &&
                        !highlight &&
                        !highlighting.error;
                      return (
                        <EventHighlightContext.Provider
                          key={tableRow.id}
                          value={highlight}
                        >
                          <div
                            className={`virtual-event ${view.mode === "json" ? "json-event-card" : "table-event"}${view.mode === "json" && marker ? " has-highlight-marker" : ""} level-${row.level}${selectedEventIds.has(row.event.id) ? " event-selected" : ""}`}
                            key={tableRow.id}
                            id={`${viewerId}-event-${virtualRow.index}`}
                            role="row"
                            aria-selected={selectedEventIds.has(row.event.id)}
                            data-event-id={row.event.id}
                            data-selected={selectedEventIds.has(row.event.id)}
                            data-current={selection.selectedId === row.event.id}
                            data-field-cursor={
                              fieldCursor?.id === row.event.id || undefined
                            }
                            data-highlighted={Boolean(
                              highlight?.row.background ||
                              highlight?.row.foreground,
                            )}
                            data-highlight-pending={highlightPending}
                            aria-busy={highlightPending || undefined}
                            onPointerDown={(event) => {
                              onPauseLiveFollow?.();
                              if (
                                event.button === 2 ||
                                event.ctrlKey ||
                                event.metaKey ||
                                event.shiftKey
                              )
                                event.preventDefault();
                            }}
                            onClick={(event) => {
                              const textSelection = window.getSelection();
                              if (
                                textSelection &&
                                !textSelection.isCollapsed &&
                                textSelection.containsNode(
                                  event.currentTarget,
                                  true,
                                )
                              )
                                return;
                              if (
                                !(event.target as HTMLElement).closest(
                                  "button:not(.inspect-cell),input,select,textarea,a",
                                )
                              ) {
                                selection.select(row.event.id, {
                                  additive: event.ctrlKey || event.metaKey,
                                  range: event.shiftKey,
                                });
                                scrollRef.current?.focus({
                                  preventScroll: true,
                                });
                              }
                            }}
                            onDoubleClick={(event) => {
                              if (
                                (event.target as HTMLElement).closest(
                                  "button:not(.inspect-cell),input,select,textarea,a",
                                )
                              )
                                return;
                              if (view.mode === "hybrid") {
                                if (
                                  (event.target as HTMLElement).closest(
                                    ".log-table-row",
                                  )
                                )
                                  toggleExpand(
                                    row.event.id,
                                    event.ctrlKey || event.metaKey,
                                  );
                              } else selection.inspect(row.event.id);
                            }}
                            data-index={virtualRow.index}
                            ref={measureRow}
                            style={
                              {
                                "--event-highlight-bg":
                                  highlight?.row.background,
                                "--event-highlight-fg":
                                  highlight?.row.foreground,
                                "--event-marker-color": marker,
                                position: "absolute",
                                top: virtualRow.start,
                                left: 0,
                                width: "100%",
                              } as CSSProperties
                            }
                          >
                            {view.mode === "json" ? (
                              <>
                                <div className="json-card-meta">
                                  <button
                                    type="button"
                                    className="event-action expand-event"
                                    aria-label={`${expanded ? "Collapse" : "Expand"} event details`}
                                    aria-expanded={expanded}
                                    onClick={(event) =>
                                      toggleExpand(
                                        row.event.id,
                                        event.ctrlKey || event.metaKey,
                                      )
                                    }
                                  >
                                    {expanded ? (
                                      <IconChevronDown size={13} />
                                    ) : (
                                      <IconChevronRight size={13} />
                                    )}
                                  </button>
                                  <Badge
                                    size="xs"
                                    color={levelColor[row.level]}
                                    variant="light"
                                  >
                                    {row.level}
                                  </Badge>
                                  <span className="event-timestamp">
                                    {timeLabel(
                                      row.event.timestamp,
                                      preferences.timezone,
                                    )}
                                  </span>
                                  <span className="event-source">
                                    {row.event.logStream}
                                  </span>
                                </div>
                                <div className="event-message-details">
                                  <MessageContent
                                    row={row}
                                    highlight={highlightText}
                                    expandRequest={jsonExpandRequest(row.event)}
                                    expansionState={messageExpansionState(
                                      row.event,
                                    )}
                                    onExpansionApplied={() =>
                                      appliedJsonExpansion(row.event)
                                    }
                                    compact={
                                      !structuredState(row.event).full &&
                                      !interactionState?.details.recursive?.has(
                                        row.event.id,
                                      )
                                    }
                                    onAddColumn={addColumn}
                                    onSetMessage={(path) =>
                                      setAsMessage(row.event, path)
                                    }
                                    onAddFilter={addFilter}
                                    onDeserialize={(path, encoding) =>
                                      deserialized.deserialize(
                                        row.event,
                                        path,
                                        encoding,
                                      )
                                    }
                                    decodedLabels={deserialized.labelsFor(
                                      row.event,
                                    )}
                                    deserializedPaths={deserialized.pathsFor(
                                      row.event,
                                    )}
                                  />
                                </div>
                              </>
                            ) : (
                              <>
                                <div
                                  className="log-table-row"
                                  role="presentation"
                                >
                                  {view.mode === "hybrid" && (
                                    <button
                                      className="hybrid-gutter expand-event"
                                      aria-label={`${expanded ? "Collapse" : "Expand"} event details`}
                                      aria-expanded={expanded}
                                      onClick={(event) =>
                                        toggleExpand(
                                          row.event.id,
                                          event.ctrlKey || event.metaKey,
                                        )
                                      }
                                    >
                                      {expanded ? (
                                        <IconChevronDown size={13} />
                                      ) : (
                                        <IconChevronRight size={13} />
                                      )}
                                    </button>
                                  )}
                                  {tableRow.getVisibleCells().map((cell) => (
                                    <div
                                      className={`log-cell ${pinClass(cell.column)}${columnPath(cell.column.id) === "@message" && marker ? " has-highlight-marker" : ""}`}
                                      role="cell"
                                      key={cell.id}
                                      style={{
                                        ...pinStyle(cell.column),
                                        ...(cell.column.getIsPinned() &&
                                        view.mode === "hybrid"
                                          ? {
                                              left:
                                                cell.column.getStart("left") +
                                                32,
                                            }
                                          : {}),
                                      }}
                                    >
                                      <div
                                        tabIndex={0}
                                        className="inspect-cell"
                                        aria-label={`Select event ${row.event.id}`}
                                        onFocus={() =>
                                          selection.select(row.event.id)
                                        }
                                      >
                                        {flexRender(
                                          cell.column.columnDef.cell,
                                          cell.getContext(),
                                        )}
                                      </div>
                                    </div>
                                  ))}
                                </div>
                                {view.mode === "hybrid" && expanded && (
                                  <JsonCursorContext.Provider
                                    value={
                                      fieldCursor?.id === row.event.id
                                        ? fieldCursor.path
                                        : null
                                    }
                                  >
                                  <ExpandedEventDetails
                                    eventId={row.event.id}
                                    autoFitRequest={
                                      fittedRequests.current.get(row.event) ===
                                      recursiveRequests.current.get(row.event)
                                        ? undefined
                                        : recursiveRequests.current.get(
                                            row.event,
                                          )
                                    }
                                    onAutoFitApplied={() => {
                                      const request =
                                        recursiveRequests.current.get(
                                          row.event,
                                        );
                                      if (request !== undefined)
                                        fittedRequests.current.set(
                                          row.event,
                                          request,
                                        );
                                    }}
                                    height={
                                      interactionState
                                        ? (interactionState.details.heights.get(
                                            row.event.id,
                                          ) ?? null)
                                        : undefined
                                    }
                                    initialHeight={detailHeights.current.get(
                                      row.event,
                                    )}
                                    onHeightChange={(height) => {
                                      if (interactionState) {
                                        interactionState.details.onHeightChange(
                                          row.event.id,
                                          height,
                                        );
                                        return;
                                      }
                                      if (height === undefined)
                                        detailHeights.current.delete(row.event);
                                      else
                                        detailHeights.current.set(
                                          row.event,
                                          height,
                                        );
                                    }}
                                    onResizeStart={() => {
                                      const request =
                                        recursiveRequests.current.get(
                                          row.event,
                                        );
                                      if (request !== undefined)
                                        fittedRequests.current.set(
                                          row.event,
                                          request,
                                        );
                                      onPauseLiveFollow?.();
                                    }}
                                  >
                                    <MessageContent
                                      row={row}
                                      highlight={highlightText}
                                      expandRequest={jsonExpandRequest(
                                        row.event,
                                      )}
                                      expansionState={messageExpansionState(
                                        row.event,
                                      )}
                                      onExpansionApplied={() =>
                                        appliedJsonExpansion(row.event)
                                      }
                                      compact={
                                        !structuredState(row.event).full &&
                                        !interactionState?.details.recursive?.has(
                                          row.event.id,
                                        )
                                      }
                                      onAddColumn={addColumn}
                                      onSetMessage={(path) =>
                                        setAsMessage(row.event, path)
                                      }
                                      onAddFilter={addFilter}
                                      onDeserialize={(path, encoding) =>
                                        deserialized.deserialize(
                                          row.event,
                                          path,
                                          encoding,
                                        )
                                      }
                                      decodedLabels={deserialized.labelsFor(
                                        row.event,
                                      )}
                                      deserializedPaths={deserialized.pathsFor(
                                        row.event,
                                      )}
                                    />
                                  </ExpandedEventDetails>
                                  </JsonCursorContext.Provider>
                                )}
                              </>
                            )}
                          </div>
                        </EventHighlightContext.Provider>
                      );
                    })}
                  </div>
                  {loadingOlder && newestFirst && <EventLoadingIndicator position="older" />}
                </>
              )}
              {loading && rows.length > 0 && !pagination?.loadingOlder && !newestFirst && (
                <EventLoadingIndicator position="more" />
              )}
            </div>
            <Menu
              withinPortal
              position="bottom-start"
              hideDetached={false}
              opened={contextPosition !== null}
              onChange={(opened) => {
                if (opened) return;
                setContextPosition(null);
                // A menu from the keyboard gives focus back to the rows.
                if (keyboardMenu.current)
                  requestAnimationFrame(() =>
                    scrollRef.current?.focus({ preventScroll: true }),
                  );
              }}
              returnFocus={false}
            >
              <Menu.Target>
                <span
                  aria-hidden="true"
                  style={{
                    position: "fixed",
                    left: contextPosition?.x ?? 0,
                    top: contextPosition?.y ?? 0,
                    width: 0,
                    height: 0,
                    pointerEvents: "none",
                  }}
                />
              </Menu.Target>
              <Menu.Dropdown>
                <Menu.Item
                  leftSection={<IconCopy size={14} />}
                  rightSection={<MenuShortcut shortcut="Control+C" />}
                  disabled={contextSelectedText.length === 0}
                  onClick={() => void copy(contextSelectedText)}
                >
                  Copy selected text
                </Menu.Item>
                <Menu.Item
                  leftSection={<IconCopy size={14} />}
                  disabled={
                    contextSelectedText.length > 0 ||
                    selection.selectedIds.length === 0 ||
                    filtering
                  }
                  rightSection={<MenuShortcut shortcut="Control+C" />}
                  onClick={() => void copySelected("messages")}
                >
                  Copy selected messages
                </Menu.Item>
                {view.mode !== "json" && (
                  <Menu.Item
                    leftSection={<IconCopy size={14} />}
                    disabled={
                      contextSelectedText.length > 0 ||
                      selection.selectedIds.length === 0 ||
                      filtering
                    }
                    rightSection={<MenuShortcut shortcut="Control+Shift+C" />}
                    onClick={() => void copySelected("rows")}
                  >
                    Copy selected rows
                  </Menu.Item>
                )}
                {onContext &&
                  (() => {
                    const event = allRows.find(
                      (row) => row.event.id === contextEventId,
                    )?.event;
                    return event ? (
                      <SurroundingContextMenu
                        event={event}
                        onContext={onContext}
                        onSelect={() => setContextPosition(null)}
                      />
                    ) : null;
                  })()}
              </Menu.Dropdown>
            </Menu>
            <ColumnHeaderMenu
              target={columnMenu}
              columns={config}
              onClose={() => setColumnMenu(null)}
              onChange={applyColumns}
            />
            <EventOverview
              rows={overviewRows}
              measurements={virtualizer.measurementsCache}
              totalSize={virtualizer.getTotalSize()}
              scrollRef={scrollRef}
              onNavigate={(index) => {
                onPauseLiveFollow?.();
                scrollLock.current = null;
                selection.select(rows[index]!.original.event.id);
                virtualizer.scrollToIndex(index, { align: "center" });
              }}
            />
          </div>
          <EventInspector
            opened={selection.opened}
            eventId={inspected?.event.id}
          >
            {!inspected && (
              <Text size="sm" c="dimmed">
                Select an event to inspect.
              </Text>
            )}
            <EventHighlightContext.Provider
              value={
                inspected
                  ? highlighting.results.get(inspected.event.id)
                  : undefined
              }
            >
              {inspected && (
                <>
                  <section className="inspector-information">
                    <div className="inspector-information-toolbar">
                      <button
                        type="button"
                        className="inspector-information-toggle"
                        aria-label={
                          view.inspectorInfoCollapsed
                            ? "Expand event information"
                            : "Collapse event information"
                        }
                        aria-expanded={!view.inspectorInfoCollapsed}
                        aria-controls={`${viewerId}-event-information`}
                        onClick={() =>
                          onViewChange({
                            ...view,
                            inspectorInfoCollapsed:
                              !view.inspectorInfoCollapsed,
                          })
                        }
                      >
                        {view.inspectorInfoCollapsed ? (
                          <IconChevronRight size={13} />
                        ) : (
                          <IconChevronDown size={13} />
                        )}
                        Event information
                      </button>
                      <Group gap={4}>
                        <ActionIcon
                          aria-label="Previous event"
                          variant="default"
                          disabled={inspectedIndex <= 0}
                          onClick={() => navigateTo(inspectedIndex - 1)}
                        >
                          <IconArrowLeft size={15} />
                        </ActionIcon>
                        <Text size="xs" c="dimmed">
                          {inspectedIndex >= 0
                            ? `${inspectedIndex + 1} of ${rows.length}`
                            : "Outside local filter"}
                        </Text>
                        <ActionIcon
                          aria-label="Next event"
                          variant="default"
                          disabled={
                            inspectedIndex < 0 ||
                            inspectedIndex >= rows.length - 1
                          }
                          onClick={() => navigateTo(inspectedIndex + 1)}
                        >
                          <IconArrowRight size={15} />
                        </ActionIcon>
                      </Group>
                    </div>
                    <div
                      className="inspector-information-details"
                      id={`${viewerId}-event-information`}
                      hidden={view.inspectorInfoCollapsed === true}
                    >
                      <Group gap="xs">
                        <Badge
                          color={levelColor[inspected.level]}
                          variant="light"
                        >
                          {inspected.level}
                        </Badge>
                        <Text size="xs" ff="monospace">
                          {timeLabel(
                            inspected.event.timestamp,
                            preferences.timezone,
                          )}
                        </Text>
                      </Group>
                      <div className="inspector-source">
                        <div>
                          <span>GROUP</span>
                          <code data-tooltip={inspected.event.logGroup}>
                            {inspected.event.logGroup}
                          </code>
                        </div>
                        <div>
                          <span>STREAM</span>
                          <code
                            data-tooltip={
                              inspected.event.logStream || "Not provided"
                            }
                          >
                            {inspected.event.logStream || "Not provided"}
                          </code>
                        </div>
                        <div>
                          <span>EVENT</span>
                          <code data-tooltip={inspected.event.id}>
                            {inspected.event.id}
                          </code>
                        </div>
                        {inspected.event.ingestionTime !== undefined && (
                          <div>
                            <span>INGESTED</span>
                            <code>
                              {timeLabel(
                                inspected.event.ingestionTime,
                                preferences.timezone,
                              )}
                            </code>
                          </div>
                        )}
                      </div>
                    </div>
                  </section>
                  <Group className="inspector-tools" justify="space-between">
                    <SegmentedControl
                      size="xs"
                      value={inspectorMode}
                      onChange={setInspectorMode}
                      data={[
                        { value: "structured", label: "Structured" },
                        { value: "raw", label: "Raw message" },
                      ]}
                    />
                    <Group gap={4}>
                      <div
                        className="inspector-message-actions"
                        ref={setInspectorActionsTarget}
                      />
                      <Menu withinPortal>
                        <Menu.Target>
                          <ActionIcon
                            size={28}
                            variant="subtle"
                            aria-label="Copy"
                            data-tooltip="Copy event message or metadata"
                          >
                            {copied ? (
                              <IconCheck size={13} />
                            ) : (
                              <IconCopy size={13} />
                            )}
                          </ActionIcon>
                        </Menu.Target>
                        <Menu.Dropdown>
                          <Menu.Item
                            onClick={() => copy(inspected.event.message)}
                          >
                            Raw message
                          </Menu.Item>
                          <Menu.Item
                            disabled={inspected.parsed.kind !== "json"}
                            onClick={() =>
                              copy(
                                JSON.stringify(inspected.parsed.value, null, 2),
                              )
                            }
                          >
                            Formatted JSON message
                          </Menu.Item>
                          <Menu.Item
                            onClick={() =>
                              copy(JSON.stringify(inspected.event, null, 2))
                            }
                          >
                            Event with metadata
                          </Menu.Item>
                        </Menu.Dropdown>
                      </Menu>
                    </Group>
                  </Group>
                  <InspectorMessage
                    eventId={inspected.event.id}
                    className={
                      (view.inspectorWrap ?? true)
                        ? "inspector-wrap"
                        : undefined
                    }
                    style={{ fontSize: preferences.fontSize }}
                  >
                    {inspectorMode === "structured" ? (
                      <MessageContent
                        row={inspected}
                        highlight={highlightText}
                        onCopyValue={(text) => void copy(text)}
                        onAddColumn={addColumn}
                        onSetMessage={(path) =>
                          setAsMessage(inspected.event, path)
                        }
                        onDeserialize={(path, encoding) =>
                          deserialized.deserialize(
                            inspected.event,
                            path,
                            encoding,
                          )
                        }
                        decodedLabels={deserialized.labelsFor(inspected.event)}
                        deserializedPaths={deserialized.pathsFor(
                          inspected.event,
                        )}
                        onAddFilter={addFilter}
                        controls
                        defaultExpanded={view.inspectorExpanded}
                        onToggleAll={(expanded) =>
                          onViewChange({ ...view, inspectorExpanded: expanded })
                        }
                        renderActions={(actions) =>
                          inspectorActionsTarget
                            ? createPortal(actions, inspectorActionsTarget)
                            : null
                        }
                        lineWrap={{
                          enabled: view.inspectorWrap ?? true,
                          onToggle: () =>
                            onViewChange({
                              ...view,
                              inspectorWrap: !(view.inspectorWrap ?? true),
                            }),
                        }}
                        autoExpandMatches={
                          preferences.autoExpandFilterMatches !== false
                        }
                        key={inspected.event.id}
                      />
                    ) : (
                      <MessageContent
                        row={{ ...inspected, parsed: { kind: "text" } }}
                        controls
                        defaultExpanded={view.inspectorExpanded}
                        onToggleAll={(expanded) =>
                          onViewChange({ ...view, inspectorExpanded: expanded })
                        }
                        renderActions={(actions) =>
                          inspectorActionsTarget
                            ? createPortal(actions, inspectorActionsTarget)
                            : null
                        }
                        lineWrap={{
                          enabled: view.inspectorWrap ?? true,
                          onToggle: () =>
                            onViewChange({
                              ...view,
                              inspectorWrap: !(view.inspectorWrap ?? true),
                            }),
                        }}
                        highlight={highlightText}
                      />
                    )}
                  </InspectorMessage>
                  {notice && (
                    <Text size="xs" c="cyan" mt="xs" role="status">
                      {notice}
                    </Text>
                  )}
                </>
              )}
            </EventHighlightContext.Provider>
          </EventInspector>
        </div>
        {(localFiltered.error || highlighting.error || overview.error) && (
          <Text size="xs" c="orange" role="status">
            {localFiltered.error || highlighting.error || overview.error}
          </Text>
        )}
        {renderStatus?.(rows.length)}

        <ColumnsDialog
          opened={columnsOpened}
          onClose={() => setColumnsOpened(false)}
          columns={config}
          onChange={applyColumns}
          paths={paths}
          onAdd={addColumn}
          wrap={view.wrap}
          onWrapChange={(wrap) => onViewChange({ ...view, wrap })}
          notice={notice}
        />
      </div>
    </QuickHighlightContext.Provider>
  );
}

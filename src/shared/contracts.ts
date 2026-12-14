export type DataMode = "offline" | "aws" | "gcp";
export interface Connection {
  enabled?: boolean;
  id: string;
  name: string;
  profile: string;
  region: string;
  mode: DataMode;
  gcpIdentity?: GcpIdentity;
}
export interface LogGroup {
  name: string;
  arn?: string;
  storedBytes?: number;
  retentionDays?: number;
  logClass?: string;
}
export interface LogStream {
  name: string;
  lastEventTime?: number;
}
export interface Page<T> {
  items: T[];
  cursor?: string;
}
export interface GcpProject {
  id: string;
  name: string;
}
export interface GcpLog {
  name: string;
  label: string;
}
export interface GcpSource {
  name: string;
  label: string;
  kind: "function" | "kubernetes";
  project: string;
  region: string;
  cluster?: string;
  namespace?: string;
  container?: string;
  workloads?: string[];
  generation?: "v1" | "v2";
  service?: string;
}
export interface GcpContext {
  name: string;
  cluster: string;
  location: string;
}
export interface GcpSourcePage extends Page<GcpSource> {
  warnings?: string[];
}
export interface GcpConfiguration {
  name: string;
  active: boolean;
  account?: string;
  project?: string;
  quotaProject?: string;
}
export interface GcpProfiles {
  configurations: GcpConfiguration[];
  accounts: string[];
}
export interface GcpIdentity {
  configuration: string;
  account: string;
  quotaProject?: string;
}
export type GcpLogSource = {
  kind: "function" | "kubernetes";
  project: string;
  region: string;
  functionName?: string;
  generation?: "v1" | "v2";
  service?: string;
  cluster?: string;
  namespace?: string;
  container?: string;
};
export interface LogSource {
  connectionId?: string;
  logGroup: string;
  logStreams?: string[];
  gcp?: GcpLogSource;
}
export interface LogEvent {
  connectionId?: string;
  id: string;
  timestamp: number;
  timestampSubMillis?: number;
  ingestionTime?: number;
  message: string;
  logGroup: string;
  logStream: string;
  severity?: string;
  gcpSource?: GcpLogSource;
}
export interface QueryRequest {
  requestId: string;
  connection: Connection;
  connections?: Connection[];
  sources: LogSource[];
  startTime: number;
  endTime: number;
  kind: "events";
  filterPattern: string;
  gcpFilterPattern?: string;
  gcpLocalFilter?: { kind: "plain" | "aws-json"; value: string };
  query: string;
  limit: number;
  direction?: "older";
  cursor?: string;
  /** Live only: load up to `limit` events missed since `from`. */
  catchUp?: { from: number; limit: number };
}
export interface QueryStats {
  recordsMatched?: number;
  recordsScanned?: number;
  bytesScanned?: number;
  elapsedMs?: number;
}
export type LiveState = "connecting" | "streaming" | "stopped";
/** A source connection that stopped while the rest of a Live view continues. */
export interface LiveFailure {
  connectionId: string;
  name: string;
  error: string;
}
/** Progress of loading the events a resumed Live view missed. */
export interface LiveCatchUp {
  state: "loading" | "complete" | "error";
  error?: string;
}
export interface QueryUpdate {
  requestId: string;
  state: "queued" | "running" | "complete" | "cancelled" | "error";
  events?: LogEvent[];
  replace?: boolean;
  cursor?: string;
  /** Inclusive upper timestamp bound for unread events, when known. */
  cursorUpperBound?: number;
  incomplete?: boolean;
  stats?: QueryStats;
  error?: string;
  sampled?: boolean;
  truncated?: boolean;
  liveState?: LiveState;
  liveFailures?: LiveFailure[];
  /** Nth identical event, for events that Live and history may both deliver. */
  occurrences?: number[];
  catchUp?: LiveCatchUp;
}
export type ViewMode = "hybrid" | "table" | "json";
export interface ColumnConfig {
  path: string;
  width: number;
  format?: "auto" | "json" | "bytes" | "milliseconds" | "datetime";
  pinned?: boolean;
  hidden?: boolean;
  /** Neighbors of a pinned column before it was pinned, to unpin it there. */
  home?: { left?: string; right?: string };
}
/** Where an added column goes among the unpinned columns. */
export type NewColumnPosition =
  "first" | "before-message" | "after-message" | "last";
export interface ViewConfig {
  inspectorWrap?: boolean;
  inspectorExpanded?: boolean;
  highlightText?: string;
  highlightRegex?: boolean;
  highlightCaseSensitive?: boolean;
  localSearchWidth?: number;
  highlightTextWidth?: number;
  inspectorInfoCollapsed?: boolean;
  mode: ViewMode;
  columns: ColumnConfig[];
  localSearch: string;
  localSearchRegex?: boolean;
  localSearchCaseSensitive?: boolean;
  level: string;
  levels?: string[];
  /** Source badge keys (`sourceBadgeKey`) whose events the view hides locally. */
  hiddenSources?: string[];
  wrap: boolean;
  sort?: { path: string; desc: boolean };
}
export interface LogTab {
  id: string;
  closedAt?: number;
  pinned?: boolean;
  preview?: boolean;
  /** Favorite this view was opened from or saved to. */
  favoriteId?: string;
  title: string;
  customTitle?: string;
  connectionId: string;
  sources: LogSource[];
  kind: "events" | "insights";
  filterPattern: string;
  filterMode?: "plain" | "pattern" | "aws-pattern" | "gcp-pattern" | "unified" | "auto";
  gcpLogType?: "all" | "audit" | "execution";
  query: string;
  timePreset: string;
  customStart?: string;
  customEnd?: string;
  view: ViewConfig;
}

export interface Pane {
  id: string;
  tabId: string | null;
}
export type SplitAxis = "horizontal" | "vertical";
export type SplitEdge = "left" | "right" | "top" | "bottom";
export type PaneLayout =
  | { type: "leaf"; paneId: string }
  | {
      type: "split";
      axis: SplitAxis;
      ratio: number;
      first: PaneLayout;
      second: PaneLayout;
    };
export interface SplitTab {
  id: string;
  favoriteId?: string;
  pinned?: boolean;
  title?: string;
  panes: Pane[];
  layout: PaneLayout;
  activePaneId: string;
}
export interface SavedQuery {
  id: string;
  name: string;
  kind: "events" | "insights";
  text: string;
  filterMode?: "plain" | "pattern" | "aws-pattern" | "gcp-pattern" | "unified" | "auto";
}
export interface Favorite {
  connectionId: string;
  logGroup: string;
  logStream?: string;
}

/** An independent, configuration-only snapshot of one normal or combined tab. */
export interface ViewFavorite {
  id: string;
  title: string;
  tabs: LogTab[];
  connections: Connection[];
  split?: SplitTab;
  timezone: "local" | "utc";
}
export interface VisualizationPreset {
  id: string;
  name: string;
  logGroup?: string;
  view: ViewConfig;
}
export interface RelativeTimeTemplate {
  id: string;
  label: string;
  duration: number;
  unit: "m" | "h" | "d" | "w";
}
export interface Preferences {
  gcpProjectId?: string;
  gcpConfiguration?: string;
  gcpAccount?: string;
  settingsDetached?: boolean;
  relativeTimeTemplates?: {
    quick: RelativeTimeTemplate[];
    dropdown: RelativeTimeTemplate[];
  };
  profileVisibility?: Record<string, boolean>;
  highlightProfiles?: import("./highlights").HighlightProfile[];
  theme: "dark" | "light";
  density: "compact" | "comfortable";
  tabBarLayout: "scroll" | "wrap";
  pinnedTabsSeparateRow?: boolean;
  closedTabHistoryDays?: number;
  recentSearchesLimit?: number;
  /** Minutes without input before Live sleeps; 0 keeps it on. */
  liveSleepBackgroundMinutes?: number;
  liveSleepIdleMinutes?: number;
  sourceDetailsHeight?: number;
  fontSize: number;
  maxEvents: number;
  timezone: "local" | "utc";
  highlightText: string;
  /** Highlight text color of each theme. */
  highlightTextColors?: import("./quick-highlight").HighlightTextColors;
  autoExpandFilterMatches?: boolean;
  /** Up and Down move through the JSON fields of unfolded Hybrid rows. */
  hybridFieldNavigation?: boolean;
  /** Time order of views without a column sort; Live always uses it. */
  timeOrder?: "oldest" | "newest";
  newColumnPosition?: NewColumnPosition;
  /** Source name formats for badges and the Source column. */
  sourceNameFormats?: import("./display-rules").SourceNameFormats;
  /** Paths checked first for the Message column. */
  messageRules?: import("./display-rules").MessageRule[];
  shortcuts: Record<string, string>;
}
export interface Workspace {
  version: 1;
  name: string;
  connections: Connection[];
  tabs: LogTab[];
  splitTabs?: SplitTab[];
  tabOrder?: string[];
  activeTabId?: string | null;
  activeConnectionId?: string;
  closedTabs: LogTab[];
  panes: Pane[];
  layout?: PaneLayout;
  activePaneId: string;
  sidebarWidth: number;
  sidebarVisible: boolean;
  splitSizes?: { horizontal: number; vertical: number };
  favorites: ViewFavorite[];
  recents: Favorite[];
  savedQueries: SavedQuery[];
  history: SavedQuery[];
  presets: VisualizationPreset[];
  preferences: Preferences;
}
export interface EnvironmentInfo {
  version: string;
  platform: string;
  packaged: boolean;
  awsEnabled: boolean;
  canEnableAws?: boolean;
  /** Offline fixtures exist only in development and verification builds. */
  fixtures?: boolean;
}
export interface WorkspaceLoad {
  workspace: unknown | null;
  warning?: string;
}
export interface ExplorerApi {
  gcpProfiles(): Promise<GcpProfiles>;
  gcpSignIn(): Promise<void>;
  /** Cancels a running Google Cloud sign-in. */
  gcpCancelSignIn(): Promise<void>;
  gcpInstallCli(): Promise<void>;
  gcpProjects(
    identity: GcpIdentity,
    cursor?: string,
  ): Promise<Page<GcpProject>>;
  gcpLogs(
    identity: GcpIdentity,
    project: string,
    cursor?: string,
  ): Promise<Page<GcpLog>>;
  gcpFunctions(
    identity: GcpIdentity,
    project: string,
    generation: "v1" | "v2",
    cursor?: string,
  ): Promise<GcpSourcePage>;
  gcpContexts(identity: GcpIdentity, project: string): Promise<GcpContext[]>;
  gcpClusters(
    identity: GcpIdentity,
    project: string,
  ): Promise<Array<{ cluster: string; location: string }>>;
  gcpWorkloads(
    identity: GcpIdentity,
    project: string,
    context: string,
  ): Promise<GcpSourcePage>;
  /** Drops cached Google Cloud discovery results before an explicit refresh. */
  gcpRefresh(): Promise<void>;
  windowAction(action: import("./window-chrome").WindowAction): Promise<void>;
  setWindowTheme(theme: "light" | "dark"): Promise<void>;
  environment(): Promise<EnvironmentInfo>;
  enableAws(enabled: boolean): Promise<EnvironmentInfo>;
  profiles(): Promise<string[]>;
  listGroups(
    connection: Connection,
    prefix: string,
    cursor?: string,
    fresh?: boolean,
  ): Promise<Page<LogGroup>>;
  listStreams(
    connection: Connection,
    logGroup: string,
    prefix: string,
    cursor?: string,
    fresh?: boolean,
  ): Promise<Page<LogStream>>;
  query(request: QueryRequest): Promise<void>;
  live(request: QueryRequest): Promise<void>;
  cancel(requestId: string): Promise<void>;
  onUpdate(listener: (update: QueryUpdate) => void): () => void;
  /** The version of a local build that waits for the app to close. */
  pendingUpdate(): Promise<string | null>;
  onPendingUpdate(listener: (version: string | null) => void): () => void;
  /** Closes the app so that the waiting build replaces and restarts it. */
  installUpdate(): Promise<void>;
  /** The user used the window's caption buttons or border. */
  onWindowPress(listener: () => void): () => void;
  onBeforeClose(listener: () => Promise<void>): () => void;
  loadWorkspace(): Promise<WorkspaceLoad>;
  saveWorkspace(workspace: Workspace): Promise<void>;
  exportData(
    content: string,
    extension: "json" | "csv" | "jsonl",
  ): Promise<boolean>;
  copy(text: string): Promise<void>;
  /** The clipboard text, for Paste in the edit menu. */
  pasteText(): Promise<string>;
}
declare global {
  interface Window {
    explorer: ExplorerApi;
  }
}

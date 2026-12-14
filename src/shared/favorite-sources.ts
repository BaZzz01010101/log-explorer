/** The sources of a saved view as editable text, one source per line. */
import type { Connection, LogSource, LogTab } from "./contracts";

const MAX_SOURCES = 50;
const LOG_GROUP = /^[\w\-/.#]{1,512}$/;
const GOOGLE_CLOUD = "Google Cloud: ";

/** One line of text and the part of a source it stands for. */
interface SourceLine {
  text: string;
  source: LogSource;
}

function googleCloudLine(source: LogSource): string {
  const gcp = source.gcp!;
  const name =
    gcp.kind === "function"
      ? gcp.functionName
      : [gcp.cluster, gcp.namespace, gcp.container].filter(Boolean).join(" / ");
  return (
    GOOGLE_CLOUD + [gcp.project, gcp.region, name].filter(Boolean).join(" / ")
  );
}

function sourceLines(sources: LogSource[]): SourceLine[] {
  return sources.flatMap((source): SourceLine[] =>
    source.gcp
      ? [{ text: googleCloudLine(source), source }]
      : source.logStreams?.length
        ? source.logStreams.map((stream) => ({
            text: `${source.logGroup} | ${stream}`,
            source: { ...source, logStreams: [stream] },
          }))
        : [{ text: source.logGroup, source }],
  );
}

/** A log group per line, or a log group and one of its streams. */
export function sourcesText(sources: LogSource[]): string {
  return sourceLines(sources)
    .map((line) => line.text)
    .join("\n");
}

/**
 * Reads edited source text. Unchanged lines keep their source with its
 * connection; new lines are AWS log groups of the view's AWS connection.
 */
export function parseSourcesText(
  text: string,
  tab: Pick<LogTab, "sources" | "connectionId">,
  connections: readonly Connection[],
): { sources: LogSource[] } | { error: string } {
  const unused = sourceLines(tab.sources);
  const aws = tab.sources.find((source) => !source.gcp);
  const tabMode = connections.find(
    (connection) => connection.id === tab.connectionId,
  )?.mode;
  const parts: LogSource[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const kept = unused.findIndex((item) => item.text === line);
    if (kept >= 0) {
      parts.push(unused.splice(kept, 1)[0]!.source);
      continue;
    }
    if (line.startsWith(GOOGLE_CLOUD.trim()))
      return { error: "Google Cloud sources can be kept or removed here." };
    const separator = line.indexOf("|");
    const logGroup = (separator < 0 ? line : line.slice(0, separator)).trim();
    const stream = separator < 0 ? "" : line.slice(separator + 1).trim();
    if (!LOG_GROUP.test(logGroup))
      return {
        error: `${logGroup || "An empty name"} is not a log group name.`,
      };
    if (!aws && tabMode === "gcp")
      return { error: "This view has no AWS connection for log groups." };
    parts.push({
      ...(aws?.connectionId ? { connectionId: aws.connectionId } : {}),
      logGroup,
      ...(stream ? { logStreams: [stream] } : {}),
    });
  }
  // Lines of one log group make one source; a line without a stream reads all.
  const sources: LogSource[] = [];
  const byKey = new Map<string, LogSource>();
  for (const part of parts) {
    const key = JSON.stringify(
      part.gcp ? part.gcp : [part.connectionId ?? "", part.logGroup],
    );
    const known = byKey.get(key);
    if (!known) {
      const copy = { ...part };
      byKey.set(key, copy);
      sources.push(copy);
    } else if (!part.gcp && known.logStreams && part.logStreams) {
      known.logStreams = [
        ...new Set([...known.logStreams, ...part.logStreams]),
      ];
    } else if (!part.gcp) delete known.logStreams;
  }
  if (!sources.length) return { error: "Add at least one source." };
  if (sources.length > MAX_SOURCES)
    return { error: `A view reads up to ${MAX_SOURCES} sources.` };
  return { sources };
}

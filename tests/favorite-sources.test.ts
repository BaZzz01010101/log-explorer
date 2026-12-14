import { expect, it } from "vitest";
import type { Connection, LogSource } from "../src/shared/contracts";
import { parseSourcesText, sourcesText } from "../src/shared/favorite-sources";

const connections: Connection[] = [
  { id: "aws", name: "AWS", profile: "dev", region: "eu-west-1", mode: "aws" },
  {
    id: "other",
    name: "Other",
    profile: "ops",
    region: "us-east-1",
    mode: "aws",
  },
  { id: "gcp", name: "GCP", profile: "", region: "", mode: "gcp" },
];
const gcp: LogSource = {
  connectionId: "gcp",
  logGroup: "projects/shop/logs/run",
  gcp: {
    kind: "function",
    project: "shop",
    region: "europe-west1",
    functionName: "checkout",
  },
};
const sources: LogSource[] = [
  { logGroup: "/aws/lambda/orders" },
  {
    connectionId: "other",
    logGroup: "/aws/lambda/media",
    logStreams: ["a", "b"],
  },
  gcp,
];

it("lists a source per line and a stream per line", () => {
  expect(sourcesText(sources)).toBe(
    [
      "/aws/lambda/orders",
      "/aws/lambda/media | a",
      "/aws/lambda/media | b",
      "Google Cloud: shop / europe-west1 / checkout",
    ].join("\n"),
  );
});

it("keeps unchanged lines with their connection and adds AWS log groups", () => {
  const text =
    sourcesText(sources).replace("/aws/lambda/media | b\n", "") +
    "\n\n /aws/ecs/billing | web \n";
  expect(
    parseSourcesText(text, { sources, connectionId: "aws" }, connections),
  ).toEqual({
    sources: [
      { logGroup: "/aws/lambda/orders" },
      {
        connectionId: "other",
        logGroup: "/aws/lambda/media",
        logStreams: ["a"],
      },
      gcp,
      { logGroup: "/aws/ecs/billing", logStreams: ["web"] },
    ],
  });
});

it("merges lines of one log group, where a line without a stream reads all", () => {
  const tab = { sources: [], connectionId: "aws" };
  expect(parseSourcesText("/g | a\n/g | b", tab, connections)).toEqual({
    sources: [{ logGroup: "/g", logStreams: ["a", "b"] }],
  });
  expect(parseSourcesText("/g | a\n/g", tab, connections)).toEqual({
    sources: [{ logGroup: "/g" }],
  });
});

it("rejects invalid, changed Google Cloud and empty sources", () => {
  const tab = { sources, connectionId: "aws" };
  expect(parseSourcesText("bad name!", tab, connections)).toEqual({
    error: "bad name! is not a log group name.",
  });
  expect(
    parseSourcesText("Google Cloud: shop / x", tab, connections),
  ).toHaveProperty("error");
  expect(parseSourcesText(" \n", tab, connections)).toEqual({
    error: "Add at least one source.",
  });
  expect(
    parseSourcesText(
      "/aws/x",
      { sources: [gcp], connectionId: "gcp" },
      connections,
    ),
  ).toEqual({ error: "This view has no AWS connection for log groups." });
});

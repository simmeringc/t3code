// oxlint-disable-next-line effecttsgo/node-builtin-import -- Markdown links use POSIX paths on every host.
import * as NodePath from "node:path";
import type { PlanDocumentStatus, PlanDocumentSummary, PlanSliceItem } from "@t3tools/contracts";

function plain(text: string) {
  return text.replace(/\*\*|__|`/g, "").trim();
}

function title(text: string) {
  return plain(text).slice(0, 256).toWellFormed();
}

export function normalizePlanStatus(value: string): PlanDocumentStatus {
  const token = plain(value)
    .toLowerCase()
    .replace(/^\[/, "")
    .split(/[\](·—–]| - /, 1)[0]
    ?.trim();
  switch (token) {
    case "draft":
      return "draft";
    case "approved":
    case "locked":
      return "approved";
    case "active":
    case "in progress":
      return "in_progress";
    case "blocked":
      return "blocked";
    case "done":
    case "completed":
    case "verified":
    case "implemented":
    case "merged":
      return "done";
    case "parked":
    case "deferred":
      return "parked";
    default:
      return "unknown";
  }
}

function badge(text: string) {
  for (const match of text.matchAll(/\[([^[\]]+)\]|`([^`]+)`|\*\*([^*]+)\*\*/g)) {
    const status = normalizePlanStatus(match[1] ?? match[2] ?? match[3] ?? "");
    if (status !== "unknown") return status;
  }
  return /[·—–]/.test(text) ? normalizePlanStatus(text.split(/[·—–]/).at(-1) ?? "") : "unknown";
}

function markdownLines(markdown: string) {
  const lines: string[] = [];
  let fence: string | undefined;
  for (const line of markdown.split(/\r?\n/)) {
    const marker = /^\s*(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence) {
      if (marker?.[1]?.startsWith(fence) && !marker[2]?.trim()) fence = undefined;
    } else if (marker) {
      fence = marker[1];
      lines.push("");
    } else {
      lines.push(line.trim());
    }
  }
  return lines;
}

function planLink(index: string, href: string) {
  let path: string;
  try {
    path = decodeURIComponent(href.split("#", 1)[0] ?? "");
  } catch {
    return;
  }
  if (!/\.md$/i.test(path) || /[:\\?\0]/.test(path) || NodePath.posix.isAbsolute(path)) return;
  const normalized = NodePath.posix.normalize(path);
  if (normalized.startsWith("../") || /(^|\/)(archive|templates)\//i.test(normalized)) return;
  const result = NodePath.posix.join(NodePath.posix.dirname(index), normalized);
  return result === index ? undefined : result;
}

function indexLinks(lines: readonly string[], index: string) {
  const links = new Map<string, PlanDocumentStatus>();
  let statusColumn = -1;
  for (const [i, line] of lines.entries()) {
    if (!line.includes("|")) statusColumn = -1;
    else if (isTableDivider(lines[i + 1])) {
      statusColumn = cells(line).findIndex((cell) => plain(cell).toLowerCase() === "status");
    }
    const rowStatus =
      statusColumn < 0 ? "unknown" : normalizePlanStatus(cells(line)[statusColumn] ?? "");
    for (const match of line.matchAll(/(?<!!)\[([^[\]]*)\]\(([^()]*)\)/g)) {
      const path = planLink(index, match[2]?.trim() ?? "");
      if (!path || (links.has(path) && links.get(path) !== "unknown")) continue;
      const suffix =
        line
          .slice(match.index + match[0].length, match.index + match[0].length + 256)
          .replace(/^\*\*/, "")
          .split("](", 1)[0] ?? "";
      const status = rowStatus === "unknown" ? badge(suffix) : rowStatus;
      links.set(path, status);
      if (links.size >= 32) return links;
    }
  }
  return links;
}

function cells(line: string) {
  return line
    .replace(/^\||\|$/g, "")
    .split(/(?<!\\)\|/)
    .map((cell) => cell.trim());
}

function isTableDivider(line: string | undefined) {
  return (
    line !== undefined && line.includes("|") && cells(line).every((cell) => /^:?-+:?$/.test(cell))
  );
}

function tableSlices(lines: readonly string[]) {
  const slices: PlanSliceItem[] = [];
  for (let i = 0; i < lines.length - 1; i++) {
    const line = lines[i] ?? "";
    if (!line.includes("|")) continue;
    const header = cells(line).map((cell) => plain(cell).toLowerCase());
    const label = header.findIndex((cell) => /^(slice|workstream)(?:\s+&\s+status)?$/.test(cell));
    if (label < 0 || !isTableDivider(lines[i + 1])) continue;
    const column = header.indexOf("status");
    const hasStatus = column >= 0 || Boolean(header[label]?.includes("status"));
    const rows = [];
    i += 2;
    while (lines[i]?.includes("|")) {
      const row = cells(lines[i++] ?? "");
      const name = row[label];
      if (!name) continue;
      const status = !hasStatus
        ? "unknown"
        : column >= 0
          ? normalizePlanStatus(row[column] ?? "")
          : badge(name);
      rows.push({ title: title(name), status });
    }
    for (const row of rows) {
      slices.push({
        id: `slice-${slices.length + 1}`,
        ...row,
        done: hasStatus ? row.status === "done" : null,
      });
    }
    i--;
  }
  return slices;
}

export function parsePlanMarkdown(markdown: string, relativePath: string, revisionMtimeMs: number) {
  const lines = markdownLines(markdown);
  const heading = lines
    .find((line) => /^#\s+/.test(line))
    ?.slice(1)
    .trim();
  const metadata = lines
    .map((line) => plain(line).replace(/^[-+*]\s+/, ""))
    .find((line) => /^status\s*:/i.test(line));
  const tasks: PlanSliceItem[] = [];
  for (const line of lines) {
    const task = /^(?:[-+*]|\d+\.)\s+\[([ xX])\](?:\s+|$)(.*)/.exec(line);
    if (!task) continue;
    const done = task[1] !== " ";
    tasks.push({
      id: `task-${tasks.length + 1}`,
      title: title(task[2] ?? ""),
      status: done ? "done" : "unknown",
      done,
    });
  }
  const slices = tasks.length ? tasks : tableSlices(lines);
  const measurable = slices.length > 0 && slices.every((slice) => slice.done !== null);
  const filename = NodePath.posix.basename(relativePath).replace(/\.md$/i, "");
  const summary: PlanDocumentSummary = {
    id: relativePath,
    relativePath,
    revisionMtimeMs,
    title: title(heading || filename.replace(/[-_]+/g, " ").replace(/^./, (c) => c.toUpperCase())),
    status: metadata
      ? normalizePlanStatus(metadata.slice(metadata.indexOf(":") + 1))
      : badge(heading ?? ""),
    slices: slices.slice(0, 128),
    progress: {
      done: measurable ? slices.filter((slice) => slice.done).length : null,
      total: slices.length || null,
    },
  };
  return {
    summary,
    links: /^readme$/i.test(filename)
      ? indexLinks(lines, relativePath)
      : new Map<string, PlanDocumentStatus>(),
  };
}

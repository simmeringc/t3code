import { expect, it } from "@effect/vitest";
import { normalizePlanStatus, parsePlanMarkdown } from "./planMarkdownParser.ts";

const parse = (text: string) => parsePlanMarkdown(text, "feature-plan.md", 42).summary;

it("normalizes known aliases without reading completion into ordinary prose", () => {
  expect(
    [
      "Draft",
      "APPROVED",
      "Locked",
      "In Progress",
      "Active",
      "Blocked",
      "Done",
      "completed",
      "verified",
      "Implemented",
      "Merged",
      "Parked",
      "Deferred",
      "Not done",
      "done tomorrow",
    ].map(normalizePlanStatus),
  ).toEqual([
    "draft",
    "approved",
    "approved",
    "in_progress",
    "in_progress",
    "blocked",
    "done",
    "done",
    "done",
    "done",
    "done",
    "parked",
    "parked",
    "unknown",
    "unknown",
  ]);
});

it("uses metadata, the first heading and checkboxes outside both fence styles before tables", () => {
  const result = parse(
    [
      "```md",
      "# Fake",
      "- [x] Fake",
      "```",
      "# Real",
      "# Second",
      "- **Status:** `Approved (Locked — revised)` — today",
      "~~~",
      "- [x] Skip",
      "~~~",
      "| Slice | Status |",
      "| --- | --- |",
      "| 1 | Merged |",
      "- [x] one",
      "  - [ ] two",
      "- [X] three",
    ].join("\n"),
  );
  expect(result).toMatchObject({
    title: "Real",
    status: "approved",
    progress: { done: 2, total: 3 },
    revisionMtimeMs: 42,
  });
  expect(result.slices.map((item) => item.done)).toEqual([true, false, true]);
});

it("distinguishes status columns, inline badges and multiple unmeasured slice tables", () => {
  const table =
    "| Slice | Scope | Owned paths | Verification |\n| --- | --- | --- | --- |\n| **A** | work | src | Done |";
  const unmeasured = parse(table + "\n\n" + table);
  expect(unmeasured.progress).toEqual({ done: null, total: 2 });
  expect(unmeasured.slices.map((item) => item.done)).toEqual([null, null]);
  expect(
    parse("Workstream | Status\n--- | ---\nA | Merged\nB | `Verified`\nC | pending").progress,
  ).toEqual({ done: 2, total: 3 });
  expect(
    parse("| Slice & status | Scope |\n| --- | --- |\n| A [done] | x |\n| B `Active` | y |")
      .progress,
  ).toEqual({ done: 1, total: 2 });
  expect(
    parse(
      [
        "| Slice | Scope |",
        "| --- | --- |",
        "| **S1** · Handle `done` state | x |",
        "| S2 · `blocked` badge | y |",
        "| **S3 · Active** | z |",
      ].join("\n"),
    ).progress,
  ).toEqual({ done: null, total: 3 });
  expect(parse("Nothing listed")).toMatchObject({
    title: "Feature plan",
    status: "unknown",
    progress: { done: null, total: null },
  });
  expect(parse("# Build [Deferred]").status).toBe("parked");
});

it("reads index status columns and counts pending rows alongside inline badges", () => {
  const table =
    "| Workstream | Status |\n| --- | --- |\n| [A](a.md) | Merged |\n| [B](b.md) | Active |";
  expect([...parsePlanMarkdown(table, "README.md", 1).links]).toEqual([
    ["a.md", "done"],
    ["b.md", "in_progress"],
  ]);
  expect(
    parse("| Slice & status | Scope |\n| --- | --- |\n| A [Done] | x |\n| B [Pending] | y |")
      .progress,
  ).toEqual({ done: 1, total: 2 });
  expect(
    parse("| Slice | Scope |\n| --- | --- |\n| A [Done] | x |\n| B [Pending] | y |").progress,
  ).toEqual({ done: null, total: 2 });
  expect(parse("| Slice | Scope |\n| --- | --- |\n| Done | x |").progress).toEqual({
    done: null,
    total: 1,
  });
  const many = parse(
    Array.from({ length: 135 }, (_, index) => `- [${index < 70 ? "x" : " "}] item ${index}`).join(
      "\n",
    ),
  );
  expect(many.progress).toEqual({ done: 70, total: 135 });
  expect(many.slices).toHaveLength(128);
});

it("deduplicates index links, preserves badges, and rejects unsafe or excluded destinations", () => {
  const index = [
    "1. **[Project](./active.md#here)** · `Implemented (Awaiting Install Swap)`",
    "[duplicate](nested/../active.md)",
    "[a](archive/a.md) [b](templates/b.md) [c](nested/Archive/a.md)",
    "[unsafe](../bad.md) [abs](/PLAN.md) [other](https://example.test/PLAN.md)",
    "[win](C:\\bad.md) [encoded](%2e%2e/bad.md) [anchor](#a) [self](README.md)",
    "```",
    "[hidden](hidden.md)",
    "```",
    "[second](nested/task%20two.md)",
  ].join("\n");
  expect([...parsePlanMarkdown(index, "docs/plans/README.md", 1).links]).toEqual([
    ["docs/plans/active.md", "done"],
    ["docs/plans/nested/task two.md", "unknown"],
  ]);
  expect(parsePlanMarkdown(index, "PLAN.md", 1).links.size).toBe(0);
});

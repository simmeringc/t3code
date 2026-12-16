import * as Schema from "effect/Schema";
import { expect, it } from "vite-plus/test";
import {
  PlanBoardGetInput,
  PlanBoardGetResult,
  PlanDocumentProgress,
  PlanSliceItem,
} from "./planBoard.ts";

const isProgress = Schema.is(PlanDocumentProgress);
const isSlice = Schema.is(PlanSliceItem);

it("accepts an empty selection but bounds requests and requires an explicit git choice", () => {
  const valid = Schema.is(Schema.toEncoded(PlanBoardGetInput));
  expect(valid({ inferWorktrees: false })).toBe(true);
  expect(valid({ inferWorktrees: true, projectIds: [] })).toBe(true);
  expect(valid({ projectIds: ["project"] })).toBe(false);
  expect(valid({ inferWorktrees: false, projectIds: Array(21).fill("project") })).toBe(false);
});

it("keeps unknown completion distinct from zero and rejects invalid counts and long titles", () => {
  expect(isProgress({ done: null, total: 4 })).toBe(true);
  expect(isProgress({ done: -1, total: 4 })).toBe(false);
  expect(isProgress({ done: 0, total: 0.5 })).toBe(false);
  expect(isSlice({ id: "one", status: "unknown", done: null, title: "x".repeat(257) })).toBe(false);
});

it("limits projects and both collections on the wire", () => {
  const valid = Schema.is(Schema.toEncoded(PlanBoardGetResult));
  const lane = { checkoutPath: "/repo", isMain: true, branch: null, cleanliness: "unknown" };
  const document = {
    id: "plan",
    relativePath: "PLAN.md",
    title: "Plan",
    status: "draft",
    revisionMtimeMs: 1,
    progress: { done: null, total: null },
    slices: [],
  };
  const entry = {
    projectId: "project",
    workspaceRoot: "/repo",
    state: "plan",
    fetchedAt: "2026-01-01T00:00:00Z",
    documents: Array.from({ length: 16 }, () => ({ ...document })),
    worktrees: Array.from({ length: 16 }, () => ({ ...lane })),
  };
  expect(valid({ entries: [entry] })).toBe(true);
  expect(valid({ entries: Array.from({ length: 21 }, () => ({ ...entry })) })).toBe(false);
  expect(
    valid({
      entries: [{ ...entry, documents: Array.from({ length: 17 }, () => ({ ...document })) }],
    }),
  ).toBe(false);
  expect(
    valid({
      entries: [{ ...entry, worktrees: Array.from({ length: 17 }, () => ({ ...lane })) }],
    }),
  ).toBe(false);
  const slice = { id: "s1", title: "Slice", status: "unknown", done: null };
  expect(
    valid({
      entries: [
        {
          ...entry,
          documents: [{ ...document, slices: Array.from({ length: 128 }, () => ({ ...slice })) }],
        },
      ],
    }),
  ).toBe(true);
  expect(
    valid({
      entries: [
        {
          ...entry,
          documents: [{ ...document, slices: Array.from({ length: 129 }, () => ({ ...slice })) }],
        },
      ],
    }),
  ).toBe(false);
});

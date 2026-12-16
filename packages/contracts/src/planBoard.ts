import * as Schema from "effect/Schema";
import { IsoDateTime, NonNegativeInt, ProjectId } from "./baseSchemas.ts";

export const PlanBoardGetInput = Schema.Struct({
  projectIds: Schema.optionalKey(Schema.Array(ProjectId).check(Schema.isMaxLength(20))),
  inferWorktrees: Schema.Boolean,
});
export type PlanBoardGetInput = typeof PlanBoardGetInput.Type;

export const PlanDocumentStatus = Schema.Literals([
  "draft",
  "approved",
  "in_progress",
  "blocked",
  "done",
  "parked",
  "unknown",
]);
export type PlanDocumentStatus = typeof PlanDocumentStatus.Type;

const bounded = (limit: number) => Schema.String.check(Schema.isMaxLength(limit));
export const PlanSliceItem = Schema.Struct({
  id: bounded(128),
  title: bounded(256),
  status: PlanDocumentStatus,
  done: Schema.NullOr(Schema.Boolean),
});
export type PlanSliceItem = typeof PlanSliceItem.Type;

export const PlanDocumentProgress = Schema.Struct({
  done: Schema.NullOr(NonNegativeInt),
  total: Schema.NullOr(NonNegativeInt),
});
export type PlanDocumentProgress = typeof PlanDocumentProgress.Type;

export const PlanDocumentSummary = Schema.Struct({
  id: Schema.String,
  relativePath: Schema.String,
  title: bounded(256),
  status: PlanDocumentStatus,
  revisionMtimeMs: Schema.Number,
  progress: PlanDocumentProgress,
  slices: Schema.Array(PlanSliceItem).check(Schema.isMaxLength(128)),
});
export type PlanDocumentSummary = typeof PlanDocumentSummary.Type;

export const WorktreeCleanliness = Schema.Literals(["clean", "dirty", "unknown"]);
export type WorktreeCleanliness = typeof WorktreeCleanliness.Type;

export const WorktreeLane = Schema.Struct({
  checkoutPath: Schema.String,
  isMain: Schema.Boolean,
  branch: Schema.NullOr(Schema.String),
  cleanliness: WorktreeCleanliness,
});
export type WorktreeLane = typeof WorktreeLane.Type;

export const ProjectPlanBoardState = Schema.Literals([
  "plan",
  "inferred",
  "missing",
  "inaccessible",
  "unsupported",
  "malformed",
]);
export type ProjectPlanBoardState = typeof ProjectPlanBoardState.Type;

export const ProjectPlanBoardEntry = Schema.Struct({
  projectId: ProjectId,
  workspaceRoot: Schema.String,
  state: ProjectPlanBoardState,
  documents: Schema.Array(PlanDocumentSummary).check(Schema.isMaxLength(16)),
  worktrees: Schema.Array(WorktreeLane).check(Schema.isMaxLength(16)),
  fetchedAt: IsoDateTime,
  errorDetail: Schema.optionalKey(bounded(256)),
});
export type ProjectPlanBoardEntry = typeof ProjectPlanBoardEntry.Type;

export const PlanBoardGetResult = Schema.Struct({
  entries: Schema.Array(ProjectPlanBoardEntry).check(Schema.isMaxLength(20)),
});
export type PlanBoardGetResult = typeof PlanBoardGetResult.Type;

export class PlanBoardError extends Schema.TaggedError<PlanBoardError>()("PlanBoardError", {
  reason: Schema.Literals(["projects", "invalid_project", "timeout", "budget"]),
}) {
  override get message() {
    switch (this.reason) {
      case "projects":
        return "Could not list active projects.";
      case "invalid_project":
        return "Select up to 20 active projects.";
      case "timeout":
        return "Plan discovery timed out.";
      case "budget":
        return "Plan discovery reached its read limit. Select fewer projects.";
    }
  }
}

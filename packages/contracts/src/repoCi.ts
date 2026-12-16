import * as Schema from "effect/Schema";
import {
  IsoDateTime,
  NonNegativeInt,
  PositiveInt,
  ProjectId,
  NonBlankString,
} from "./baseSchemas.ts";

const segment = Schema.String.check(Schema.isPattern(/^(?!\.{1,2}$)[\w.-]+$/u));
const text = Schema.NullOr(Schema.String);
const timestamp = Schema.NullOr(IsoDateTime);
function httpsHost(value: string) {
  if (!/^https:\/\/[^/\\\s]/iu.test(value) || /[\\\s]/u.test(value)) return null;
  try {
    const url = new URL(value);
    return url.host && !url.username && !url.password ? url.host : null;
  } catch {
    return null;
  }
}
export const RepoCiHttpsUrl = Schema.String.check(
  Schema.makeFilter((value) => httpsHost(value) !== null),
);
const link = Schema.NullOr(RepoCiHttpsUrl);
const sha = Schema.String.check(Schema.isPattern(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/iu));

export const RepoCiRepositoryIdentity = Schema.Struct({
  host: Schema.String,
  owner: segment,
  name: segment,
  fullName: Schema.String,
  repositoryUrl: RepoCiHttpsUrl,
}).check(
  Schema.makeFilter(
    ({ host, owner, name, fullName, repositoryUrl }) =>
      fullName === `${owner}/${name}` &&
      repositoryUrl === `https://${host}/${fullName}` &&
      httpsHost(repositoryUrl) === host,
  ),
);
export type RepoCiRepositoryIdentity = typeof RepoCiRepositoryIdentity.Type;

export const RepoCiWorkflowRun = Schema.Struct({
  id: PositiveInt,
  name: Schema.String,
  workflowName: Schema.String,
  displayTitle: Schema.String,
  headBranch: text,
  headSha: sha,
  event: Schema.String,
  status: Schema.String,
  conclusion: text,
  runNumber: PositiveInt,
  runAttempt: PositiveInt,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  htmlUrl: link,
  actorLogin: text,
});
export type RepoCiWorkflowRun = typeof RepoCiWorkflowRun.Type;

export const RepoCiRunJob = Schema.Struct({
  id: PositiveInt,
  name: Schema.String,
  status: Schema.String,
  conclusion: text,
  startedAt: timestamp,
  completedAt: timestamp,
  htmlUrl: link,
  steps: Schema.Array(
    Schema.Struct({
      number: NonNegativeInt,
      name: Schema.String,
      status: Schema.String,
      conclusion: text,
    }),
  ).check(Schema.isMaxLength(30)),
});
export type RepoCiRunJob = typeof RepoCiRunJob.Type;

export const RepoCiDeployment = Schema.Struct({
  id: PositiveInt,
  environment: Schema.String,
  ref: Schema.String,
  sha: Schema.String,
  description: text,
  creatorLogin: text,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  state: Schema.String,
  statusDescription: text,
  environmentUrl: link,
  logUrl: link,
  targetUrl: link,
});
export type RepoCiDeployment = typeof RepoCiDeployment.Type;

export const RepoCiStatusState = Schema.Literals([
  "ok",
  "not_github",
  "unauthenticated",
  "rate_limited",
  "unavailable",
  "error",
]);
export type RepoCiStatusState = typeof RepoCiStatusState.Type;

const checkout = { projectId: ProjectId, worktreePath: Schema.optionalKey(NonBlankString) };
const forceRefresh = Schema.optionalKey(Schema.Boolean);
const runs = Schema.Array(RepoCiWorkflowRun).check(Schema.isMaxLength(5));
const status = {
  state: RepoCiStatusState,
  defaultBranch: text,
  fetchedAt: IsoDateTime,
  errorMessage: text,
};
export const CiGetRepoStatusInput = Schema.Struct({
  ...checkout,
  branch: Schema.optionalKey(NonBlankString.check(Schema.isMaxLength(1024))),
  includeDeployments: Schema.optionalKey(Schema.Boolean),
  forceRefresh,
});
export type CiGetRepoStatusInput = typeof CiGetRepoStatusInput.Type;
export const CiGetRepoStatusResult = Schema.Struct({
  ...status,
  repository: Schema.NullOr(RepoCiRepositoryIdentity),
  currentBranch: text,
  currentBranchRuns: runs,
  defaultBranchRuns: runs,
  deployments: Schema.Array(RepoCiDeployment).check(Schema.isMaxLength(5)),
  rateLimitResetAt: timestamp,
});
export type CiGetRepoStatusResult = typeof CiGetRepoStatusResult.Type;

export const CiGetRunJobsInput = Schema.Struct({ ...checkout, runId: PositiveInt });
export type CiGetRunJobsInput = typeof CiGetRunJobsInput.Type;
export const CiGetRunJobsResult = Schema.Struct({
  jobs: Schema.Array(RepoCiRunJob).check(Schema.isMaxLength(30)),
  totalCount: NonNegativeInt,
  truncated: Schema.Boolean,
  fetchedAt: IsoDateTime,
});
export type CiGetRunJobsResult = typeof CiGetRunJobsResult.Type;

export const CiListAllReposStatusInput = Schema.Struct({
  excludeProjectId: Schema.optionalKey(ProjectId),
  forceRefresh,
});
export type CiListAllReposStatusInput = typeof CiListAllReposStatusInput.Type;
export const RepoCiSummary = Schema.Struct({
  ...status,
  projectId: ProjectId,
  projectTitle: Schema.String,
  repository: RepoCiRepositoryIdentity,
  latestRun: Schema.NullOr(RepoCiWorkflowRun),
});
export type RepoCiSummary = typeof RepoCiSummary.Type;
export const CiListAllReposStatusResult = Schema.Struct({
  repos: Schema.Array(RepoCiSummary).check(Schema.isMaxLength(15)),
  capped: Schema.Boolean,
  fetchedAt: IsoDateTime,
});
export type CiListAllReposStatusResult = typeof CiListAllReposStatusResult.Type;

export const CiRerunFailedJobsInput = Schema.Struct({
  ...checkout,
  runId: PositiveInt,
  runAttempt: PositiveInt,
  headSha: sha,
});
export type CiRerunFailedJobsInput = typeof CiRerunFailedJobsInput.Type;
export const CiRerunFailedJobsResult = Schema.Struct({
  outcome: Schema.Literals(["accepted", "denied", "stale", "failed"]),
  message: Schema.String,
});
export type CiRerunFailedJobsResult = typeof CiRerunFailedJobsResult.Type;

export class RepoCiError extends Schema.TaggedError<RepoCiError>()("RepoCiError", {
  message: Schema.String,
}) {}

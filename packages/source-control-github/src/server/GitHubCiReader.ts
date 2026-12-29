import { NonNegativeInt, PositiveInt } from "@t3tools/contracts/baseSchemas";
import {
  RepoCiError,
  RepoCiHttpsUrl,
  RepoCiRepositoryIdentity,
  RepoCiWorkflowRun,
  type CiGetRepoStatusResult,
  type CiRerunFailedJobsResult,
  type RepoCiDeployment,
  type RepoCiRunJob,
} from "@t3tools/contracts/repoCi";
import { parseGitRemoteRepository } from "@t3tools/shared/git";
import type { SourceControlCiReader } from "@t3tools/source-control-core/server/driver";
import { SourceControlHost } from "@t3tools/source-control-core/server/SourceControlHost";
import { CredentialScope } from "@t3tools/source-control-core/server/SourceControlRateLimit";
import { readSourceControlHostSettings } from "@t3tools/source-control-core/shared/definition";
import * as Cache from "effect/Cache";
import * as Clock from "effect/Clock";
import * as Data from "effect/Data";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { settings } from "../shared/definition.ts";
import { GitHubHostDisabledError, isGitHubHost } from "./GitHubCredentials.ts";
import { parseFetchRemotes, resolveGitHubRepository } from "./gitHubRepositoryResolution.ts";
import {
  GitHubApiRateLimitError,
  PinnedGitHubCredential,
  type GitHubApiError,
} from "./GitHubRequestPolicy.ts";
import { GitHubRest } from "./GitHubRest.ts";

const nullable = Schema.optional(Schema.NullOr(Schema.String));
const user = Schema.optional(Schema.NullOr(Schema.Struct({ login: Schema.String })));
const metadata = { id: PositiveInt, created_at: Schema.String, updated_at: Schema.String };
const progress = { status: Schema.String, conclusion: nullable };
const detail = {
  id: PositiveInt,
  run_attempt: PositiveInt,
  head_sha: RepoCiWorkflowRun.fields.headSha,
  conclusion: nullable,
};
const repo = Schema.Struct({ default_branch: Schema.String });
const decodeRepo = Schema.decodeUnknownEffect(Schema.fromJsonString(repo));
const decodeDetail = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Struct(detail)));
const decodeRuns = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      workflow_runs: Schema.Array(
        Schema.Struct({
          ...metadata,
          ...progress,
          ...detail,
          name: nullable,
          workflow_name: nullable,
          display_title: nullable,
          head_branch: nullable,
          event: Schema.String,
          run_number: PositiveInt,
          html_url: nullable,
          actor: user,
          repository: Schema.optional(Schema.NullOr(Schema.Struct({ default_branch: nullable }))),
        }),
      ),
    }),
  ),
);
const decodeJobs = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      total_count: NonNegativeInt,
      jobs: Schema.Array(
        Schema.Struct({
          id: PositiveInt,
          name: Schema.String,
          ...progress,
          started_at: nullable,
          completed_at: nullable,
          html_url: nullable,
          steps: Schema.optional(
            Schema.Array(
              Schema.Struct({ number: NonNegativeInt, name: Schema.String, ...progress }),
            ),
          ),
        }),
      ),
    }),
  ),
);
const decodeDeployments = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Array(
      Schema.Struct({
        ...metadata,
        environment: Schema.String,
        ref: Schema.String,
        sha: Schema.String,
        description: nullable,
        creator: user,
      }),
    ),
  ),
);
const decodeStatuses = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Array(
      Schema.Struct({
        state: Schema.String,
        description: nullable,
        environment_url: nullable,
        log_url: nullable,
        target_url: nullable,
      }),
    ),
  ),
);

const isIdentity = Schema.is(RepoCiRepositoryIdentity);
const isHttps = Schema.is(RepoCiHttpsUrl);
function link(value: string | null | undefined, host?: string) {
  return isHttps(value) && (host === undefined || URL.parse(value)?.host === host) ? value : null;
}

const iso = (ms: number) => DateTime.formatIso(DateTime.makeUnsafe(ms));
const now = Clock.currentTimeMillis.pipe(Effect.map(iso));
type ReadError = GitHubApiError | Schema.SchemaError | RepoCiError;

function failure(error: ReadError) {
  switch (error._tag) {
    case "GitHubApiRateLimitError":
    case "SourceControlRateLimitPausedError":
      return {
        state: "rate_limited",
        errorMessage: "GitHub rate limit reached.",
        rateLimitResetAt: error.retryAt === undefined ? null : iso(error.retryAt),
      } as const;
    case "GitHubApiAuthenticationError":
    case "GitHubNotSignedInError":
    case "GitHubAppSessionError":
    case "GitHubCliMissingError":
      return {
        state: "unauthenticated",
        errorMessage: "Sign in to GitHub to read CI.",
        rateLimitResetAt: null,
      } as const;
    case "GitHubHostDisabledError":
    case "GitHubApiNotFoundError":
    case "GitHubApiResponseError":
    case "GitHubApiRequestError":
      return {
        state: "unavailable",
        errorMessage: "GitHub CI is unavailable for this repository.",
        rateLimitResetAt: null,
      } as const;
    default:
      return {
        state: "error",
        errorMessage: "Could not read GitHub CI.",
        rateLimitResetAt: null,
      } as const;
  }
}

function isOptionalDeploymentsError(error: ReadError) {
  return (
    error._tag === "GitHubApiNotFoundError" ||
    (error._tag === "GitHubApiResponseError" && error.status === 403)
  );
}

function isAppAccessFallbackError(error: ReadError) {
  return (
    error._tag === "GitHubApiNotFoundError" ||
    (error._tag === "GitHubApiResponseError" && error.status === 403)
  );
}

function writeFailure(error: ReadError): CiRerunFailedJobsResult {
  if (
    failure(error).state === "unauthenticated" ||
    error._tag === "GitHubHostDisabledError" ||
    error._tag === "GitHubApiNotFoundError" ||
    (error._tag === "GitHubApiResponseError" && [401, 403, 404].includes(error.status))
  ) {
    return { outcome: "denied", message: "GitHub denied access to this run." };
  }
  return {
    outcome: "failed",
    message: "Could not confirm the rerun. Check GitHub before trying again.",
  };
}

class RequestKey extends Data.Class<{
  host: string;
  bucket: "primary" | "personal";
  scope: string;
  path: string;
}> {}
type Entry = {
  host: string;
  bucket: "primary" | "personal";
  etag: string | undefined;
  body: string;
  at: number;
};
const incomplete = () => new RepoCiError({ message: "Incomplete GitHub response." });

export const make = Effect.gen(function* () {
  const api = yield* GitHubRest;
  const config = yield* SourceControlHost;
  const trustedHosts = Effect.gen(function* () {
    const server = yield* config.settings.get.pipe(Effect.orElseSucceed(() => null));
    if (!server) return () => false;
    const hosts = readSourceControlHostSettings(settings, server.sourceControlHosts.github).hosts;
    return (host: string) =>
      isGitHubHost(host) &&
      (Object.hasOwn(hosts, host)
        ? hosts[host]?.enabled === true
        : host === "github.com" || host.endsWith(".ghe.com"));
  });
  const resolveRepository: SourceControlCiReader["resolveRepository"] = Effect.fn(
    "GitHubCiReader.resolveRepository",
  )(function* (input) {
    const trusted = yield* trustedHosts;
    const remotes = parseFetchRemotes(input.remotes).filter(
      ({ url }) =>
        parseGitRemoteRepository(url) !== null &&
        !/(?:^|[/\\])(?:\.|%2e){1,2}(?:[/\\]|$)/iu.test(url),
    );
    if (remotes.length === 0) return null;
    const configured = remotes
      .map(({ url }) => parseGitRemoteRepository(url)?.host)
      .find((host) => host !== undefined && trusted(host));
    const { locator } = resolveGitHubRepository({
      remotes: remotes.map(({ name, url }) => `${name}\t${url} (fetch)`).join("\n"),
      resolved: input.resolved,
      hostHint: undefined,
      defaultHost: configured ?? "github.com",
    });
    if (!locator || !trusted(locator.host)) return null;
    const fullName = `${locator.owner}/${locator.name}`;
    const identity = { ...locator, fullName, repositoryUrl: `https://${locator.host}/${fullName}` };
    return isIdentity(identity) ? identity : null;
  });

  const entries = new Map<string, Entry>();
  const scopes = new Map<string, string>();
  const paused = new Map<string, number>();
  type AuthContext = { readonly bucket: "primary" | "personal"; readonly scope: string };
  const runWithHeld = Effect.fn("GitHubCiReader.runWithHeld")(function* <A>(
    host: string,
    bucket: "primary" | "personal",
    held: Effect.Success<ReturnType<GitHubRest["Service"]["credential"]>>,
    use: (auth: AuthContext) => Effect.Effect<A, ReadError>,
  ) {
    const scope = `${host}\0${held.fingerprint}\0${held.account ?? ""}`;
    const slot = `${host}\0${bucket}`;
    const prior = scopes.get(slot);
    if (prior !== scope) {
      if (prior) paused.delete(prior);
      for (const [key, entry] of entries) {
        if (entry.host === host && (bucket === "primary" || entry.bucket === "personal"))
          entries.delete(key);
      }
      if (bucket === "primary") {
        const priorPersonal = scopes.get(`${host}\0personal`);
        if (priorPersonal) paused.delete(priorPersonal);
        scopes.delete(`${host}\0personal`);
      }
      scopes.set(slot, scope);
    }
    const retryAt = paused.get(scope);
    if (retryAt !== undefined && retryAt > (yield* Clock.currentTimeMillis)) {
      return yield* new GitHubApiRateLimitError({ host, operation: "repoCi", retryAt });
    }
    return yield* use({ bucket, scope }).pipe(
      Effect.provideService(PinnedGitHubCredential, {
        ...held,
        host,
        credentialFingerprint: held.fingerprint,
      }),
      Effect.provideService(CredentialScope, held.fingerprint),
      Effect.catchTags({
        GitHubApiRateLimitError: Effect.fnUntraced(function* (error: GitHubApiRateLimitError) {
          const retryAt = error.retryAt ?? (yield* Clock.currentTimeMillis) + 60_000;
          paused.set(scope, Math.max(paused.get(scope) ?? 0, retryAt));
          return yield* new GitHubApiRateLimitError({ ...error, retryAt });
        }),
      }),
    );
  });
  const withCredential = Effect.fn("GitHubCiReader.withCredential")(function* <A>(
    host: string,
    use: (auth: AuthContext) => Effect.Effect<A, ReadError>,
    options?: { readonly allowPersonalFallback?: boolean },
  ) {
    if (!(yield* trustedHosts)(host)) return yield* new GitHubHostDisabledError({ host });
    const held = yield* api.credential(host);
    return yield* runWithHeld(host, "primary", held, use).pipe(
      Effect.catchIf(
        (error) =>
          options?.allowPersonalFallback === true &&
          held.source === "app" &&
          isAppAccessFallbackError(error),
        (originalError) =>
          api.credential(host, { personal: true }).pipe(
            Effect.mapError(() => originalError),
            Effect.flatMap((personal) =>
              personal.fingerprint === held.fingerprint
                ? Effect.fail(originalError)
                : runWithHeld(host, "personal", personal, use),
            ),
          ),
      ),
    );
  });

  const request = Effect.fn("GitHubCiReader.request")(function* (key: RequestKey) {
    const { host, bucket, path, scope } = key;
    const id = `${scope}\0${path}`;
    const previous = entries.get(id);
    const get = (etag?: string) =>
      api.rest({
        host,
        path,
        operation: "repoCi",
        allowReserve: false,
        ...(etag ? { ifNoneMatch: etag } : {}),
      });
    const initial = yield* get(previous?.etag).pipe(
      Effect.catchTags({
        GitHubApiResponseError: (error) =>
          error.status === 304 ? Effect.succeed(null) : Effect.fail(error),
      }),
    );
    const response =
      initial === null || (initial.status === 304 && !previous) ? yield* get() : initial;
    if (
      response.truncated ||
      response.invalidUtf8 ||
      (response.status !== 200 && !(response.status === 304 && previous))
    )
      return yield* incomplete();
    const at = yield* Clock.currentTimeMillis;
    const entry =
      response.status === 304 && previous
        ? { ...previous, at }
        : { host, bucket, at, body: response.body, etag: response.headers.etag };
    if (scopes.get(`${host}\0${bucket}`) === scope) {
      entries.delete(id);
      entries.set(id, entry);
      if (entries.size > 100) entries.delete(entries.keys().next().value!);
    }
    return entry;
  });
  const flights = yield* Cache.makeWith(request, { capacity: 100, timeToLive: () => 0 });
  const read = Effect.fn("GitHubCiReader.read")(function* (
    repository: RepoCiRepositoryIdentity,
    auth: AuthContext,
    endpoint: string,
    maxAgeMs = 0,
  ) {
    const path = `repos/${repository.fullName}${endpoint}`;
    const previous = entries.get(`${auth.scope}\0${path}`);
    if (previous && maxAgeMs > 0 && (yield* Clock.currentTimeMillis) - previous.at < maxAgeMs)
      return previous;
    return yield* Cache.get(
      flights,
      new RequestKey({ host: repository.host, bucket: auth.bucket, scope: auth.scope, path }),
    );
  });

  const runs = Effect.fn("GitHubCiReader.runs")(function* (
    repository: RepoCiRepositoryIdentity,
    auth: AuthContext,
    branch: string | null,
    maxAgeMs = 0,
  ) {
    const query = new URLSearchParams(
      branch === null ? { per_page: "1" } : { per_page: "5", branch },
    );
    const entry = yield* read(repository, auth, `/actions/runs?${query}`, maxAgeMs);
    const { workflow_runs } = yield* decodeRuns(entry.body);
    return {
      fetchedAt: iso(entry.at),
      defaultBranch: workflow_runs[0]?.repository?.default_branch ?? null,
      runs: workflow_runs.slice(0, branch === null ? 1 : 5).map((run): RepoCiWorkflowRun => ({
        id: run.id,
        name: run.name ?? run.display_title ?? "",
        workflowName: run.workflow_name ?? run.name ?? "",
        displayTitle: run.display_title ?? run.name ?? "",
        headBranch: run.head_branch ?? null,
        headSha: run.head_sha,
        event: run.event,
        status: run.status,
        conclusion: run.conclusion ?? null,
        runNumber: run.run_number,
        runAttempt: run.run_attempt,
        createdAt: run.created_at,
        updatedAt: run.updated_at,
        htmlUrl: link(run.html_url, repository.host),
        actorLogin: run.actor?.login ?? null,
      })),
    };
  });
  const deployments = Effect.fn("GitHubCiReader.deployments")(function* (
    repository: RepoCiRepositoryIdentity,
    auth: AuthContext,
  ) {
    const raw = yield* read(repository, auth, "/deployments?per_page=5").pipe(
      Effect.catchIf(isOptionalDeploymentsError, () => Effect.succeed(null)),
    );
    if (raw === null) return [];
    const rows = yield* decodeDeployments(raw.body);
    return yield* Effect.forEach(
      rows.slice(0, 5),
      Effect.fnUntraced(function* (row) {
        const statuses = yield* read(
          repository,
          auth,
          `/deployments/${row.id}/statuses?per_page=1`,
        ).pipe(Effect.catchIf(isOptionalDeploymentsError, () => Effect.succeed(null)));
        const [latest] = statuses === null ? [] : yield* decodeStatuses(statuses.body);
        return {
          id: row.id,
          environment: row.environment,
          ref: row.ref,
          sha: row.sha,
          description: row.description ?? null,
          creatorLogin: row.creator?.login ?? null,
          createdAt: row.created_at,
          updatedAt: row.updated_at,
          state: latest?.state ?? "unknown",
          statusDescription: latest?.description ?? null,
          environmentUrl: link(latest?.environment_url),
          logUrl: link(latest?.log_url),
          targetUrl: link(latest?.target_url),
        } satisfies RepoCiDeployment;
      }),
      { concurrency: 3 },
    );
  });

  const getRepoStatus: SourceControlCiReader["getRepoStatus"] = Effect.fn(
    "GitHubCiReader.getRepoStatus",
  )(function* ({ repository, currentBranch, includeDeployments, forceRefresh }) {
    const base = { repository, currentBranch };
    return yield* withCredential(
      repository.host,
      Effect.fnUntraced(function* (auth) {
        const raw = yield* read(repository, auth, "", forceRefresh ? 0 : 300_000);
        const { default_branch: defaultBranch } = yield* decodeRepo(raw.body);
        const defaultBranchRuns = (yield* runs(repository, auth, defaultBranch)).runs;
        const currentBranchRuns =
          currentBranch === null
            ? []
            : currentBranch === defaultBranch
              ? defaultBranchRuns
              : (yield* runs(repository, auth, currentBranch)).runs;
        return {
          ...base,
          defaultBranch,
          currentBranchRuns,
          defaultBranchRuns,
          deployments: includeDeployments ? yield* deployments(repository, auth) : [],
          state: "ok",
          errorMessage: null,
          rateLimitResetAt: null,
          fetchedAt: yield* now,
        } satisfies CiGetRepoStatusResult;
      }),
      { allowPersonalFallback: true },
    ).pipe(
      Effect.catch((error) =>
        now.pipe(
          Effect.map((fetchedAt) => ({
            ...base,
            ...failure(error),
            defaultBranch: null,
            currentBranchRuns: [],
            defaultBranchRuns: [],
            deployments: [],
            fetchedAt,
          })),
        ),
      ),
    );
  });

  const getRepoSummary: SourceControlCiReader["getRepoSummary"] = Effect.fn(
    "GitHubCiReader.getRepoSummary",
  )(function* (repository, maxAgeMs) {
    return yield* withCredential(
      repository.host,
      Effect.fnUntraced(function* (auth) {
        const result = yield* runs(repository, auth, null, maxAgeMs);
        return {
          repository,
          defaultBranch: result.defaultBranch,
          latestRun: result.runs[0] ?? null,
          state: "ok" as const,
          errorMessage: null,
          fetchedAt: result.fetchedAt,
        };
      }),
      { allowPersonalFallback: true },
    ).pipe(
      Effect.catch((error) =>
        now.pipe(
          Effect.map((fetchedAt) => {
            const { state, errorMessage } = failure(error);
            return {
              repository,
              defaultBranch: null,
              latestRun: null,
              state,
              errorMessage,
              fetchedAt,
            };
          }),
        ),
      ),
    );
  });

  const getRunJobs: SourceControlCiReader["getRunJobs"] = Effect.fn("GitHubCiReader.getRunJobs")(
    function* (repository, runId) {
      return yield* withCredential(
        repository.host,
        Effect.fnUntraced(function* (auth) {
          const raw = yield* read(repository, auth, `/actions/runs/${runId}/jobs?per_page=30`);
          const { jobs, total_count: totalCount } = yield* decodeJobs(raw.body);
          const visible = jobs.slice(0, 30).map((job): RepoCiRunJob => ({
            id: job.id,
            name: job.name,
            status: job.status,
            conclusion: job.conclusion ?? null,
            startedAt: job.started_at ?? null,
            completedAt: job.completed_at ?? null,
            htmlUrl: link(job.html_url, repository.host),
            steps: (job.steps ?? [])
              .slice(0, 30)
              .map((step) => ({ ...step, conclusion: step.conclusion ?? null })),
          }));
          return {
            jobs: visible,
            totalCount,
            truncated: totalCount > visible.length || jobs.length > visible.length,
            fetchedAt: iso(raw.at),
          };
        }),
        { allowPersonalFallback: true },
      ).pipe(Effect.mapError((error) => new RepoCiError({ message: failure(error).errorMessage })));
    },
  );

  const rerunFailedJobs: SourceControlCiReader["rerunFailedJobs"] = Effect.fn(
    "GitHubCiReader.rerunFailedJobs",
  )(function* (repository, input) {
    const host = repository.host;
    const path = `repos/${repository.fullName}/actions/runs/${input.runId}`;
    return yield* withCredential(
      host,
      Effect.fnUntraced(function* () {
        const response = yield* api.rest({
          host,
          path,
          operation: "verifyRerun",
          allowReserve: true,
        });
        if (response.status !== 200 || response.truncated || response.invalidUtf8)
          return yield* incomplete();
        const run = yield* decodeDetail(response.body);
        if (
          run.id !== input.runId ||
          run.run_attempt !== input.runAttempt ||
          run.head_sha !== input.headSha ||
          !["failure", "timed_out", "cancelled"].includes(run.conclusion ?? "")
        ) {
          return {
            outcome: "stale",
            message: "The workflow run changed. Refresh before trying again.",
          } as const;
        }
        const result = yield* api.rest({
          host,
          path: `${path}/rerun-failed-jobs`,
          operation: "rerunFailedJobs",
          method: "POST",
          allowReserve: true,
        });
        return result.status === 201
          ? ({ outcome: "accepted", message: "GitHub accepted the rerun." } as const)
          : writeFailure(incomplete());
      }),
    ).pipe(Effect.catch((error) => Effect.succeed(writeFailure(error))));
  });

  return {
    resolveRepository,
    getRepoStatus,
    getRepoSummary,
    getRunJobs,
    rerunFailedJobs,
  } satisfies SourceControlCiReader;
});

import { expect, it } from "@effect/vitest";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { applyServerSettingsPatch } from "@t3tools/shared/serverSettings";
import * as TestSourceControlHost from "@t3tools/source-control-testing/TestSourceControlHost";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as TestClock from "effect/testing/TestClock";
import { vi } from "vite-plus/test";
import { make } from "./GitHubCiReader.ts";
import { GitHubRest, type GitHubRestInput } from "./GitHubRest.ts";
import {
  GitHubApiNotFoundError,
  GitHubApiRateLimitError,
  GitHubApiResponseError,
  PinnedGitHubCredential,
} from "./GitHubRequestPolicy.ts";

const repository = {
  host: "github.com",
  owner: "org",
  name: "repo",
  fullName: "org/repo",
  repositoryUrl: "https://github.com/org/repo",
};
const status = {
  repository,
  currentBranch: "main",
  includeDeployments: false,
  forceRefresh: false,
};
const stamp = "2026-01-01T00:00:00Z";
const sha = "a".repeat(40);
const run = {
  id: 12,
  name: "Build",
  display_title: "Change",
  head_branch: null,
  head_sha: sha,
  event: "push",
  status: "completed",
  conclusion: "failure",
  run_number: 4,
  run_attempt: 2,
  created_at: stamp,
  updated_at: stamp,
  html_url: "https://github.com/org/repo/actions/runs/12",
  actor: { login: "operator" },
  repository: { default_branch: "main" },
};
const target = { runId: 12, runAttempt: 2, headSha: sha };
const response = (body: unknown, code = 200) =>
  Effect.succeed({
    status: code,
    headers: { etag: "validator" },
    body: JSON.stringify(body),
    invalidUtf8: false,
    truncated: false,
  });
const harness = Effect.fn("CiTest.harness")(function* (
  respond: GitHubRest["Service"]["rest"],
  hosts: Record<string, { enabled: boolean }> = {},
) {
  const requests: GitHubRestInput[] = [];
  let fingerprint = "first";
  const reader = yield* make.pipe(
    Effect.provideService(GitHubRest, {
      credential: () => Effect.succeed({ fingerprint, token: Redacted.make("fixture") }),
      appCredential: () => Effect.succeedNone,
      withRepositoryAccount: (_input, effect) => effect,
      rest: Effect.fnUntraced(function* (input) {
        requests.push(input);
        expect((yield* PinnedGitHubCredential)?.credentialFingerprint).toBe(fingerprint);
        return yield* respond(input);
      }),
    }),
    Effect.provide(
      TestSourceControlHost.layer({
        settings: applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
          sourceControlHosts: { github: { hosts } },
        }),
      }),
    ),
  );
  return {
    reader,
    requests,
    change: (value: string) => {
      fingerprint = value;
    },
  };
});

it.effect("resolves checkout remotes independent of GH_REPO and enforces host and path trust", () =>
  Effect.gen(function* () {
    const { reader } = yield* harness(() => Effect.die("unexpected API call"), {
      "git.example.test": { enabled: true },
      "off.ghe.com": { enabled: false },
    });
    const resolve = (url: string, resolved = "") =>
      reader.resolveRepository({ remotes: `origin\t${url} (fetch)`, resolved });
    vi.stubEnv("GH_REPO", "override/other");
    try {
      expect(yield* resolve("git@github.com:Org/Repo.git")).toEqual(repository);
      expect((yield* resolve("https://git.example.test/org/app"))?.host).toBe("git.example.test");
      expect(
        (yield* resolve("https://work.ghe.com/org/app", "remote.origin.gh-resolved upstream/base"))
          ?.fullName,
      ).toBe("upstream/base");
      for (const url of [
        "https://github.bad.test/org/app",
        "github.com/org/repo",
        "https://github.com/other/../org/app",
        "https://github.com/other\\..\\org/app",
        "https://off.ghe.com/org/app",
        "https://github.com/org/%2F",
        "git@github.com:../repo",
        "git@github.com:org/.",
      ])
        expect(yield* resolve(url)).toBeNull();
      expect(
        yield* resolve("https://github.com/org/app", "remote.origin.gh-resolved ../base"),
      ).toBeNull();
    } finally {
      vi.unstubAllEnvs();
    }
  }),
);

it.effect("bounds requests and output, encodes branch filters and keeps jobs lazy", () =>
  Effect.gen(function* () {
    const { reader, requests } = yield* harness(({ path }) => {
      if (path.endsWith("/jobs?per_page=30"))
        return response({
          total_count: 42,
          jobs: Array.from({ length: 32 }, (_, index) => ({
            id: index + 1,
            name: "job",
            status: "queued",
            html_url: "https://other.test/job",
            steps: Array.from({ length: 35 }, (_, number) => ({
              number,
              name: "test",
              status: "queued",
            })),
          })),
        });
      if (path.includes("/actions/runs?"))
        return response({
          workflow_runs: [
            run,
            ...Array.from({ length: 7 }, () => ({ ...run, html_url: "javascript:alert(1)" })),
          ],
        });
      if (path.endsWith("/deployments?per_page=5"))
        return response(
          Array.from({ length: 8 }, (_, index) => ({
            id: index + 1,
            environment: "test",
            ref: "main",
            sha,
            created_at: stamp,
            updated_at: stamp,
          })),
        );
      if (path.endsWith("/statuses?per_page=1"))
        return response([
          {
            state: "success",
            environment_url: "https://preview.test",
            log_url: "file:///path",
            target_url: "http://other.test",
          },
        ]);
      return response({ default_branch: "main" });
    });
    const first = yield* reader.getRepoStatus(status);
    expect(first.defaultBranchRuns).toEqual(first.currentBranchRuns);
    expect(first.defaultBranchRuns).toHaveLength(5);
    expect(first.currentBranchRuns[0]).toMatchObject({
      headBranch: null,
      actorLogin: "operator",
      htmlUrl: run.html_url,
      workflowName: "Build",
    });
    expect(first.currentBranchRuns[1]?.htmlUrl).toBeNull();
    expect(requests).toHaveLength(2);
    const second = yield* reader.getRepoStatus({
      ...status,
      currentBranch: "feature/a&b",
      includeDeployments: true,
    });
    expect(requests).toHaveLength(10);
    expect(requests.some(({ path }) => path.endsWith("branch=feature%2Fa%26b"))).toBe(true);
    expect(second.deployments).toHaveLength(5);
    expect(second.deployments[0]).toMatchObject({
      state: "success",
      environmentUrl: "https://preview.test",
      logUrl: null,
      targetUrl: null,
    });
    const jobs = yield* reader.getRunJobs(repository, 12);
    expect(jobs).toMatchObject({ totalCount: 42, truncated: true });
    expect(jobs.jobs).toHaveLength(30);
    expect(jobs.jobs[0]?.htmlUrl).toBeNull();
    expect(jobs.jobs[0]?.steps).toHaveLength(30);
    expect(requests.every(({ allowReserve }) => allowReserve === false)).toBe(true);
  }),
);

it.effect(
  "coalesces GETs, honors summary freshness and clears validators across account changes",
  () =>
    Effect.gen(function* () {
      const { reader, requests, change } = yield* harness(({ ifNoneMatch }) =>
        Effect.yieldNow.pipe(
          Effect.andThen(ifNoneMatch ? response(null, 304) : response({ workflow_runs: [run] })),
        ),
      );
      const summary = (maxAge = 0) => reader.getRepoSummary(repository, maxAge);
      const both = yield* Effect.all([summary(), summary()], { concurrency: 2 });
      expect(both[0]).toEqual(both[1]);
      expect(requests).toHaveLength(1);
      expect(requests[0]?.path).toBe("repos/org/repo/actions/runs?per_page=1");
      yield* summary(60_000);
      expect(requests).toHaveLength(1);
      yield* TestClock.adjust(60_000);
      expect((yield* summary(60_000)).latestRun?.id).toBe(12);
      expect(requests[1]?.ifNoneMatch).toBe("validator");
      change("second");
      yield* summary(60_000);
      change("first");
      yield* summary(60_000);
      expect(requests).toHaveLength(4);
      expect(requests.slice(2).every(({ ifNoneMatch }) => ifNoneMatch === undefined)).toBe(true);
    }),
);

it.effect("recovers a missing 304 body once and backs off even for forced refreshes", () =>
  Effect.gen(function* () {
    let count = 0;
    const { reader, requests } = yield* harness(({ host, operation }) => {
      count++;
      if (count === 1) return response(null, 304);
      if (count === 2) return response({ workflow_runs: [run] });
      return Effect.fail(new GitHubApiRateLimitError({ host, operation, retryAt: 60_000 }));
    });
    expect((yield* reader.getRepoSummary(repository, 0)).latestRun?.id).toBe(12);
    expect(requests[1]?.ifNoneMatch).toBeUndefined();
    expect(yield* reader.getRepoStatus(status)).toMatchObject({
      state: "rate_limited",
      rateLimitResetAt: "1970-01-01T00:01:00.000Z",
    });
    yield* reader.getRepoStatus({ ...status, forceRefresh: true });
    expect(requests).toHaveLength(3);
    yield* TestClock.adjust(60_000);
    yield* reader.getRepoStatus(status);
    expect(requests).toHaveLength(4);
  }),
);

it.effect("checks fresh run identity, attempt, head and conclusion before a single POST", () =>
  Effect.gen(function* () {
    let detail = run;
    let code = 201;
    const { reader, requests } = yield* harness(
      ({ method, path, operation, host, ifNoneMatch }) => {
        expect(ifNoneMatch).toBeUndefined();
        if (method !== "POST") {
          expect(path).toBe("repos/org/repo/actions/runs/12");
          return response(detail);
        }
        expect(path).toBe("repos/org/repo/actions/runs/12/rerun-failed-jobs");
        return code === 201
          ? response(null, code)
          : Effect.fail(new GitHubApiResponseError({ host, operation, status: code }));
      },
      { "off.ghe.com": { enabled: false } },
    );
    const rerun = () => reader.rerunFailedJobs(repository, target);
    for (const changed of [
      { id: 13 },
      { run_attempt: 3 },
      { head_sha: "b".repeat(40) },
      { conclusion: "success" },
    ]) {
      detail = { ...run, ...changed };
      expect((yield* rerun()).outcome).toBe("stale");
    }
    expect(requests).toHaveLength(4);
    for (const conclusion of ["failure", "timed_out", "cancelled"]) {
      detail = { ...run, conclusion };
      expect((yield* rerun()).outcome).toBe("accepted");
    }
    for (code of [401, 403, 404, 500])
      expect((yield* rerun()).outcome).toBe(code === 500 ? "failed" : "denied");
    expect(requests.filter(({ method }) => method === "POST")).toHaveLength(7);
    expect(requests.every(({ allowReserve }) => allowReserve === true)).toBe(true);
    const disabledHost = "off.ghe.com";
    expect(
      (yield* reader.rerunFailedJobs(
        { ...repository, host: disabledHost, repositoryUrl: `https://${disabledHost}/org/repo` },
        target,
      )).outcome,
    ).toBe("denied");
  }),
);

it.effect("keeps workflow runs intact when deployments or deployment statuses return 403/404", () =>
  Effect.gen(function* () {
    let statusCode: 403 | 404 | 200 = 403;
    const { reader } = yield* harness(({ host, operation, path }) => {
      if (path.endsWith("/deployments?per_page=5")) {
        if (statusCode === 403)
          return Effect.fail(new GitHubApiResponseError({ host, operation, status: 403 }));
        if (statusCode === 404) return Effect.fail(new GitHubApiNotFoundError({ host, operation }));
        return response([
          {
            id: 7,
            environment: "production",
            ref: "main",
            sha,
            created_at: stamp,
            updated_at: stamp,
          },
        ]);
      }
      if (path.endsWith("/deployments/7/statuses?per_page=1"))
        return Effect.fail(new GitHubApiResponseError({ host, operation, status: 403 }));
      if (path.includes("/actions/runs?")) return response({ workflow_runs: [run] });
      return response({ default_branch: "main" });
    });
    for (const next of [403, 404] as const) {
      statusCode = next;
      const result = yield* reader.getRepoStatus({
        ...status,
        includeDeployments: true,
        forceRefresh: true,
      });
      expect(result.state).toBe("ok");
      expect(result.defaultBranchRuns).toHaveLength(1);
      expect(result.deployments).toEqual([]);
    }
    statusCode = 200;
    const withStatus403 = yield* reader.getRepoStatus({
      ...status,
      includeDeployments: true,
      forceRefresh: true,
    });
    expect(withStatus403.state).toBe("ok");
    expect(withStatus403.deployments).toHaveLength(1);
    expect(withStatus403.deployments[0]).toMatchObject({
      environment: "production",
      state: "unknown",
      environmentUrl: null,
    });
  }),
);

it.effect(
  "falls back to personal credential when GitHub App cannot read a repository without thrashing app validators",
  () =>
    Effect.gen(function* () {
      const seen: Array<{ path: string; fingerprint: string; ifNoneMatch: string | undefined }> =
        [];
      const appRepo = {
        ...repository,
        name: "app-repo",
        fullName: "org/app-repo",
        repositoryUrl: "https://github.com/org/app-repo",
      };
      const reader = yield* make.pipe(
        Effect.provideService(GitHubRest, {
          credential: (_host, options) =>
            Effect.succeed(
              options?.personal === true
                ? {
                    fingerprint: "personal-fp",
                    token: Redacted.make("personal-token"),
                    source: "gh" as const,
                  }
                : {
                    fingerprint: "app-fp",
                    token: Redacted.make("app-token"),
                    source: "app" as const,
                  },
            ),
          appCredential: () => Effect.succeedNone,
          withRepositoryAccount: (_input, effect) => effect,
          rest: Effect.fnUntraced(function* (input) {
            const pinned = yield* PinnedGitHubCredential;
            const fingerprint = pinned?.credentialFingerprint ?? "none";
            seen.push({ path: input.path, fingerprint, ifNoneMatch: input.ifNoneMatch });
            if (input.path.includes("org/repo") && fingerprint === "app-fp") {
              return yield* new GitHubApiNotFoundError({
                host: input.host,
                operation: input.operation,
              });
            }
            return yield* input.ifNoneMatch
              ? response(null, 304)
              : response({ workflow_runs: [run] });
          }),
        }),
        Effect.provide(TestSourceControlHost.layer({ settings: DEFAULT_SERVER_SETTINGS })),
      );
      expect((yield* reader.getRepoSummary(appRepo, 0)).state).toBe("ok");
      const summary = yield* reader.getRepoSummary(repository, 0);
      expect(summary.state).toBe("ok");
      expect(summary.latestRun?.id).toBe(12);
      expect((yield* reader.getRepoSummary(appRepo, 0)).state).toBe("ok");
      expect(seen.map((item) => [item.fingerprint, item.ifNoneMatch])).toEqual([
        ["app-fp", undefined],
        ["app-fp", undefined],
        ["personal-fp", undefined],
        ["app-fp", "validator"],
      ]);
    }),
);

it.effect(
  "evicts old validators and refuses an untrusted host even with a previously resolved identity",
  () =>
    Effect.gen(function* () {
      const { reader, requests } = yield* harness(() => response({ jobs: [], total_count: 0 }));
      for (let id = 1; id <= 101; id++) yield* reader.getRunJobs(repository, id);
      yield* reader.getRunJobs(repository, 101);
      yield* reader.getRunJobs(repository, 1);
      expect(requests.at(-2)?.ifNoneMatch).toBe("validator");
      expect(requests.at(-1)?.ifNoneMatch).toBeUndefined();
      const host = "untrusted.test";
      const result = yield* reader.getRepoSummary(
        { ...repository, host, repositoryUrl: `https://${host}/org/repo` },
        0,
      );
      expect(result.state).toBe("unavailable");
      expect(requests).toHaveLength(103);
    }),
);

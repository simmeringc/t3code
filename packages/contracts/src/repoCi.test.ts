import { expect, it } from "@effect/vitest";
import * as Schema from "effect/Schema";
import {
  CiGetRepoStatusInput,
  CiGetRunJobsInput,
  CiListAllReposStatusInput,
  CiRerunFailedJobsInput,
  RepoCiRepositoryIdentity,
  RepoCiRunJob,
  RepoCiHttpsUrl,
} from "./repoCi.ts";

const status = Schema.decodeSync(CiGetRepoStatusInput);
const list = Schema.decodeUnknownSync(CiListAllReposStatusInput);
const jobs = Schema.decodeSync(CiGetRunJobsInput);
const rerun = Schema.decodeSync(CiRerunFailedJobsInput);
const checkRerun = Schema.decodeOption(CiRerunFailedJobsInput);
const isIdentity = Schema.is(RepoCiRepositoryIdentity);
const isHttps = Schema.is(RepoCiHttpsUrl);
const isSteps = Schema.is(RepoCiRunJob.fields.steps);

it("keeps API routes, hosts and repository identities out of client input", () => {
  const checkout = { projectId: "active" };
  const injected = {
    host: "other.test",
    owner: "other",
    name: "other",
    repositoryUrl: "https://other.test",
    url: "https://other.test",
    path: "override",
  };
  expect(status({ ...checkout, ...injected })).toEqual(checkout);
  expect(list(injected)).toEqual({});
  expect(jobs({ ...checkout, ...injected, runId: 1 })).toEqual({ ...checkout, runId: 1 });
  const target = { ...checkout, runId: 1, runAttempt: 2, headSha: "a".repeat(40) };
  expect(rerun({ ...target, ...injected })).toEqual(target);
  for (const invalid of [{ runId: 0 }, { runId: 1.5 }, { runAttempt: -1 }, { headSha: "short" }]) {
    expect(checkRerun({ ...target, ...invalid })._tag).toBe("None");
  }
});

it("requires a consistent HTTPS repository identity and bounds steps", () => {
  const identity = {
    host: "github.com",
    owner: "org",
    name: "repo",
    fullName: "org/repo",
    repositoryUrl: "https://github.com/org/repo",
  };
  expect(isIdentity(identity)).toBe(true);
  for (const invalid of [
    { name: ".." },
    { fullName: "other/repo" },
    { repositoryUrl: "https://elsewhere.test/org/repo" },
    { host: "github.com/path", repositoryUrl: "https://github.com/path/org/repo" },
  ]) {
    expect(isIdentity({ ...identity, ...invalid })).toBe(false);
  }
  for (const url of [
    "http://example.test",
    "https://user@example.test",
    "javascript:void(0)",
    "file:///path",
    "https:///example.test",
  ])
    expect(isHttps(url)).toBe(false);
  const step = { number: 1, name: "check", status: "queued", conclusion: null };
  expect(isSteps(Array.from({ length: 31 }, () => step))).toBe(false);
});

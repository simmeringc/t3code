import { expect, it } from "vite-plus/test";
import { createPrivacyMasker } from "./privacyMask.ts";

const config = { enabled: true, maskPaths: true };
const mask = createPrivacyMasker(config);

it("aliases structured labels by kind and stable identity, independent of display text", () => {
  const raw = "confidential-client";
  const examples = {
    project: /^Project [A-Z][a-z]+$/,
    thread: /^Thread \d{2}$/,
    group: /^Group \d{2}$/,
    branch: /^branch-\d{2}$/,
    repo: /^org-\d{2}\/repo-\d{2}$/,
    pullRequest: /^Pull Request #\d{2}$/,
    issue: /^Issue #\d{2}$/,
    environment: /^Environment \d{2}$/,
  };
  const off = createPrivacyMasker({ ...config, enabled: false });
  for (const kind of Object.keys(examples) as (keyof typeof examples)[]) {
    const alias = mask[kind](raw, "stable-id");
    expect(alias).toMatch(examples[kind]);
    expect(alias).toBe(createPrivacyMasker(config)[kind]("renamed", "stable-id"));
    expect(off[kind](raw, "stable-id")).toBe(raw);
  }
});

it("numbers colliding labels in stable ID order without mutating the catalog", () => {
  const ids = Array.from({ length: 300 }, (_, index) => String(index).padStart(3, "0"));
  const reversed = Object.freeze([...ids].reverse());
  const forward = createPrivacyMasker(config, { knownProjectIds: ids, knownThreadIds: ids });
  const backward = createPrivacyMasker(config, {
    knownProjectIds: reversed,
    knownThreadIds: [...reversed, ...ids],
  });
  for (const kind of ["project", "thread"] as const) {
    const aliases = ids.map((id) => forward[kind]("same name", id));
    expect(new Set(aliases).size).toBe(ids.length);
    expect(aliases).toEqual(ids.map((id) => backward[kind]("same name", id)));
    const peers = ids.filter((id) => mask[kind](id) === mask[kind]("000"));
    expect(forward[kind](peers[0]!)).toBe(mask[kind]("000"));
    expect(forward[kind](peers[1]!)).toBe(`${mask[kind]("000")} 2`);
  }
  expect(new Set(ids.map((id) => forward.path("/root", id))).size).toBe(ids.length);
});

it("rebuilds workspace, worktree and remote locations solely from aliases", () => {
  const root = "/Users/private-user/Client Work/confidential";
  const tree = "/Volumes/secure/other-branch";
  const remote = "https://private.example/internal/app/pull/452?query=private#secret";
  const slug = "internal/app";
  const project = mask.project("private", "p").toLowerCase().replaceAll(" ", "-");
  expect(mask.path(root, "p", root)).toBe(`~/workspace/${project}`);
  expect(mask.path(`${root}/`, "p", root)).toBe(`~/workspace/${project}`);
  expect(mask.path("C:\\Client Work\\confidential\\", "p", "C:/Client Work/confidential")).toBe(
    `~/workspace/${project}`,
  );
  expect(mask.path(tree, "p", root)).toMatch(/^~\/workspace\/project-[a-z]+\/worktree-\d{2}$/);
  expect(mask.path("")).toBe("");
  expect(mask.path("   ")).toBe("   ");
  expect(mask.url("")).toBe("");
  expect(mask.branch("")).toBe("");
  expect(mask.branch("   ")).toBe("   ");
  expect(mask.url(remote, slug)).toBe(`https://example.invalid/${mask.repo(slug)}`);
  for (const options of [
    { ...config, enabled: false },
    { ...config, maskPaths: false },
  ]) {
    const other = createPrivacyMasker(options);
    expect(other.path(tree, "p", root)).toBe(tree);
    expect(other.url(remote)).toBe(remote);
    expect(other.repo(slug)).toBe(options.enabled ? mask.repo(slug) : slug);
  }
});

it("replaces overlapping literal fields in dialogs once and respects the path opt-out", () => {
  const project = "demo[1]+";
  const thread = `${project} (release)`;
  const path = `/workspace/${project}`;
  const text = `${thread} in ${project} on main at ${path} (${project})`;
  const tokens = [
    { kind: "project", value: project, id: "p" },
    { kind: "thread", value: thread, id: "t" },
    { kind: "branch", value: "main" },
    { kind: "path", value: path, projectId: "p" },
    { kind: "thread", value: "Project" },
    { kind: "group", value: "" },
  ] as const;
  const expected = (location: string) =>
    `${mask.thread(thread, "t")} in ${mask.project(project, "p")} on ${mask.branch("main")} at ${location} (${mask.project(project, "p")})`;
  expect(mask.text(text, tokens)).toBe(expected(mask.path(path, "p")));
  expect(createPrivacyMasker({ ...config, maskPaths: false }).text(text, tokens)).toBe(
    expected(path),
  );
  expect(createPrivacyMasker({ ...config, enabled: false }).text(text, tokens)).toBe(text);
});

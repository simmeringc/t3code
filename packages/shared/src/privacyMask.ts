export interface PrivacyMaskConfig {
  readonly enabled: boolean;
  readonly maskPaths: boolean;
}

type EntityKind =
  | "project"
  | "thread"
  | "group"
  | "branch"
  | "repo"
  | "pullRequest"
  | "issue"
  | "environment"
  | "worktree";

export type PrivacyMaskCatalog = {
  readonly [Kind in EntityKind as `known${Capitalize<Kind>}Ids`]?: readonly string[];
};

const projectNames = [
  "Atlas",
  "Beacon",
  "Cedar",
  "Delta",
  "Ember",
  "Frost",
  "Grove",
  "Harbor",
  "Iris",
  "Jasper",
  "Kite",
  "Lunar",
  "Maple",
  "Nova",
  "Orbit",
  "Pine",
];

function baseAlias(kind: EntityKind, id: string): string {
  const key = `${kind}\0${id}`;
  let hash = 2166136261;
  for (let index = 0; index < key.length; index++) {
    hash = Math.imul(hash ^ key.charCodeAt(index), 16777619) >>> 0;
  }
  const number = String(1 + (hash % 99)).padStart(2, "0");
  switch (kind) {
    case "project":
      return `Project ${projectNames[hash % projectNames.length]}`;
    case "thread":
      return `Thread ${number}`;
    case "group":
      return `Group ${number}`;
    case "branch":
      return `branch-${number}`;
    case "repo":
      return `org-${number}/repo-${number}`;
    case "pullRequest":
      return `Pull Request #${number}`;
    case "issue":
      return `Issue #${number}`;
    case "environment":
      return `Environment ${number}`;
    case "worktree":
      return `worktree-${number}`;
  }
}

function normalizePathForComparison(value: string): string {
  const normalized = value.replaceAll("\\", "/");
  if (/^\/+$/.test(normalized)) return "/";
  if (/^[A-Za-z]:\/+$/.test(normalized)) return `${normalized.slice(0, 2)}/`;
  return normalized.replace(/\/+$/, "");
}

export function createPrivacyLabelMasker(
  { enabled }: PrivacyMaskConfig,
  kind: EntityKind,
  knownIds?: readonly string[],
): (value: string, stableId?: string) => string {
  if (!enabled) return (value) => value;
  if (!knownIds?.length) {
    return (value: string, id?: string) => {
      if (id === undefined && value.trim() === "") return value;
      return baseAlias(kind, id ?? value);
    };
  }
  const counts = new Map<string, number>();
  const aliases = new Map<string, string>();
  const separator = kind === "branch" || kind === "repo" || kind === "worktree" ? "-" : " ";
  for (const id of [...new Set(knownIds)].sort()) {
    const base = baseAlias(kind, id);
    const count = (counts.get(base) ?? 0) + 1;
    counts.set(base, count);
    aliases.set(id, count === 1 ? base : `${base}${separator}${count}`);
  }
  return (value: string, id?: string) => {
    if (id === undefined && value.trim() === "") return value;
    const stableId = id ?? value;
    return aliases.get(stableId) ?? baseAlias(kind, stableId);
  };
}

export type PrivacyTextToken =
  | {
      readonly kind: Exclude<EntityKind, "worktree"> | "url";
      readonly value: string;
      readonly id?: string;
    }
  | {
      readonly kind: "path";
      readonly value: string;
      readonly projectId?: string;
      readonly root?: string;
    };

// Replace known literal fields only, longest first, without reprocessing generated aliases.
export function maskPrivacyText(text: string, replacements: ReadonlyMap<string, string>) {
  const keys = [...replacements.keys()].filter(Boolean).sort((a, b) => b.length - a.length);
  if (!keys.length) return text;
  const pattern = keys.map((key) => key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
  return text.replace(new RegExp(pattern, "gu"), (value) => replacements.get(value) ?? value);
}

export function createPrivacyMasker(config: PrivacyMaskConfig, catalog: PrivacyMaskCatalog = {}) {
  const { enabled, maskPaths } = config;
  const label = (kind: EntityKind, ids?: readonly string[]) =>
    createPrivacyLabelMasker(config, kind, ids);
  const labels = {
    project: label("project", catalog.knownProjectIds),
    thread: label("thread", catalog.knownThreadIds),
    group: label("group", catalog.knownGroupIds),
    branch: label("branch", catalog.knownBranchIds),
    repo: label("repo", catalog.knownRepoIds),
    pullRequest: label("pullRequest", catalog.knownPullRequestIds),
    issue: label("issue", catalog.knownIssueIds),
    environment: label("environment", catalog.knownEnvironmentIds),
  };
  const worktree = label("worktree", catalog.knownWorktreeIds);
  function path(value: string, projectId?: string, root = value) {
    if (!enabled || !maskPaths || value.trim() === "") return value;
    const normalizedValue = normalizePathForComparison(value);
    const normalizedRoot = normalizePathForComparison(root);
    const workspace = `~/workspace/${labels
      .project(projectId ?? normalizedRoot)
      .toLowerCase()
      .replaceAll(" ", "-")}`;
    return normalizedValue === normalizedRoot
      ? workspace
      : `${workspace}/${worktree(normalizedValue)}`;
  }
  function url(value: string, repoId = value) {
    if (!enabled || !maskPaths || value.trim() === "") return value;
    return `https://example.invalid/${labels.repo(repoId)}`;
  }
  const fields = { ...labels, url };
  function text(value: string, tokens: readonly PrivacyTextToken[]) {
    if (!enabled) return value;
    const replacements = new Map<string, string>();
    for (const token of tokens) {
      const masked =
        token.kind === "path"
          ? path(token.value, token.projectId, token.root)
          : fields[token.kind](token.value, token.id);
      replacements.set(token.value, masked);
    }
    return maskPrivacyText(value, replacements);
  }
  return { enabled, maskPaths, ...fields, path, text };
}

export type PrivacyMasker = ReturnType<typeof createPrivacyMasker>;

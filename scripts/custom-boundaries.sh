#!/usr/bin/env bash
set -euo pipefail

# Authoritative Git-based provenance and seam-boundary checker for branch `custom`
# vs upstream `pingdotgg/t3code`. Never drifts from the real commit graph.

REPO_ROOT="$(git rev-parse --show-toplevel)"
cd "$REPO_ROOT"

UPSTREAM_REF="${T3_UPSTREAM_REF:-upstream/main}"
CLEANUP_TMP_DIR=""
trap 'if [ -n "$CLEANUP_TMP_DIR" ]; then rm -rf "$CLEANUP_TMP_DIR"; fi' EXIT

usage() {
  cat <<'EOF'
Usage:
  ./scripts/custom-boundaries.sh [--summary]
      List all CUSTOM-ONLY and CUSTOM-SEAM files on HEAD relative to upstream.

  ./scripts/custom-boundaries.sh [--strict-upstream] <path...>
      Classify each file as CUSTOM-ONLY, CUSTOM-SEAM (with commits & hunk headers),
      or PURE-UPSTREAM. With --strict-upstream, exit 2 if any path is custom/seam.

  ./scripts/custom-boundaries.sh --overlap [target-ref]
      Show CUSTOM-SEAM files and CUSTOM-ONLY paths that collide with target-ref
      (default: upstream/main) before running an update-t3 rebase.

  ./scripts/custom-boundaries.sh --verify-preserved <before-ref> [new-base-ref]
      Compare custom files on <before-ref> against HEAD after a rebase to flag
      any custom-only file or upstream seam that was dropped or clobbered.

  ./scripts/custom-boundaries.sh --verify-inventory
      Verify every CUSTOM-ONLY and CUSTOM-SEAM source file is tracked in
      AGENTS.override.md Section 2.
EOF
}

resolve_base() {
  local head_ref="${1:-HEAD}"
  local target_ref="${2:-$UPSTREAM_REF}"
  git merge-base "$head_ref" "$target_ref"
}

normalize_path() {
  local raw="$1"
  raw="${raw#"$REPO_ROOT"/}"
  raw="${raw#./}"
  printf '%s\n' "$raw"
}

cmd_summary() {
  local base
  base="$(resolve_base HEAD "$UPSTREAM_REF")"
  local base_short head_short
  base_short="$(git rev-parse --short "$base")"
  head_short="$(git rev-parse --short HEAD)"

  local custom_only custom_seams only_count seam_count
  custom_only="$(git diff --name-only --diff-filter=A "$base..HEAD" | sort)"
  custom_seams="$(git diff --name-only --diff-filter=MRT "$base..HEAD" | sort)"
  only_count="$(printf '%s\n' "$custom_only" | sed '/^$/d' | wc -l | tr -d ' ')"
  seam_count="$(printf '%s\n' "$custom_seams" | sed '/^$/d' | wc -l | tr -d ' ')"

  echo "==> Custom Boundaries (HEAD $head_short vs base $base_short from $UPSTREAM_REF)"
  echo ""
  echo "CUSTOM-ONLY files ($only_count) — 100% local; never file upstream bugs here:"
  if [ "$only_count" -gt 0 ]; then
    printf '%s\n' "$custom_only" | sed 's/^/  + /'
  else
    echo "  (none)"
  fi
  echo ""
  echo "CUSTOM-SEAM files ($seam_count) — upstream files with local wire-ups:"
  if [ "$seam_count" -gt 0 ]; then
    printf '%s\n' "$custom_seams" | sed 's/^/  ~ /'
  else
    echo "  (none)"
  fi
}

cmd_check_paths() {
  local strict="$1"
  shift
  local base
  base="$(resolve_base HEAD "$UPSTREAM_REF")"
  local base_short
  base_short="$(git rev-parse --short "$base")"
  local found_custom=0

  local raw path status
  for raw in "$@"; do
    path="$(normalize_path "$raw")"
    status="$(git diff --name-status "$base..HEAD" -- "$path" | awk 'NR==1 { print $1 }')"
    case "$status" in
      A*)
        found_custom=1
        echo "[CUSTOM-ONLY] $path"
        echo "  Base: absent from $UPSTREAM_REF (merge-base $base_short)"
        echo "  Action: local custom file — fix on custom via t3-custom-upgrades; NEVER file as an upstream bug/PR."
        ;;
      M*|R*|T*)
        found_custom=1
        echo "[CUSTOM-SEAM] $path"
        echo "  Commits on custom since $base_short:"
        git log --oneline "$base..HEAD" -- "$path" | sed 's/^/    /'
        echo "  Custom hunk headers:"
        git diff -U0 "$base..HEAD" -- "$path" | grep -E '^@@ ' | sed 's/^/    /'
        echo "  Action: inspect 'git show $UPSTREAM_REF:$path' to prove any upstream bug exists outside custom hunks."
        ;;
      *)
        if git cat-file -e "$UPSTREAM_REF:$path" 2>/dev/null; then
          echo "[PURE-UPSTREAM] $path"
          echo "  Action: untouched on custom — safe candidate for upstream/main reproduction."
        else
          echo "[UNTRACKED/UNKNOWN] $path"
          echo "  Action: not present in $UPSTREAM_REF or committed custom diff; check git status."
        fi
        ;;
    esac
  done

  if [ "$strict" -eq 1 ] && [ "$found_custom" -eq 1 ]; then
    echo ""
    echo "STOP (--strict-upstream): one or more paths are CUSTOM-ONLY or CUSTOM-SEAM." >&2
    exit 2
  fi
}

cmd_overlap() {
  local target="${1:-$UPSTREAM_REF}"
  local base
  base="$(resolve_base HEAD "$target")"
  local base_short target_short
  base_short="$(git rev-parse --short "$base")"
  target_short="$(git rev-parse --short "$target")"

  local tmp_dir
  tmp_dir="$(mktemp -d)"
  CLEANUP_TMP_DIR="$tmp_dir"

  git diff --name-only --diff-filter=A "$base..HEAD" | sort >"$tmp_dir/custom_only"
  git diff --name-only --diff-filter=MRT "$base..HEAD" | sort >"$tmp_dir/custom_seams"
  git diff --name-only "$base..$target" | sort >"$tmp_dir/upstream_changed"
  git diff --name-only --diff-filter=A "$base..$target" | sort >"$tmp_dir/upstream_added"

  local seam_hits path_hits
  seam_hits="$(comm -12 "$tmp_dir/custom_seams" "$tmp_dir/upstream_changed")"
  path_hits="$(comm -12 "$tmp_dir/custom_only" "$tmp_dir/upstream_added")"

  echo "==> Rebase Overlap Radar (base $base_short -> target $target [$target_short])"
  echo ""
  echo "CUSTOM-SEAM collisions (touched on BOTH custom and upstream — inspect every hunk):"
  if [ -n "$seam_hits" ]; then
    printf '%s\n' "$seam_hits" | sed 's/^/  ! /'
  else
    echo "  (none)"
  fi
  echo ""
  echo "CUSTOM-ONLY path collisions (upstream added a file at the same path):"
  if [ -n "$path_hits" ]; then
    printf '%s\n' "$path_hits" | sed 's/^/  ! /'
  else
    echo "  (none)"
  fi
}

cmd_verify_preserved() {
  local before_ref="${1:?missing <before-ref>}"
  local new_base_ref="${2:-$UPSTREAM_REF}"

  local old_base new_base
  old_base="$(git merge-base "$before_ref" HEAD)"
  new_base="$(git merge-base HEAD "$new_base_ref")"

  local tmp_dir
  tmp_dir="$(mktemp -d)"
  CLEANUP_TMP_DIR="$tmp_dir"

  git diff --name-only --diff-filter=A "$old_base..$before_ref" | sort >"$tmp_dir/old_only"
  git diff --name-only --diff-filter=MRT "$old_base..$before_ref" | sort >"$tmp_dir/old_seams"
  git diff --name-only --diff-filter=A "$new_base..HEAD" | sort >"$tmp_dir/new_only"
  git diff --name-only --diff-filter=MRT "$new_base..HEAD" | sort >"$tmp_dir/new_seams"

  local missing_only missing_seams
  missing_only="$(comm -23 "$tmp_dir/old_only" "$tmp_dir/new_only")"
  missing_seams="$(comm -23 "$tmp_dir/old_seams" "$tmp_dir/new_seams")"

  echo "==> Post-Rebase Zero-Clobber Check ($before_ref -> HEAD)"
  local dropped=0
  if [ -n "$missing_only" ]; then
    dropped=1
    echo ""
    echo "Missing CUSTOM-ONLY files (confirm each was intentionally retired/upstreamed):"
    printf '%s\n' "$missing_only" | sed 's/^/  - /'
  fi
  if [ -n "$missing_seams" ]; then
    dropped=1
    echo ""
    echo "Missing CUSTOM-SEAM edits (confirm each was intentionally replaced upstream):"
    printf '%s\n' "$missing_seams" | sed 's/^/  - /'
  fi
  if [ "$dropped" -eq 0 ]; then
    echo "OK: all CUSTOM-ONLY files and CUSTOM-SEAM edits from $before_ref are preserved on HEAD."
  else
    exit 3
  fi
}

cmd_verify_inventory() {
  local base
  base="$(resolve_base HEAD "$UPSTREAM_REF")"
  python3 - "$REPO_ROOT" "$base" <<'PY'
import fnmatch
import re
import subprocess
import sys
from pathlib import Path

root = Path(sys.argv[1])
base = sys.argv[2]
override = (root / "AGENTS.override.md").read_text(encoding="utf-8")

section2 = override
m = re.search(r"^## 2\..*?(?=^## 3\.)", override, flags=re.S | re.M)
if m:
    section2 = m.group(0)

def expand_braces(pattern: str) -> list[str]:
    match = re.search(r"\{([^{}]+)\}", pattern)
    if not match:
        return [pattern]
    out: list[str] = []
    prefix = pattern[: match.start()]
    suffix = pattern[match.end() :]
    for part in match.group(1).split(","):
        out.extend(expand_braces(prefix + part.strip() + suffix))
    return out

raw_tokens = re.findall(r"`([^`\n]+)`", section2)
patterns: list[str] = []
for tok in raw_tokens:
    tok = tok.strip()
    if "/" not in tok and "." not in tok:
        continue
    if tok.startswith(("~/", "/Applications/", "v0.", "http", "t3code://", "pingdotgg/")):
        continue
    patterns.extend(expand_braces(tok))

diff_out = subprocess.check_output(
    ["git", "diff", "--name-status", base],
    cwd=root,
    text=True,
)
untracked_out = subprocess.check_output(
    ["git", "ls-files", "--others", "--exclude-standard"],
    cwd=root,
    text=True,
)

ignored_exact = {
    "AGENTS.override.md",
    "apps/web/src/routeTree.gen.ts",
}

entries: list[tuple[str, str]] = []
for line in diff_out.splitlines():
    if not line.strip():
        continue
    parts = line.split("\t")
    entries.append((parts[0], parts[-1]))
for line in untracked_out.splitlines():
    if line.strip():
        entries.append(("A", line.strip()))

missing: list[tuple[str, str]] = []
checked = 0
for status, path in entries:
    if path in ignored_exact or path.startswith("docs/custom/"):
        continue
    if re.search(r"\.(browser\.)?test\.[cm]?[jt]sx?$", path):
        continue
    checked += 1
    kind = "CUSTOM-ONLY" if status.startswith("A") else "CUSTOM-SEAM"
    matched = False
    basename = Path(path).name
    for pat in patterns:
        if pat.endswith("/") and path.startswith(pat):
            matched = True
            break
        if fnmatch.fnmatch(path, pat) or fnmatch.fnmatch(basename, pat):
            matched = True
            break
    if not matched:
        missing.append((kind, path))

if missing:
    print(f"DRIFT: {len(missing)} custom file(s) not listed in AGENTS.override.md Section 2:")
    for kind, path in missing:
        print(f"  [{kind}] {path}")
    sys.exit(4)

print(f"OK: all {checked} custom/seam source files are accounted for in AGENTS.override.md Section 2.")
PY
}

if [ $# -eq 0 ]; then
  cmd_summary
  exit 0
fi

case "$1" in
  -h|--help)
    usage
    ;;
  --summary)
    cmd_summary
    ;;
  --overlap)
    shift
    cmd_overlap "${1:-$UPSTREAM_REF}"
    ;;
  --verify-preserved)
    shift
    if [ $# -lt 1 ]; then
      echo "error: --verify-preserved requires <before-ref>" >&2
      exit 1
    fi
    cmd_verify_preserved "$1" "${2:-$UPSTREAM_REF}"
    ;;
  --verify-inventory)
    cmd_verify_inventory
    ;;
  --strict-upstream)
    shift
    if [ $# -lt 1 ]; then
      echo "error: --strict-upstream requires at least one path" >&2
      exit 1
    fi
    cmd_check_paths 1 "$@"
    ;;
  *)
    cmd_check_paths 0 "$@"
    ;;
esac

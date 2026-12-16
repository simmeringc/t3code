# Local Data Source & Integration Trial Worksheet

Use this before wiring a new local data source (for example, Antigravity/Claude/Codex/Grok session files, provider usage endpoints, or OS port/process tables) into T3's backend.

## 1. Source Inventory & Safety Boundary

- **Target source:** Exact file path(s), CLI command, or local API endpoint.
- **Read-only guarantee:** Confirm zero writes to provider state, caches, credentials, or `~/.t3/userdata/statev2.sqlite`.
- **Credential & secret handling:** Confirm no tokens/keys are logged, exposed over unauthenticated routes, or committed to tests/fixtures.
- **Platform & remote behavior:** How does it behave on macOS local vs. linked/remote Linux environments?

## 2. Accuracy & Edge-Case Matrix

Verify against real read-only samples (keep captured fixtures synthetic and scrubbed):

| Case                                | Expected behavior                                                                   |
| ----------------------------------- | ----------------------------------------------------------------------------------- |
| Normal active session / port        | Exact parsed fields, timestamps, attribution (project/provider/model/PID)           |
| Missing or unauthenticated source   | Explicit `unavailable` / hidden state — never silently reported as `0% used`        |
| Stale or rotated cache / log file   | Clear staleness indicator; bounded file read size; safe against partial JSONL lines |
| High volume (many sessions / ports) | Bounded memory, incremental/cached reads, no event-loop stalls                      |
| Multiple accounts / worktrees       | Accurate grouping and attribution without double-counting                           |

## 3. Decision

Record whether the source is accurate, fast, and safe enough to wire into `apps/server`, along with fallback behavior when the upstream CLI changes its local file format. Link the outcome in the owning feature plan and [plans/README.md](../README.md).

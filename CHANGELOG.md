# Changelog

## v1.1.0

### Engine & speed
- Added a 64 MiB zero-unsafe LRU file and SHA-256 cache inside `agy-pulse-worker` with immediate invalidation on `pulse_mutate`.
- Added automatic outline fallback in `pulse_read_files` when a multi-file read exceeds the inline budget, while keeping full content accessible via `ref://spill/...`.
- Added structured output compaction (`[pulse-digest]`) for large diffs, markdown, and build logs, plus a 150 ms stream-close grace window for background grandchildren.
- Defaulted `pulse_search` `glob` pattern to `**/*` and added parallel `commands[]` batch execution (1–16 commands) in `pulse_exec`.
- Synced per-model Antigravity context limits (including Gemini 4 Neon at 512K) and fixed stale `running` activities left behind after sidecar restarts.

### Sidecar panel
- Added the **Turns** tab with a full-width per-reply analytics chart (`Total`, `Output`, `Cost`), per-chat reply grouping with expandable internal steps, worked duration, and tokens saved.
- Redesigned **Usage** with an `Instructions` / `Chat` / `Free` context breakdown bar, 3-tier orb pressure fractures and boiling physics (80% / 90% / 95%+), flush Turn usage rows, two-column **Quotas**, and two-column **Tokens saved**.
- Upgraded **Activity** with mini-terminal command output, Git-style diff highlighting for edits, richer read/search/mutate previews, and smooth collapse/expand transitions.
- Polished **Settings** labels and updated the installation guide in `README.md`.

## v1.0.0

- Initial public release: persistent zero-unsafe Rust worker (`agy-pulse-worker`), 7 lazy-loaded `pulse_*` MCP tools, `SessionStart`/`PreInvocation`/`PreToolUse` hooks, CLI mode for `/swarm`, and the live React Sidecar panel.

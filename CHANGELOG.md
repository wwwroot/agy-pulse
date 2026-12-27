# Changelog

## v1.2.2

### Turn statistics bar
- Added a zero-token per-turn statistics bar rendered below each final AI reply via the `PostInvocation` hook (`metadata.user_markdown` with an empty `systemMessage`), keeping model context and prompt cache completely untouched.
- Added four minimalist display styles (`Unified dock`, `Soft surface`, `Segmented chips`, `Plain footer`) that inherit Antigravity's active theme tokens (`--foreground`, neutral borders/surfaces) and color-code cache-hit rates using Pulse's sidecar thresholds.
- Added configurable **Shown figures** (`Turn cost`, `Total tokens`, `Output tokens`, `Tokens saved`, `Cache-hit rate`, `Worked time`, `Context window`, `Model steps`) matching the **Turn usage** card 1:1, plus an optional **Click bar to open Pulse** toggle (`sidecar://agy-pulse/pulse/`).

### Sidecar Settings redesign
- Redesigned the Pulse **Settings** tab to match Antigravity's native layout with a flush-left responsive sidebar (`General`, `Appearance`, `Safety`, `Runtime`, `About`) that automatically collapses into an icon-only rail on narrow side panels.
- Switched Settings groups to border-only transparent cards inheriting Antigravity host CSS variables (`--background`, `--sidebar`, `--border`, `--primary`), with live session data previews in **Appearance**.
- Replaced the manual Save/Discard toolbar with full auto-save (immediate for toggles/selections, debounced with validation for numeric inputs) and moved **Reset to defaults** alongside version and update controls in **About**.

## v1.2.1

### Antigravity v2.43.0 compatibility
- Added MCP tool `annotations` (`readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`) to all seven tools in `src/mcp/tools.ts`, so `pulse_read_files`, `pulse_search`, and `pulse_read_doc` qualify for automatic approval in Antigravity Auto mode.
- Added `Gemini Helium` pricing support, aligned Settings cost-rate presets and display labels (`Gemini Neon`, `Gemini Helium`, `Gemini Carbon`, `Gemini Hydrogen`, `Claude Sonnet 5.5`, `Claude Opus 5.5`) with the current Antigravity catalog in `src/shared/pricing.ts`, and added the `Extra` thinking effort label in `src/server/context-window.ts`.
- Switched light-mode toast background and border tokens in `src/client/terminal.module.css` to inherit host `--card` and `--border` variables for custom `/theme` palettes.
- Documented Antigravity Workspace Trust (Restricted Mode) and synced local hook review behavior in `README.md` and `skills/agy-pulse/SKILL.md`.

### CI & Release pipeline
- Switched macOS worker release builds (`darwin-arm64` and `darwin-x64`) in `.github/workflows/release.yml` to cross-compile on `ubuntu-latest` with `cargo-zigbuild`, avoiding GitHub Actions macOS arm64 runner capacity timeouts.
- Updated `.github/workflows/ci.yml` to run macOS verification on `macos-15-intel` as non-blocking (`continue-on-error: true`) while keeping Linux and Windows checks required.

## v1.2.0

### Direct inline runtimes & persistent REPLs
- Added direct inline `code` execution to `pulse_exec` with `shell: "python"` and `shell: "node"`, piping scripts straight to the interpreter without OS shell startup or quoting overhead.
- Added persistent per-conversation stateful sessions (`shell: "python-repl"` and `shell: "node-repl"`) with framed JSON IPC, automatic idle reaping (15 min), LRU cap, timeout auto-recycle, and `reset_repl: true` support so loaded binaries, imports, and variables stay warm across turns.
- Updated `rules/AGENTS.md` and `pulse_exec` formatting (`repl=new|warm|reset`) so agents automatically prefer direct runtimes and stateful REPLs over quoted shell one-liners.

## v1.1.3

### Rust engine & search
- Added a zero-unsafe in-memory workspace tree index (`tree_index.rs`) with 5-second TTL and automatic invalidation on file mutations to accelerate repeated `glob`, `fuzzy`, and `grep` calls.
- Added `max_depth` support and root-anchored shallow pruning (`./*`) to `pulse_search` `glob`, plus a `MAX_GLOB_VARIANTS` guard.
- Added `line_numbers` toggle for `grep` `content`/`definitions` modes and `hitByteOffset` reporting on clipped long match lines (>1 KB) for direct `view: "hex"` continuation.

### Mutations, updater & settings
- Added zero-leftover per-file concurrent write locking (`PulseWriteGuard`) across `write`, `edit`, and `replace` operations, with stale lock reclamation and automatic exclusion from workspace walks.
- Added `resume_if_satisfied` support for `pulse_mutate` `action: "batch"` so retried `copy`/`move`/`remove` batches report `already_satisfied` instead of failing.
- Added automatic stale staging directory cleanup (`reclaimStaleUpdateArtifacts`) in `self-updater.ts` and a two-step confirmation (`Defaults` -> `Confirm reset`) in **Settings**.

## v1.1.2

### Updates & distribution
- Added a daily background GitHub Releases update checker (`Check for GitHub updates` toggle + manual **Check updates** button in **Settings -> Runtime**) with a non-intrusive update banner in the Sidecar panel.
- Added a one-click SHA-256-verified self-updater (`POST /api/update/install`) powered by prebuilt runtime bundles (`agy-pulse-runtime-v*.tar.gz`) published via GitHub Actions with `SHA256SUMS.txt` and build provenance attestations, preserving user `mcp_config.json` and `hooks.json` customizations.
- Added `npm run update-plugin` (`node scripts/install.mjs update`) and `npm run package-release` scripts.

### Antigravity v2.40.0 compatibility & resilience
- Hardened Windows two-slash (`file://C:/...`) and encoded-colon (`file:///c%3A/...`) drive URI normalization across workspace resolution, session hooks, and sidecar UI while preserving UNC shares (`file://server/share`).
- Added `ENOSPC` / `EDQUOT` emergency spill reclaim and partial-file cleanup in `SpillStore` so low-disk cleanup commands remain unblocked and leave zero orphan files.
- Synced `SKILL.md` for all four panel views (`Usage`, `Turns`, `Activity`, `Settings`) and v2.40.0 inline sidebar navigation, and added an AI-assisted one-prompt install option to `README.md`.

## v1.1.1

### Sidecar panel
- Surfaced provider/host `ERROR` and `CANCELED` step outcomes directly from `transcript.jsonl` on parent chat replies, nested steps, chart bars, and an automatic `Errors` filter pill in **Turns**.
- Added 4-tier semantic coloring for **Cache hit %** (`>= 80%` green, `50–79%` amber, `20–49%` orange, `< 20%` red) across **Context window**, **Turn usage**, and **Turns**.
- Added `Load more` pagination (`20` replies per page) to **Turns** history.
- Redesigned Turn and step rows with a flush left gutter ID column (`#N` / step number) separated by a vertical hairline and a deeper recessed step drawer.
- Updated the **Turn usage** card header to show cumulative chat totals instead of repeating the latest reply.
- Added multi-compaction cycle tracking (`compactionCount` & `compactions[]`) with a soft `Compacted ×N` badge, mini full-orb cycle indicators under the Context Window orb, uniform ledger row spacing, and removed the inner clip gap on the fluid orb.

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

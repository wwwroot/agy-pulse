<div align="center">
  <img src="assets/logo-motion.svg" alt="Antigravity Pulse logo" width="84" height="84" />
  <h1>Antigravity Pulse</h1>
</div>

`agy-pulse` is a local plugin for Google Antigravity. It handles file reads, search, git inspection, edits, document parsing, and shell execution inside a persistent zero-unsafe Rust worker. Inline MCP replies stay under 9.4 KB, anything larger spills to disk under `ref://spill/...`, and the sidecar panel shows live context usage, turn history, quotas, and tool activity.

## Install into Google Antigravity

You need Google Antigravity and Node.js 20+. Rust (`cargo`) is optional: `npm run build` compiles `agy-pulse-worker` locally when `cargo` is installed, or fetches the matching prebuilt binary from GitHub Releases.

### Option A: Ask Antigravity AI to install it

Paste this into any Google Antigravity chat:

```text
Install the agy-pulse plugin from https://github.com/wwwroot/agy-pulse into my Google Antigravity plugins folder, build it, and run npm run doctor to verify everything passes.
```

After Antigravity finishes, restart it (or run Reload Window), make sure `agy-pulse` is enabled under Plugins in the sidebar, and click Pulse to open the panel.

### Option B: Manual install

#### 1. Clone, build, and install

Windows (PowerShell), macOS, or Linux:

```bash
git clone https://github.com/wwwroot/agy-pulse.git
cd agy-pulse
npm install
npm run build
npm run install-plugin
```

`npm run install-plugin` copies the compiled plugin into `~/.gemini/config/plugins/agy-pulse` so Antigravity loads it in every project. To install only for one repository, run `node scripts/install.mjs --project` inside that repo.

#### 2. Verify the installation

```bash
npm run doctor
```

You should see `All 7 checks passed.` If an older install left a stale MCP entry behind, run:

```bash
node scripts/install.mjs doctor --repair
```

#### 3. Open it in Antigravity

1. Restart Antigravity (or run Reload Window).
2. Open Plugins in Antigravity and verify `agy-pulse` is enabled.
3. Click Pulse in the side panel to view live context usage and activity.

### Update or uninstall

- One-click update: Pulse checks GitHub Releases once a day (toggleable in Settings -> Check for GitHub updates) and shows an Update now banner when a new release is available. Clicking it downloads the SHA-256-verified runtime bundle, cleans stale staging folders, and updates the installed plugin. Reload Antigravity afterwards.
- CLI update: run `npm run update-plugin` inside your cloned repo (pass `--check` to check without modifying files), then reload Antigravity.
- Uninstall: delete `~/.gemini/config/plugins/agy-pulse` (or `.agents/plugins/agy-pulse` for a project install) and reload Antigravity.
- Installer options: `config --tool-loading lazy|hybrid|eager` sets MCP tool loading (defaults to `lazy` so Antigravity does not evict tools when many plugins are installed). `config --tool-guard on|off` toggles the `PreToolUse` hook that routes built-in workspace calls to `pulse_*`.

## Sidecar panel

<div align="center">
  <img src="assets/sidecar-panel.png" alt="Antigravity Pulse sidecar Usage panel" width="520" />
</div>

The sidecar panel (`sidecar://agy-pulse/pulse/`) updates live across four tabs:

- Usage: switches between This chat and This project. Displays the live Context Window fill orb with per-model limits (`Instructions`, `Chat`, `Free`), recent per-reply Turn usage, Gemini and Claude/GPT quota bars, and a Tokens saved breakdown.
- Turns: per-reply analytics chart (`Total`, `Output`, `Cost`) with expandable chat replies grouped alongside their internal agent steps, duration, and tokens saved.
- Activity: running background jobs, filterable tool history (`All`, `Running`, `Errors`, `Read`, `Search`, `Mutate`, `Exec`, `Spilled`), mini-terminal command output, unified diff previews for edits, stdin forwarding, and inline spill paging.
- Settings: Antigravity-native sidebar layout (`General`, `Appearance`, `Safety`, `Runtime`, `About`) with automatic saving, responsive icon-rail collapse, **Turn statistics bar** customization (4 styles, selectable per-turn figures including `Tokens saved`, live session preview, and optional click-to-open Pulse link), safety guards, execution limits, custom model cost rates, and update/reset controls.
- Turn statistics bar: renders a compact, zero-token per-turn telemetry strip below each final AI reply via `PostInvocation` (`metadata.user_markdown`) without entering the model's context window.

## MCP tools

| Tool | What it does |
| --- | --- |
| `pulse_read_files` | Batch reads (1 to 32 files), structural outlines (20 languages), single-symbol fetches, stat, and hex |
| `pulse_search` | `.gitignore`-aware `glob` (with `max_depth` and shallow root pruning), `fuzzy` lookup, 5-mode `grep` (with `line_numbers` and `hitByteOffset` on clipped lines), and compact `git_status` / `git_diff` |
| `pulse_mutate` | Atomic edit and write with per-file concurrent write locking, optional compare-and-swap (`expected_revision`), diff preview, workspace `replace`, and resumable `batch` ops (`resume_if_satisfied`) |
| `pulse_read_doc` | Native `CSV`, `TSV`, `DOCX`, and `PDF` pagination inside Rust |
| `pulse_exec` | Shell execution (single command, parallel `commands[]`, direct inline `code` via `python`/`node`, or persistent stateful `python-repl`/`node-repl` sessions), passing-log folding, JSON/build digests, and background timeout promotion |
| `pulse_job` | Blocking output wait (`wait: true`), stdin forwarding, status, and process-tree kill for background jobs |
| `pulse_result` | Line-bounded paging and regex search over `ref://spill/...` files, plus live session stats and host MCP diagnostics |

Key engine behaviors:

- 64 MiB LRU file cache and workspace tree index: the Rust worker caches file contents, SHA-256 hashes, and directory snapshots in memory, invalidating affected paths on every mutation. Re-reading an unchanged range or symbol in the same conversation returns a one-line `[Unchanged]` notice.
- Per-file write locking: mutations acquire an advisory lock with automatic cleanup on drop so concurrent writers cannot clobber each other or leave lock files behind.
- Auto-outline on overflow: when a multi-file read exceeds the inline budget, large code files fall back to structural outlines while full content stays available through spill paging.
- Compact shell and JSON output: passing test and build logs fold down, valid JSON between 8 KiB and 2 MiB collapses into a `[JSON Digest]`, and commands approaching Antigravity's 180s MCP timeout promote to background jobs at 165s.
- Direct inline runtimes and stateful REPLs: `pulse_exec` can pipe inline `code` directly to `python` or `node` without shell quoting overhead, or run persistent per-conversation `python-repl` and `node-repl` sessions so loaded files, imports, and helper functions stay warm in memory across calls.
- Multi-workspace hooks: `SessionStart` and `PreInvocation` bind each conversation to its own workspace roots so parallel chats in different repositories do not mix state.
- Swarm workers: Antigravity does not expose plugin MCP servers inside `/swarm` workers, so the hook points workers at the CLI interface instead:

```bash
node ~/.gemini/config/plugins/agy-pulse/sidecars/pulse/dist/mcp-server.mjs --cli <read|outline|search|mutate|doc|exec|job|result|quotas|doctor> --cwd <repo> --session <id>
```

## Safety guards

- Workspace jail: path validation runs in both Node.js and Rust. Cross-drive paths, drive-less POSIX paths on Windows, and symlink escapes fail with `effectState: "none"`.
- Credential Fence (on by default): blocks reads, writes, git inspection, and shell commands targeting `.ssh`, `.aws`, `.azure`, `.config/gcloud`, `.kube`, `.docker/config.json`, `.netrc`, `.git-credentials`, `.npmrc`, `.pypirc`, private keys, service-account JSONs, and `.env` files, while allowing `.env.example`, `.env.sample`, `.env.template`, `.env.dist`, and `.env.schema`.
- Download Guard (off by default): optional toggle in Settings that blocks disk-writing CLI downloads (`curl -o/-O/>`, `wget`, `Invoke-WebRequest -OutFile`).
- Workspace Trust and synced hooks: Antigravity blocks local hooks and MCP servers in untrusted folders (Restricted Mode), and pauses newly synced plugins with local hooks until reviewed. If session snapshots or the Tool Guard do not run, trust the workspace folder and approve Pulse's hooks when prompted.

## Development

```bash
npm run typecheck
npm run build
npm test
npm run stress:quick
```

## License

[MIT](LICENSE)

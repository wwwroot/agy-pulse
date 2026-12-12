<div align="center">
  <img src="assets/logo-motion.svg" alt="agy-pulse logo" width="84" height="84" />
  <h1>agy-pulse</h1>
  <p>Fast Rust workspace tools, smaller MCP payloads, and a live usage panel for Google Antigravity.</p>
</div>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/pulse-motion.svg" />
  <source media="(prefers-color-scheme: light)" srcset="assets/pulse-motion-light.svg" />
  <img alt="agy-pulse architecture overview" src="assets/pulse-motion.svg" />
</picture>

`agy-pulse` is a local plugin for Google Antigravity. It runs file reads, search, git diffs, edits, document parsing, and shell commands through a persistent zero-unsafe Rust worker, keeps inline MCP responses under 9.4 KB (spilling anything larger to disk under `ref://spill/...`), and shows live context usage, turn history, quotas, and tool activity in a side panel.

## Install into Google Antigravity

**Requirements:** Google Antigravity and Node.js 20+. Rust (`cargo`) is optional: `npm run build` compiles `agy-pulse-worker` locally when `cargo` is available, or downloads the matching prebuilt binary from GitHub Releases when it is not.

### Option A — Ask Antigravity AI to install it (easiest)

Just paste this message into any **Google Antigravity** chat:

```text
Install the agy-pulse plugin from https://github.com/wwwroot/agy-pulse into my Google Antigravity plugins folder, build it, and run npm run doctor to verify everything passes.
```

Once Antigravity finishes, restart Antigravity (or run **Reload Window**), confirm `agy-pulse` is enabled under **Plugins** in the sidebar, and click **Pulse** to open the panel.

### Option B — Manual install (terminal)

#### 1. Clone, build, and install

**Windows (PowerShell):**

```powershell
git clone https://github.com/wwwroot/agy-pulse.git
cd agy-pulse
npm install
npm run build
npm run install-plugin
```

**macOS / Linux:**

```bash
git clone https://github.com/wwwroot/agy-pulse.git
cd agy-pulse
npm install
npm run build
npm run install-plugin
```

`npm run install-plugin` copies the compiled plugin into `~/.gemini/config/plugins/agy-pulse` so Antigravity loads it automatically for every project. (Want it only in one repo? Run `node scripts/install.mjs --project` inside that repo instead.)

### 2. Verify the installation

```bash
npm run doctor
```

You should see `All 7 checks passed.` If an older install left a stale MCP entry behind, run:

```bash
node scripts/install.mjs doctor --repair
```

### 3. Open it in Antigravity

1. Restart Antigravity (or run **Reload Window**).
2. Open **Plugins** in Antigravity and confirm `agy-pulse` is enabled.
3. Click **Pulse** in the side panel (or ask your agent to open Pulse) to see live context usage and activity.

### Update or uninstall

- **One-click update (recommended):** Pulse quietly checks GitHub Releases once per day (toggleable in **Settings -> Check for GitHub updates**) and shows an **Update now** banner whenever a new release ships — clicking it downloads the SHA-256-verified runtime bundle and updates your plugin in seconds (just reload Antigravity afterwards).
- **CLI update:** run `npm run update-plugin` inside your cloned repo (`--check` to check without modifying files), then reload Antigravity.
- **Uninstall:** delete `~/.gemini/config/plugins/agy-pulse` (or `.agents/plugins/agy-pulse` for a project-only install) and reload Antigravity.
- **Installer options:** `config --tool-loading lazy|hybrid|eager` changes MCP tool loading (default is `lazy` so Antigravity does not evict tools when many plugins are installed); `config --tool-guard on|off` toggles the `PreToolUse` guard that routes built-in workspace calls to `pulse_*`.

## Sidecar panel

<div align="center">
  <img src="assets/sidecar-panel.png" alt="agy-pulse Sidecar Usage panel" width="520" />
</div>

The Sidecar panel (`sidecar://agy-pulse/pulse/`) updates live across four tabs:

- **Usage:** Switches between **This chat** and **This project**. Shows the live Context Window fill orb (with per-model limits, `Instructions` / `Chat` / `Free` breakdown, and 80% / 90% / 95% pressure fractures), recent per-reply **Turn usage**, two-column **Gemini** and **Claude & GPT** quota bars, and **Tokens saved** with a breakdown by mechanism.
- **Turns:** Full per-reply analytics chart (`Total`, `Output`, `Cost`) plus expandable chat replies grouped with their internal agent steps, worked duration, and tokens saved.
- **Activity:** Live running jobs, filterable tool history (`All`, `Running`, `Errors`, `Read`, `Search`, `Mutate`, `Exec`, `Spilled`), mini-terminal command output, Git-style diff previews for edits, stdin forwarding, and inline spill paging.
- **Settings:** Default shell, Google AI subscription plan (`Plus`, `Pro`, `Ultra 5x`, `Ultra 20x`, or hidden), safety toggles, and collapsible sections for advanced limits and per-model cost rate overrides.

## MCP tools

| Tool | What it does |
| --- | --- |
| `pulse_read_files` | Batch reads (1 to 32 files), structural outlines (20 languages), single-symbol fetches, stat, and hex |
| `pulse_search` | `.gitignore`-aware `glob` (defaults to `**/*`), `fuzzy` lookup, 5-mode `grep`, and compact `git_status` / `git_diff` |
| `pulse_mutate` | Atomic edit/write with optional compare-and-swap (`expected_revision`), diff preview, workspace `replace`, and `batch` file ops |
| `pulse_read_doc` | Native `CSV`, `TSV`, `DOCX`, and `PDF` pagination inside Rust without helper scripts |
| `pulse_exec` | Shell execution (single command or parallel `commands[]`), passing-log folding, JSON/build digests, and background timeout promotion |
| `pulse_job` | Blocking output wait (`wait: true`), stdin forwarding, status, and process-tree kill for background jobs |
| `pulse_result` | Line-bounded paging and regex search over `ref://spill/...` files, plus live session stats and health diagnostics |

Key engine behaviors:

- **64 MiB LRU cache & read dedup:** The Rust worker caches file contents and SHA-256 hashes in memory (invalidated immediately on mutation). Re-reading an unchanged range or symbol in the same conversation returns a one-line `[Unchanged]` notice.
- **Auto-outline on overflow:** When a multi-file read exceeds the inline budget, large code files fall back to structural outlines automatically while keeping full content available via spill paging.
- **Compact shell & JSON output:** Passing test/build noise folds down, valid JSON between 8 KiB and 2 MiB collapses into a `[JSON Digest]`, and commands approaching Antigravity's 180s MCP timeout promote to background jobs at 165s.
- **Multi-workspace hooks:** `SessionStart` and `PreInvocation` bind each conversation to its own workspace roots so parallel chats in different repos stay isolated.

## Benchmarks and trade-offs

Measured A/B across seven tasks on a 210-file Rust repository (Windows 11, stdio JSON-RPC MCP, tokens estimated at `ceil(bytes / 4)`):

| Task | Without `agy-pulse` | With `agy-pulse` | Payload delta | Trips | Wall time |
| --- | --- | --- | --- | --- | --- |
| Repo discovery (`**/*`) | 8,232 B (~2,058 tok) | 3,531 B (~883 tok) | -57.1% | 1 to 1 | 4.3 ms to 117.4 ms |
| Codebase search (type symbol in `*.rs`) | 7,605 B (~1,902 tok) | 1,753 B (~439 tok) | -76.9% | 1 to 2 | 10.1 ms to 8.8 ms |
| API inspection (8 Rust files) | 361,091 B (~90,273 tok) | 11,971 B (~2,993 tok) | -96.7% | 8 to 2 | 0.4 ms to 8.8 ms |
| Re-reading 4 seen files (45 lines each) | 6,566 B (~1,642 tok) | 643 B (~161 tok) | -90.2% | 4 to 1 | 0.2 ms to 1.3 ms |
| Small single file (406 B `Cargo.toml`) | 406 B (~102 tok) | 603 B (~151 tok) | +48.5% | 1 to 1 | 0.1 ms to 1.1 ms |
| Warm `cargo test` (single crate) | 1,641 B (~411 tok) | 1,036 B (~259 tok) | -36.9% | 1 to 1 | 192.9 ms to 601.8 ms |
| Large JSON (`cargo metadata --no-deps`) | 35,900 B (~8,975 tok) | 10,651 B (~2,663 tok) | -70.3% | 1 to 2 | 36.4 ms to ~225 ms |
| **Total (7 tasks)** | **421,441 B (~105,363 tok)** | **30,192 B (~7,548 tok)** | **-92.8%** | **17 to 10** | **244.4 ms to ~960 ms** |

Trade-offs to keep in mind:

- **Tiny single-file reads** under ~600 bytes add ~197 bytes of path and revision metadata; batching related files spreads that header across the call.
- **Windows shell startup:** `pulse_exec` pays PowerShell startup (~400 ms) on Windows, so one-off tiny shell commands have higher local latency, though keeping ~98K tokens out of the prompt outweighs that on real agent turns.
- **Swarm workers:** Antigravity does not expose plugin MCP servers inside `/swarm` workers. The hook automatically points workers at the CLI interface so they can still use the same engine:

```bash
node ~/.gemini/config/plugins/agy-pulse/sidecars/pulse/dist/mcp-server.mjs --cli <read|outline|search|mutate|doc|exec|job|result|quotas|doctor> --cwd <repo> --session <id>
```

## Safety guards

- **Workspace jail:** Path validation runs in both Node.js and Rust. Cross-drive paths, drive-less POSIX paths on Windows, and symlink escapes fail with `effectState: "none"`.
- **Credential Fence (on by default):** Blocks reads, writes, git inspection, and shell commands targeting `.ssh`, `.aws`, `.azure`, `.config/gcloud`, `.kube`, `.docker/config.json`, `.netrc`, `.git-credentials`, `.npmrc`, `.pypirc`, private keys, service-account JSONs, and `.env` files (while allowing `.env.example`, `.env.sample`, `.env.template`, `.env.dist`, and `.env.schema`).
- **Download Guard (off by default):** Can be enabled in Settings to block disk-writing CLI downloads (`curl -o/-O/>`, `wget`, `Invoke-WebRequest -OutFile`).

## Development

```bash
npm run typecheck
npm run build
npm test
npm run stress:quick
```

## License

[MIT](LICENSE)

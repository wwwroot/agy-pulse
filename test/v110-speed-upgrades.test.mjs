import assert from 'node:assert/strict'
import { copyFileSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { ConfigStore } from '../src/server/config.ts'
import { readConversationContextUsage, resolveModelContextLimit } from '../src/server/context-window.ts'
import { OpsEngine } from '../src/server/ops-engine.ts'
import { compactStructuredOutput } from '../src/server/output-compactor.ts'
import { RustWorker } from '../src/server/rust-worker.ts'
import { SessionManager } from '../src/server/session-manager.ts'
import { SpillStore } from '../src/server/spill-store.ts'

const REPO_ROOT = join(import.meta.dirname, '..')
const MCP_DIST = join(REPO_ROOT, 'sidecars', 'pulse', 'dist', 'mcp-server.mjs')
const WORKER_BIN_NAME = process.platform === 'win32' ? 'agy-pulse-worker.exe' : 'agy-pulse-worker'
const DIST_WORKER_BIN = join(REPO_ROOT, 'sidecars', 'pulse', 'dist', WORKER_BIN_NAME)

function makeTempDir(label) {
  return mkdtempSync(join(tmpdir(), `agy-pulse-v110-${label}-`))
}

describe('v1.1.0 Speed & Anti-Bloat Upgrades', () => {
  it('compactStructuredOutput classifies diff, markdown, buildlog, and flat outputs cleanly within budget', () => {
    // 1. Unified diff
    const diffLines = ['diff --git a/src/a.ts b/src/a.ts', '--- a/src/a.ts', '+++ b/src/a.ts', '@@ -1,3 +1,50 @@']
    for (let i = 0; i < 80; i++) diffLines.push(`+const line_${i} = ${i} // added line payload`)
    const diffRes = compactStructuredOutput(diffLines.join('\n'), 900)
    assert.equal(diffRes.truncated, true)
    assert.equal(diffRes.kind, 'diff')
    assert.match(diffRes.text, /\[pulse-digest: diff/)
    assert.match(diffRes.text, /src\/a\.ts \(\+80\/-0\)/)
    assert.ok(Buffer.byteLength(diffRes.text, 'utf8') <= 960)

    // 2. Markdown TOC with line numbers
    const mdLines = []
    for (let i = 1; i <= 12; i++) {
      mdLines.push(`## Section ${i}`)
      mdLines.push('Paragraph body content '.repeat(15))
    }
    const mdRes = compactStructuredOutput(mdLines.join('\n'), 900)
    assert.equal(mdRes.truncated, true)
    assert.equal(mdRes.kind, 'markdown')
    assert.match(mdRes.text, /\[pulse-digest: markdown/)
    assert.match(mdRes.text, /L1: ## Section 1/)

    // 3. Build log with warnings/errors
    const logLines = []
    for (let i = 0; i < 60; i++) logLines.push(`step ${i}: processing module ok`)
    logLines.push('ERROR: missing shader binding at slot 3')
    logLines.push('WARNING: deprecated texture format')
    logLines.push('FAIL: render_pipeline_test failed')
    for (let i = 0; i < 40; i++) logLines.push(`cleanup line ${i}`)
    const logRes = compactStructuredOutput(logLines.join('\n'), 900)
    assert.equal(logRes.truncated, true)
    assert.equal(logRes.kind, 'buildlog')
    assert.match(logRes.text, /\[pulse-digest: log/)
    assert.match(logRes.text, /missing shader binding/)

    // 4. Raw JSON left untouched for buildJsonDigest
    const bigJson = JSON.stringify({ items: Array.from({ length: 100 }, (_, i) => ({ id: i, v: 'x'.repeat(30) })) })
    const jsonRes = compactStructuredOutput(bigJson, 500)
    assert.equal(jsonRes.truncated, true)
    assert.equal(jsonRes.kind, 'flat')
    assert.ok(jsonRes.text.startsWith('{'))
  })

  it('OpsEngine.readFiles auto-outlines oversized code files while preserving full spill text', async () => {
    const root = makeTempDir('auto-outline')
    const dataDir = makeTempDir('auto-outline-data')
    try {
      const lines = ['export class ShaderPipeline {']
      for (let i = 0; i < 90; i++) {
        lines.push(`  renderPass_${i}(input: number): number {`)
        lines.push(`    const weight = input * ${i + 1} + 0.123456789 // padding to exceed inline budget`)
        lines.push(`    return weight + ${i}`)
        lines.push('  }')
      }
      lines.push('}')
      const bigTs = join(root, 'shader_pipeline.ts')
      writeFileSync(bigTs, lines.join('\n'), 'utf8')

      const configStore = new ConfigStore(dataDir)
      configStore.update({ maxInlineBytes: 2_400 })
      const spillStore = new SpillStore(dataDir, () => configStore.get())
      const sessionManager = new SessionManager(dataDir, () => configStore.get())
      const rustWorker = new RustWorker()
      const ops = new OpsEngine({
        configStore,
        spillStore,
        sessionManager,
        rustWorker,
        getWorkspaceRoots: () => [root],
      })

      try {
        const outcome = await ops.readFiles({ files: [{ path: bigTs }] })
        assert.equal(outcome.status, 'completed')
        assert.ok(outcome.refId, 'full text should be stored in SpillStore')
        assert.equal(outcome.items.length, 1)
        const item = outcome.items[0]
        assert.equal(item.view, 'outline', 'overflowing full code read should auto-downgrade to outline')
        assert.match(item.content, /ShaderPipeline/)
        assert.match(item.content, /auto-outline on overflow/)
      } finally {
        rustWorker.dispose()
      }
    } finally {
      rmSync(root, { recursive: true, force: true })
      rmSync(dataDir, { recursive: true, force: true })
    }
  })

  it('RustWorker 64 MiB LRU file cache serves warm reads/greps and invalidates immediately on mutate', async () => {
    const root = makeTempDir('lru-cache')
    const binDir = process.platform === 'win32' ? makeTempDir('lru-bin') : undefined
    const activeBin = binDir ? join(binDir, WORKER_BIN_NAME) : DIST_WORKER_BIN
    if (binDir) copyFileSync(DIST_WORKER_BIN, activeBin)
    try {
      const target = join(root, 'cached.ts')
      writeFileSync(target, 'export function alpha() { return 1 }\n', 'utf8')
      const worker = new RustWorker(activeBin)
      const opts = { roots: [root], credentialFence: true, maxInlineBytes: 7_800 }
      try {
        const r1 = await worker.invoke('read_files', { files: [{ path: target }] }, opts)
        assert.equal(r1.ok, true)
        const rev1 = r1.result.items[0].revision

        // Warm read should hit LRU cache and return identical revision & content
        const r2 = await worker.invoke('read_files', { files: [{ path: target }] }, opts)
        assert.equal(r2.ok, true)
        assert.equal(r2.result.items[0].revision, rev1)

        // Mutate via worker -> must immediately invalidate cache
        const m = await worker.invoke(
          'edit',
          { path: target, expectedRevision: rev1, edits: [{ oldText: 'return 1', newText: 'return 42' }] },
          opts,
        )
        assert.equal(m.ok, true, JSON.stringify(m))

        // Subsequent read & grep must see the new content immediately
        const r3 = await worker.invoke('read_files', { files: [{ path: target }] }, opts)
        assert.equal(r3.ok, true)
        assert.notEqual(r3.result.items[0].revision, rev1)
        assert.match(r3.result.items[0].content, /return 42/)

        const g = await worker.invoke('grep', { pattern: 'return 42', outputMode: 'content' }, opts)
        assert.equal(g.ok, true)
        assert.equal(g.result.totalMatched, 1)
      } finally {
        worker.dispose()
      }
    } finally {
      try {
        rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
      } catch {}
      if (binDir) {
        try {
          rmSync(binDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
        } catch {}
      }
    }
  })

  it('MCP tools support default glob pattern "**/*" and parallel batch pulse_exec commands[]', async () => {
    const root = makeTempDir('mcp-v110')
    const dataDir = makeTempDir('mcp-v110-data')
    try {
      mkdirSync(join(root, 'sub'), { recursive: true })
      writeFileSync(join(root, 'a.txt'), 'hello\n', 'utf8')
      writeFileSync(join(root, 'sub', 'b.txt'), 'world\n', 'utf8')

      const transport = new StdioClientTransport({
        command: process.execPath,
        args: [MCP_DIST],
        cwd: root,
        env: {
          ...process.env,
          AGY_PULSE_DATA_DIR: dataDir,
          AGY_PULSE_WORKSPACE_ROOT: root,
        },
      })
      const client = new Client({ name: 'v110-test', version: '1.1.1' })
      await client.connect(transport)
      try {
        // 1. pulse_search(action="glob") without pattern defaults to "**/*"
        const globRes = await client.callTool({
          name: 'pulse_search',
          arguments: { action: 'glob', path: root },
        })
        assert.equal(Boolean(globRes.isError), false)
        const globText = globRes.content[0].text
        assert.match(globText, /a\.txt/)
        assert.match(globText, /sub\/b\.txt/)

        // 2. pulse_exec with parallel commands[]
        const batchRes = await client.callTool({
          name: 'pulse_exec',
          arguments: {
            description: 'Parallel batch test commands',
            commands: ['echo batch-one', 'echo batch-two'],
          },
        })
        assert.equal(Boolean(batchRes.isError), false)
        const batchText = batchRes.content[0].text
        assert.match(batchText, /\[pulse_exec:batch\]/)
        assert.match(batchText, /total=2 ok=2 failed=0/)
        assert.match(batchText, /batch-one/)
        assert.match(batchText, /batch-two/)

        // 3. pulse_exec rejects commands[] + run_in_background: true
        const invalidRes = await client.callTool({
          name: 'pulse_exec',
          arguments: {
            description: 'Invalid batch background',
            commands: ['echo nope'],
            run_in_background: true,
          },
        })
        assert.equal(Boolean(invalidRes.isError), true)
      } finally {
        await client.close()
      }
    } finally {
      rmSync(root, { recursive: true, force: true })
      rmSync(dataDir, { recursive: true, force: true })
    }
  })

  it('resolveModelContextLimit matches Antigravity per-model limits (Gemini 4 Neon 512K vs Carbon/3.x 1M)', () => {
    const neon = resolveModelContextLimit('gemini-4-neon-medium')
    assert.equal(neon.limit, 512_000)
    assert.equal(neon.estimated, false)

    const neonHigh = resolveModelContextLimit('gemini-4-neon-high')
    assert.equal(neonHigh.limit, 512_000)

    const carbon = resolveModelContextLimit('gemini-4-carbon-high')
    assert.equal(carbon.limit, 1_000_000)

    const hydrogen = resolveModelContextLimit('gemini-4-hydrogen-medium')
    assert.equal(hydrogen.limit, 1_000_000)

    const claude = resolveModelContextLimit('claude-sonnet-5.5')
    assert.equal(claude.limit, 200_000)
  })

  it('parseConversationTranscript groups multiple PLANNER_RESPONSE steps under each USER_INPUT reply', () => {
    const dir = makeTempDir('chat-turns')
    try {
      const tFile = join(dir, 'transcript.jsonl')
      const lines = [
        JSON.stringify({ type: 'USER_INPUT', created_at: '2026-12-09T01:00:00Z', content: '<USER_REQUEST>\nFirst question\n</USER_REQUEST>' }),
        JSON.stringify({ type: 'PLANNER_RESPONSE', model: 'gemini-4-neon-medium', created_at: '2026-12-09T01:00:02Z', input_tokens: 10_000, cache_read_tokens: 0, output_tokens: 300 }),
        JSON.stringify({ type: 'PLANNER_RESPONSE', model: 'gemini-4-neon-medium', created_at: '2026-12-09T01:00:05Z', input_tokens: 1_000, cache_read_tokens: 10_300, output_tokens: 500 }),
        JSON.stringify({ type: 'USER_INPUT', created_at: '2026-12-09T01:01:00Z', content: '<USER_REQUEST>\nSecond question\n</USER_REQUEST>' }),
        JSON.stringify({ type: 'PLANNER_RESPONSE', model: 'gemini-4-neon-medium', created_at: '2026-12-09T01:01:03Z', input_tokens: 500, cache_read_tokens: 11_800, output_tokens: 400 }),
      ]
      writeFileSync(tFile, `${lines.join('\n')}\n`, 'utf8')
      const usage = readConversationContextUsage('conv-chat-turns', dir, tFile)
      assert.ok(usage)
      assert.equal(usage.available, true)
      assert.equal(usage.turnCount, 3)
      assert.ok(Array.isArray(usage.chatTurns))
      assert.equal(usage.chatTurns.length, 2)
      assert.equal(usage.chatTurns[0].index, 1)
      assert.equal(usage.chatTurns[0].promptPreview, 'First question')
      assert.equal(usage.chatTurns[0].stepCount, 2)
      assert.equal(usage.chatTurns[0].steps.length, 2)
      assert.equal(usage.chatTurns[0].outputTokens, 800)
      assert.equal(usage.chatTurns[1].index, 2)
      assert.equal(usage.chatTurns[1].promptPreview, 'Second question')
      assert.equal(usage.chatTurns[1].stepCount, 1)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('parseConversationTranscript captures provider ERROR and CANCELED status on steps and chat replies', () => {
    const dir = makeTempDir('chat-errors')
    try {
      const tFile = join(dir, 'transcript.jsonl')
      const lines = [
        JSON.stringify({ type: 'USER_INPUT', created_at: '2026-12-09T13:23:00Z', content: '<USER_REQUEST>\nCheck textures\n</USER_REQUEST>' }),
        JSON.stringify({ type: 'PLANNER_RESPONSE', status: 'DONE', model: 'gemini-4-neon-medium', created_at: '2026-12-09T13:23:10Z', input_tokens: 20_000, cache_read_tokens: 0, output_tokens: 300 }),
        JSON.stringify({ type: 'PLANNER_RESPONSE', status: 'ERROR', error: 'response stopped due to an unspecified provider reason', model: 'gemini-4-neon-medium', created_at: '2026-12-09T13:26:57Z', input_tokens: 2_789, cache_read_tokens: 60_255, output_tokens: 13_779 }),
        JSON.stringify({ type: 'PLANNER_RESPONSE', status: 'CANCELED', model: 'gemini-4-neon-medium', created_at: '2026-12-09T13:35:12Z', input_tokens: 63_044, cache_read_tokens: 0, output_tokens: 2_985 }),
      ]
      writeFileSync(tFile, `${lines.join('\n')}\n`, 'utf8')
      const usage = readConversationContextUsage('conv-chat-errors', dir, tFile)
      assert.ok(usage)
      assert.equal(usage.chatTurns.length, 1)
      const reply = usage.chatTurns[0]
      assert.equal(reply.errorCount, 1)
      assert.equal(reply.canceledCount, 1)
      assert.equal(reply.lastError, 'response stopped due to an unspecified provider reason')
      assert.equal(reply.steps[1].status, 'ERROR')
      assert.equal(reply.steps[1].error, 'response stopped due to an unspecified provider reason')
      assert.equal(reply.steps[2].status, 'CANCELED')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

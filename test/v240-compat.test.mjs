import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'
import { uriToPathClient } from '../src/client/utils/api.ts'
import { normalizeTerminalConfig, validateConfigPatch } from '../src/server/config.ts'
import {
  installReleaseUpdate,
  parseSha256Sums,
  verifySha256,
} from '../src/server/self-updater.ts'
import { SpillStore } from '../src/server/spill-store.ts'
import { compareSemver, UpdateChecker } from '../src/server/update-checker.ts'
import { fileUriToFsPath, normalizeFileUri } from '../src/shared/paths.ts'

const tempDirs = []
function makeTempDir(prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

after(() => {
  for (const dir of tempDirs) {
    try {
      rmSync(dir, { recursive: true, force: true })
    } catch {
      // Ignore cleanup errors on Windows.
    }
  }
})

describe('v2.40.0 Windows two-slash file:// drive URI normalization', () => {
  it('normalizes two-slash and encoded-colon Windows drive URIs without breaking UNC shares', () => {
    assert.equal(normalizeFileUri('file://C:/My%20Project/repo'), 'file:///C:/My%20Project/repo')
    assert.equal(normalizeFileUri('file://e%3A/RISET/app'), 'file:///E:/RISET/app')
    assert.equal(normalizeFileUri('file:///d%3a/code/my%20repo'), 'file:///D:/code/my%20repo')
    assert.equal(normalizeFileUri('file://localhost/c%3A/work'), 'file://localhost/C:/work')
    // Real UNC share must stay untouched (not mistaken for a drive letter).
    assert.equal(normalizeFileUri('file://fileserver/share/repo'), 'file://fileserver/share/repo')
  })

  it('converts two-slash Windows drive URIs with spaces and preserves UNC paths', () => {
    assert.equal(
      fileUriToFsPath('file://C:/Users/Pilgrim/My%20Project', 'win32'),
      'C:\\Users\\Pilgrim\\My Project',
    )
    assert.equal(
      fileUriToFsPath('file://e%3A/RISET/agy-pulse', 'win32'),
      'E:\\RISET\\agy-pulse',
    )
    assert.equal(
      fileUriToFsPath('file:///c%3A/Program%20Files/Test', 'win32'),
      'C:\\Program Files\\Test',
    )
    assert.equal(
      fileUriToFsPath('file://fileserver/share/my%20repo', 'win32'),
      '\\\\fileserver\\share\\my repo',
    )
    assert.equal(
      fileUriToFsPath('file:///home/dev/my%20repo', 'linux'),
      '/home/dev/my repo',
    )
  })

  it('normalizes two-slash drive URIs in browser-side uriToPathClient', () => {
    assert.equal(uriToPathClient('file://C:/Users/My%20Project'), 'C:/Users/My Project')
    assert.equal(uriToPathClient('file://e%3A/RISET/app'), 'E:/RISET/app')
    assert.equal(uriToPathClient('file:///c%3A/work/dir'), 'C:/work/dir')
    assert.equal(uriToPathClient('file://fileserver/share/docs'), '//fileserver/share/docs')
  })
})

describe('SpillStore ENOSPC disk-full emergency reclaim', () => {
  it('reclaims older spills on ENOSPC, cleans partial files, and retries cleanly', () => {
    const dataDir = makeTempDir('agy-pulse-enospc-retry-')
    // Seed 2 existing spills first using normal writes.
    const seedStore = new SpillStore(dataDir)
    const old1 = seedStore.save({ stdout: 'A'.repeat(4096), stderr: '', meta: { tool: 'pulse_exec' } })
    const old2 = seedStore.save({ stdout: 'B'.repeat(4096), stderr: '', meta: { tool: 'pulse_exec' } })
    assert.ok(old1.refId && old2.refId)

    let failedOnce = false
    const flakyStore = new SpillStore(dataDir, undefined, {
      writeFile(filePath, data, opts) {
        if (!failedOnce && filePath.endsWith('.meta.json')) {
          failedOnce = true
          const err = new Error('ENOSPC: no space left on device')
          err.code = 'ENOSPC'
          throw err
        }
        writeFileSync(filePath, data, opts)
      },
    })

    const saved = flakyStore.save({
      stdout: 'fresh-output-after-reclaim',
      stderr: '',
      meta: { tool: 'pulse_exec', description: 'cleanup-cmd' },
    })
    assert.equal(failedOnce, true)
    const paged = flakyStore.pageResult({ refId: saved.refId, offset: 1, limit: 10 })
    assert.match(paged.content, /fresh-output-after-reclaim/)
    // Older spills should have been reclaimed to make room.
    const remaining = flakyStore.listSpills(10)
    assert.equal(remaining.length, 1)
    assert.equal(remaining[0].refId, saved.refId)
  })

  it('leaves zero partial orphan files when disk stays full after reclaim', () => {
    const dataDir = makeTempDir('agy-pulse-enospc-fail-')
    const fullStore = new SpillStore(dataDir, undefined, {
      writeFile(filePath, data, opts) {
        if (filePath.endsWith('.meta.json')) {
          const err = new Error('ENOSPC: no space left on device')
          err.code = 'ENOSPC'
          throw err
        }
        writeFileSync(filePath, data, opts)
      },
    })

    assert.throws(
      () => fullStore.save({ stdout: 'partial-stdout', stderr: 'partial-stderr' }),
      (err) => err?.code === 'ENOSPC',
    )
    const leftoverFiles = readdirSync(fullStore.spillsDir)
    assert.deepEqual(leftoverFiles, [])
  })
})

describe('GitHub Release UpdateChecker & checkForUpdates config', () => {
  it('compares semver versions accurately including v-prefixes and prereleases', () => {
    assert.equal(compareSemver('v1.2.0', '1.1.1'), 1)
    assert.equal(compareSemver('1.1.1', 'v1.1.1'), 0)
    assert.equal(compareSemver('1.1.0', '1.1.1'), -1)
    assert.equal(compareSemver('1.2.0', '1.2.0-rc.1'), 1)
    assert.equal(compareSemver('1.2.0-rc.2', '1.2.0-rc.1'), 1)
    assert.equal(compareSemver('2.0.0', '1.99.99'), 1)
  })

  it('detects newer GitHub release, persists cache, and recomputes when upgraded', async () => {
    const dataDir = makeTempDir('agy-pulse-update-')
    let fetchCalls = 0
    const mockFetch = async () => {
      fetchCalls += 1
      return new Response(
        JSON.stringify({
          tag_name: 'v1.2.0',
          html_url: 'https://github.com/wwwroot/agy-pulse/releases/tag/v1.2.0',
          published_at: '2026-12-12T12:00:00Z',
          draft: false,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    }

    let fakeNow = 1_765_500_000_000
    const checker = new UpdateChecker({
      currentVersion: '1.1.1',
      dataDir,
      fetchFn: mockFetch,
      now: () => fakeNow,
    })

    const first = await checker.check(false)
    assert.equal(fetchCalls, 1)
    assert.equal(first.updateAvailable, true)
    assert.equal(first.latestVersion, '1.2.0')
    assert.equal(first.releaseUrl, 'https://github.com/wwwroot/agy-pulse/releases/tag/v1.2.0')

    // Second check within 24h TTL uses cache without calling fetch.
    fakeNow += 60_000
    const cached = await checker.check(false)
    assert.equal(fetchCalls, 1)
    assert.equal(cached.latestVersion, '1.2.0')

    // New checker instance running upgraded v1.2.0 hydrates disk cache and clears updateAvailable.
    const upgradedChecker = new UpdateChecker({
      currentVersion: '1.2.0',
      dataDir,
      fetchFn: mockFetch,
      now: () => fakeNow,
    })
    const hydrated = upgradedChecker.getCached()
    assert.ok(hydrated)
    assert.equal(hydrated.latestVersion, '1.2.0')
    assert.equal(hydrated.updateAvailable, false)
  })

  it('fails soft on GitHub API errors without throwing', async () => {
    const dataDir = makeTempDir('agy-pulse-update-err-')
    const checker = new UpdateChecker({
      currentVersion: '1.1.1',
      dataDir,
      fetchFn: async () => new Response('rate limited', { status: 403 }),
    })
    const snap = await checker.check(true)
    assert.equal(snap.updateAvailable, false)
    assert.match(snap.error ?? '', /403/)
  })

  it('validates and normalizes checkForUpdates config toggle', () => {
    assert.equal(normalizeTerminalConfig({}).checkForUpdates, true)
    assert.equal(normalizeTerminalConfig({ checkForUpdates: false }).checkForUpdates, false)
    assert.deepEqual(validateConfigPatch({ checkForUpdates: false }), [])
    const errs = validateConfigPatch({ checkForUpdates: 'yes' })
    assert.equal(errs.length, 1)
    assert.equal(errs[0].field, 'checkForUpdates')
  })
})

describe('Prebuilt release self-updater (SHA-256 verified)', () => {
  it('parses SHA256SUMS.txt and verifies digests', () => {
    const payload = Buffer.from('runtime-bundle-bytes')
    const digest = createHash('sha256').update(payload).digest('hex')
    const parsed = parseSha256Sums(`${digest}  agy-pulse-runtime-v1.2.0.tar.gz\n`)
    assert.equal(parsed.get('agy-pulse-runtime-v1.2.0.tar.gz'), digest)
    assert.equal(verifySha256(payload, digest), true)
    assert.equal(verifySha256(payload, '0'.repeat(64)), false)
  })

  it('installs verified runtime bundle while preserving user mcp_config.json', async () => {
    const targetDir = makeTempDir('agy-pulse-self-update-')
    writeFileSync(join(targetDir, 'mcp_config.json'), '{"custom":"keep-me"}\n', 'utf-8')

    const bundleBuf = Buffer.from('fake-tar-gz-payload')
    const workerBuf = Buffer.from('fake-worker-binary')
    const bundleHash = createHash('sha256').update(bundleBuf).digest('hex')
    const workerHash = createHash('sha256').update(workerBuf).digest('hex')
    const sumsText = [
      `${bundleHash}  agy-pulse-runtime-v1.2.0.tar.gz`,
      `${workerHash}  agy-pulse-worker-win32-x64.exe`,
    ].join('\n')

    const mockFetch = async (url) => {
      const s = String(url)
      if (s.includes('/releases/latest')) {
        return new Response(
          JSON.stringify({
            tag_name: 'v1.2.0',
            html_url: 'https://github.com/wwwroot/agy-pulse/releases/tag/v1.2.0',
            assets: [
              {
                name: 'agy-pulse-runtime-v1.2.0.tar.gz',
                browser_download_url:
                  'https://github.com/wwwroot/agy-pulse/releases/download/v1.2.0/agy-pulse-runtime-v1.2.0.tar.gz',
              },
              {
                name: 'agy-pulse-worker-win32-x64.exe',
                browser_download_url:
                  'https://github.com/wwwroot/agy-pulse/releases/download/v1.2.0/agy-pulse-worker-win32-x64.exe',
              },
              {
                name: 'SHA256SUMS.txt',
                browser_download_url:
                  'https://github.com/wwwroot/agy-pulse/releases/download/v1.2.0/SHA256SUMS.txt',
              },
            ],
          }),
          { status: 200 },
        )
      }
      if (s.endsWith('SHA256SUMS.txt')) return new Response(sumsText, { status: 200 })
      if (s.endsWith('.tar.gz')) return new Response(bundleBuf, { status: 200 })
      if (s.endsWith('.exe')) return new Response(workerBuf, { status: 200 })
      return new Response('not found', { status: 404 })
    }

    const res = await installReleaseUpdate({
      currentVersion: '1.1.1',
      targetDir,
      platform: 'win32',
      arch: 'x64',
      fetchFn: mockFetch,
      extractTarGz: async (_archive, destDir) => {
        mkdirSync(join(destDir, 'sidecars', 'pulse', 'dist'), { recursive: true })
        writeFileSync(join(destDir, 'plugin.json'), '{"version":"1.2.0"}\n', 'utf-8')
        writeFileSync(join(destDir, 'mcp_config.json'), '{"custom":"overwrite"}\n', 'utf-8')
        writeFileSync(join(destDir, 'sidecars', 'pulse', 'dist', 'server.mjs'), '// v1.2.0\n')
      },
    })

    assert.equal(res.ok, true)
    assert.equal(res.toVersion, '1.2.0')
    assert.equal(res.verifiedSha256, true)
    assert.equal(res.reloadRequired, true)
    assert.match(readFileSync(join(targetDir, 'plugin.json'), 'utf-8'), /1\.2\.0/)
    assert.match(readFileSync(join(targetDir, 'mcp_config.json'), 'utf-8'), /keep-me/)
    assert.equal(
      readFileSync(join(targetDir, 'sidecars', 'pulse', 'dist', 'agy-pulse-worker.exe'), 'utf-8'),
      'fake-worker-binary',
    )
  })

  it('aborts update when SHA-256 checksum mismatches', async () => {
    const targetDir = makeTempDir('agy-pulse-bad-sha-')
    const mockFetch = async (url) => {
      const s = String(url)
      if (s.includes('/releases/latest')) {
        return new Response(
          JSON.stringify({
            tag_name: 'v1.2.0',
            assets: [
              {
                name: 'agy-pulse-runtime-v1.2.0.tar.gz',
                browser_download_url:
                  'https://github.com/wwwroot/agy-pulse/releases/download/v1.2.0/agy-pulse-runtime-v1.2.0.tar.gz',
              },
              {
                name: 'SHA256SUMS.txt',
                browser_download_url:
                  'https://github.com/wwwroot/agy-pulse/releases/download/v1.2.0/SHA256SUMS.txt',
              },
            ],
          }),
          { status: 200 },
        )
      }
      if (s.endsWith('SHA256SUMS.txt')) {
        return new Response(`${'a'.repeat(64)}  agy-pulse-runtime-v1.2.0.tar.gz\n`, { status: 200 })
      }
      return new Response(Buffer.from('tampered-bytes'), { status: 200 })
    }

    const res = await installReleaseUpdate({
      currentVersion: '1.1.1',
      targetDir,
      fetchFn: mockFetch,
    })
    assert.equal(res.ok, false)
    assert.match(res.error ?? '', /SHA-256 verification failed/)
  })
})

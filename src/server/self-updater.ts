import { execFile } from 'node:child_process'
import { createHash, timingSafeEqual } from 'node:crypto'
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import type { UpdateInstallResult } from '../shared/types.ts'
import {
  compareSemver,
  GITHUB_RELEASES_LATEST_API,
  GITHUB_RELEASES_PAGE,
} from './update-checker.ts'

const execFileAsync = promisify(execFile)
const DOWNLOAD_TIMEOUT_MS = 30_000
const ALLOWED_DOWNLOAD_HOSTS = new Set([
  'github.com',
  'api.github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
])

interface ReleaseAsset {
  name: string
  browser_download_url: string
}

interface GithubReleasePayload {
  tag_name?: unknown
  html_url?: unknown
  draft?: unknown
  assets?: unknown
}

export interface SelfUpdateOptions {
  currentVersion: string
  targetDir: string
  platform?: NodeJS.Platform
  arch?: string
  fetchFn?: typeof fetch
  extractTarGz?: (archivePath: string, destDir: string) => Promise<void>
}

export function parseSha256Sums(text: string): Map<string, string> {
  const sums = new Map<string, string>()
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    const m = /^([0-9a-fA-F]{64})\s+\*?(.+)$/.exec(line)
    if (!m) continue
    sums.set(path.basename(m[2].trim()), m[1].toLowerCase())
  }
  return sums
}

export function verifySha256(buf: Buffer, expectedHex: string): boolean {
  const actual = createHash('sha256').update(buf).digest('hex').toLowerCase()
  const expected = expectedHex.trim().toLowerCase()
  if (actual.length !== 64 || expected.length !== 64) return false
  return timingSafeEqual(Buffer.from(actual, 'utf-8'), Buffer.from(expected, 'utf-8'))
}

function isLockError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false
  const code = 'code' in err ? String((err as { code?: unknown }).code) : ''
  const errno = 'errno' in err ? Number((err as { errno?: unknown }).errno) : 0
  return code === 'EBUSY' || code === 'EPERM' || code === 'EACCES' || errno === 32
}

function isAllowedGithubUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl)
    return parsed.protocol === 'https:' && ALLOWED_DOWNLOAD_HOSTS.has(parsed.hostname.toLowerCase())
  } catch {
    return false
  }
}

async function defaultExtractTarGz(archivePath: string, destDir: string): Promise<void> {
  await execFileAsync('tar', ['-xzf', archivePath, '-C', destDir], {
    timeout: 20_000,
    windowsHide: true,
  })
}

async function downloadBuffer(
  url: string,
  userAgent: string,
  fetchFn: typeof fetch,
): Promise<Buffer> {
  if (!isAllowedGithubUrl(url)) {
    throw new Error(`Refusing download from untrusted host: ${url}`)
  }
  const res = await fetchFn(url, {
    redirect: 'follow',
    headers: { 'User-Agent': userAgent },
    signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
  })
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} downloading ${path.basename(url)}`)
  }
  const buf = Buffer.from(await res.arrayBuffer())
  if (buf.length === 0) {
    throw new Error(`Empty response downloading ${path.basename(url)}`)
  }
  return buf
}

function installBinarySafe(srcBuf: Buffer, destPath: string, isWin: boolean): void {
  mkdirSync(path.dirname(destPath), { recursive: true })
  const tmpPath = `${destPath}.update.${process.pid}`
  writeFileSync(tmpPath, srcBuf)
  try {
    renameSync(tmpPath, destPath)
  } catch (err) {
    if (isWin && existsSync(destPath) && isLockError(err)) {
      // Windows locks running .exe files against deletion, but permits renaming in place.
      renameSync(destPath, `${destPath}.old.${Date.now()}`)
      renameSync(tmpPath, destPath)
    } else {
      rmSync(tmpPath, { force: true })
      throw err
    }
  }
  if (!isWin) {
    chmodSync(destPath, 0o755)
  }
}

const UPDATE_STAGE_PREFIX = 'agy-pulse-update-'
const STALE_STAGE_AGE_MS = 30 * 60 * 1000

export function reclaimStaleUpdateArtifacts(baseTempDir = tmpdir(), maxAgeMs = STALE_STAGE_AGE_MS): number {
  let removed = 0
  let entries: string[]
  try {
    entries = readdirSync(baseTempDir)
  } catch {
    return 0
  }
  const now = Date.now()
  for (const name of entries) {
    if (!name.startsWith(UPDATE_STAGE_PREFIX)) continue
    const full = path.join(baseTempDir, name)
    try {
      const st = statSync(full)
      if (!st.isDirectory()) continue
      if (now - st.mtimeMs >= maxAgeMs) {
        rmSync(full, { recursive: true, force: true })
        removed += 1
      }
    } catch {
      continue
    }
  }
  return removed
}

export async function installReleaseUpdate(
  options: SelfUpdateOptions,
): Promise<UpdateInstallResult> {
  reclaimStaleUpdateArtifacts()
  const fromVersion = options.currentVersion.trim().replace(/^v/i, '')
  const platform = options.platform ?? process.platform
  const arch = options.arch ?? process.arch
  const isWin = platform === 'win32'
  const fetchFn = options.fetchFn ?? fetch
  const extractTarGz = options.extractTarGz ?? defaultExtractTarGz
  const userAgent = `agy-pulse/${fromVersion}`

  const res = await fetchFn(GITHUB_RELEASES_LATEST_API, {
    method: 'GET',
    headers: {
      Accept: 'application/vnd.github+json',
      'User-Agent': userAgent,
    },
    signal: AbortSignal.timeout(10_000),
  })
  if (!res.ok) {
    return {
      ok: false,
      fromVersion,
      releaseUrl: GITHUB_RELEASES_PAGE,
      error: `GitHub API returned HTTP ${res.status}`,
    }
  }

  const release = (await res.json()) as GithubReleasePayload
  if (release?.draft === true) {
    return { ok: false, fromVersion, releaseUrl: GITHUB_RELEASES_PAGE, error: 'Latest release is a draft' }
  }

  const rawTag = typeof release?.tag_name === 'string' ? release.tag_name.trim() : ''
  const toVersion = rawTag.replace(/^v/i, '')
  const releaseUrl =
    typeof release?.html_url === 'string' && release.html_url.startsWith('https://')
      ? release.html_url
      : `${GITHUB_RELEASES_PAGE}/tag/v${toVersion}`

  if (!toVersion) {
    return { ok: false, fromVersion, releaseUrl, error: 'Release tag_name is missing' }
  }
  if (compareSemver(toVersion, fromVersion) <= 0) {
    return {
      ok: true,
      fromVersion,
      toVersion: fromVersion,
      targetDir: options.targetDir,
      reloadRequired: false,
      releaseUrl,
    }
  }

  const assets: ReleaseAsset[] = Array.isArray(release?.assets)
    ? release.assets.filter(
        (a): a is ReleaseAsset =>
          Boolean(a) &&
          typeof (a as ReleaseAsset).name === 'string' &&
          typeof (a as ReleaseAsset).browser_download_url === 'string',
      )
    : []

  const bundleName = `agy-pulse-runtime-v${toVersion}.tar.gz`
  const workerAssetName = `agy-pulse-worker-${platform}-${arch}${isWin ? '.exe' : ''}`
  const bundleAsset = assets.find((a) => a.name === bundleName)
  const workerAsset = assets.find((a) => a.name === workerAssetName)
  const sumsAsset = assets.find((a) => a.name === 'SHA256SUMS.txt')

  if (!bundleAsset) {
    return {
      ok: false,
      fromVersion,
      toVersion,
      fallbackRequired: true,
      releaseUrl,
      error: `Prebuilt bundle (${bundleName}) is not attached to v${toVersion}. Update via npm run update-plugin or GitHub Releases.`,
    }
  }

  let checksums: Map<string, string> | null = null
  if (sumsAsset) {
    const sumsBuf = await downloadBuffer(sumsAsset.browser_download_url, userAgent, fetchFn)
    checksums = parseSha256Sums(sumsBuf.toString('utf-8'))
  }

  const bundleBuf = await downloadBuffer(bundleAsset.browser_download_url, userAgent, fetchFn)
  let verifiedSha256 = false
  if (checksums) {
    const expected = checksums.get(bundleName)
    if (!expected || !verifySha256(bundleBuf, expected)) {
      return {
        ok: false,
        fromVersion,
        toVersion,
        releaseUrl,
        error: `SHA-256 verification failed for ${bundleName}`,
      }
    }
    verifiedSha256 = true
  }

  let workerBuf: Buffer | null = null
  if (workerAsset) {
    workerBuf = await downloadBuffer(workerAsset.browser_download_url, userAgent, fetchFn)
    if (checksums) {
      const expected = checksums.get(workerAssetName)
      if (!expected || !verifySha256(workerBuf, expected)) {
        return {
          ok: false,
          fromVersion,
          toVersion,
          releaseUrl,
          error: `SHA-256 verification failed for ${workerAssetName}`,
        }
      }
    }
  }

  const stageRoot = mkdtempSync(path.join(tmpdir(), 'agy-pulse-update-'))
  try {
    const archivePath = path.join(stageRoot, bundleName)
    const extractDir = path.join(stageRoot, 'extracted')
    mkdirSync(extractDir, { recursive: true })
    writeFileSync(archivePath, bundleBuf)
    await extractTarGz(archivePath, extractDir)

    const stagedManifest = path.join(extractDir, 'plugin.json')
    if (!existsSync(stagedManifest)) {
      return {
        ok: false,
        fromVersion,
        toVersion,
        releaseUrl,
        error: 'Downloaded bundle is missing plugin.json',
      }
    }

    mkdirSync(options.targetDir, { recursive: true })
    const targetDist = path.join(options.targetDir, 'sidecars', 'pulse', 'dist')
    mkdirSync(targetDist, { recursive: true })

    for (const rel of ['plugin.json', 'README.md', 'LICENSE']) {
      const src = path.join(extractDir, rel)
      if (existsSync(src)) cpSync(src, path.join(options.targetDir, rel))
    }
    // Preserve existing user-customized mcp_config.json / hooks.json if already installed.
    for (const rel of ['mcp_config.json', 'hooks.json']) {
      const src = path.join(extractDir, rel)
      const dest = path.join(options.targetDir, rel)
      if (existsSync(src) && !existsSync(dest)) cpSync(src, dest)
    }
    for (const dir of ['assets', 'rules', 'skills']) {
      const src = path.join(extractDir, dir)
      if (existsSync(src)) cpSync(src, path.join(options.targetDir, dir), { recursive: true })
    }
    for (const rel of ['sidecars/pulse/index.html', 'sidecars/pulse/sidecar.json']) {
      const src = path.join(extractDir, rel)
      if (existsSync(src)) cpSync(src, path.join(options.targetDir, rel))
    }

    const stagedDist = path.join(extractDir, 'sidecars', 'pulse', 'dist')
    for (const file of [
      'server.mjs',
      'mcp-server.mjs',
      'hook-session.mjs',
      'main.js',
      'main.css',
      'styles.css',
    ]) {
      const src = path.join(stagedDist, file)
      if (existsSync(src)) cpSync(src, path.join(targetDist, file))
    }

    if (workerBuf) {
      const workerBinName = isWin ? 'agy-pulse-worker.exe' : 'agy-pulse-worker'
      installBinarySafe(workerBuf, path.join(targetDist, workerBinName), isWin)
    }

    return {
      ok: true,
      fromVersion,
      toVersion,
      targetDir: options.targetDir,
      verifiedSha256,
      reloadRequired: true,
      releaseUrl,
    }
  } finally {
    rmSync(stageRoot, { recursive: true, force: true })
  }
}

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { UpdateCheckSnapshot } from '../shared/types.ts'

export const GITHUB_REPO = 'wwwroot/agy-pulse'
export const GITHUB_RELEASES_LATEST_API = `https://api.github.com/repos/${GITHUB_REPO}/releases/latest`
export const GITHUB_RELEASES_PAGE = `https://github.com/${GITHUB_REPO}/releases`
export const DEFAULT_UPDATE_CHECK_TTL_MS = 24 * 60 * 60 * 1000
export const DEFAULT_UPDATE_ERROR_TTL_MS = 60 * 60 * 1000
const FETCH_TIMEOUT_MS = 6_000
const CACHE_FILENAME = 'update-check.json'

interface ParsedSemver {
  major: number
  minor: number
  patch: number
  prerelease: string[]
}

function parseSemver(raw: string): ParsedSemver | null {
  const cleaned = raw.trim().replace(/^v/i, '')
  const m = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(cleaned)
  if (!m) return null
  return {
    major: Number(m[1]),
    minor: Number(m[2]),
    patch: Number(m[3]),
    prerelease: m[4] ? m[4].split('.') : [],
  }
}

export function compareSemver(a: string, b: string): number {
  const pa = parseSemver(a)
  const pb = parseSemver(b)
  if (!pa || !pb) return 0
  if (pa.major !== pb.major) return pa.major > pb.major ? 1 : -1
  if (pa.minor !== pb.minor) return pa.minor > pb.minor ? 1 : -1
  if (pa.patch !== pb.patch) return pa.patch > pb.patch ? 1 : -1

  if (pa.prerelease.length === 0 && pb.prerelease.length === 0) return 0
  if (pa.prerelease.length === 0) return 1
  if (pb.prerelease.length === 0) return -1

  const len = Math.max(pa.prerelease.length, pb.prerelease.length)
  for (let i = 0; i < len; i++) {
    const idA = pa.prerelease[i]
    const idB = pb.prerelease[i]
    if (idA === undefined) return -1
    if (idB === undefined) return 1
    if (idA === idB) continue
    const numA = /^\d+$/.test(idA)
    const numB = /^\d+$/.test(idB)
    if (numA && numB) {
      const nA = Number(idA)
      const nB = Number(idB)
      if (nA !== nB) return nA > nB ? 1 : -1
    } else if (numA !== numB) {
      return numA ? -1 : 1
    } else {
      return idA > idB ? 1 : -1
    }
  }
  return 0
}

export interface UpdateCheckerOptions {
  currentVersion: string
  dataDir: string
  ttlMs?: number
  errorTtlMs?: number
  fetchFn?: typeof fetch
  now?: () => number
}

interface PersistedUpdateCache {
  latestVersion: string | null
  hasRuntimeBundle?: boolean
  releaseUrl: string
  publishedAt?: string
  checkedAt: number
  error?: string
}

export class UpdateChecker {
  private readonly currentVersion: string
  private readonly cachePath: string
  private readonly ttlMs: number
  private readonly errorTtlMs: number
  private readonly fetchFn: typeof fetch
  private readonly nowFn: () => number
  private cached: UpdateCheckSnapshot | null = null
  private loadedFromDisk = false
  private inFlight: Promise<UpdateCheckSnapshot> | null = null

  constructor(options: UpdateCheckerOptions) {
    this.currentVersion = options.currentVersion.trim().replace(/^v/i, '')
    this.cachePath = path.join(options.dataDir, CACHE_FILENAME)
    this.ttlMs = options.ttlMs ?? DEFAULT_UPDATE_CHECK_TTL_MS
    this.errorTtlMs = options.errorTtlMs ?? DEFAULT_UPDATE_ERROR_TTL_MS
    this.fetchFn = options.fetchFn ?? fetch
    this.nowFn = options.now ?? (() => Date.now())
  }

  private hydrateFromDisk(): void {
    if (this.loadedFromDisk) return
    this.loadedFromDisk = true
    if (!existsSync(this.cachePath)) return
    try {
      const raw = JSON.parse(readFileSync(this.cachePath, 'utf-8')) as Partial<PersistedUpdateCache>
      if (!raw || typeof raw !== 'object' || typeof raw.checkedAt !== 'number') return
      const latest =
        typeof raw.latestVersion === 'string' && raw.latestVersion.trim().length > 0
          ? raw.latestVersion.trim().replace(/^v/i, '')
          : null
      const releaseUrl =
        typeof raw.releaseUrl === 'string' && raw.releaseUrl.startsWith('https://')
          ? raw.releaseUrl
          : GITHUB_RELEASES_PAGE
      this.cached = {
        currentVersion: this.currentVersion,
        latestVersion: latest,
        updateAvailable: latest !== null && compareSemver(latest, this.currentVersion) > 0,
        ...(typeof raw.hasRuntimeBundle === 'boolean'
          ? { hasRuntimeBundle: raw.hasRuntimeBundle }
          : {}),
        releaseUrl,
        ...(typeof raw.publishedAt === 'string' ? { publishedAt: raw.publishedAt } : {}),
        checkedAt: raw.checkedAt,
        ...(typeof raw.error === 'string' ? { error: raw.error } : {}),
      }
    } catch {}
  }

  private persistToDisk(snap: UpdateCheckSnapshot): void {
    try {
      mkdirSync(path.dirname(this.cachePath), { recursive: true, mode: 0o700 })
      const payload: PersistedUpdateCache = {
        latestVersion: snap.latestVersion,
        ...(typeof snap.hasRuntimeBundle === 'boolean'
          ? { hasRuntimeBundle: snap.hasRuntimeBundle }
          : {}),
        releaseUrl: snap.releaseUrl,
        ...(snap.publishedAt ? { publishedAt: snap.publishedAt } : {}),
        checkedAt: snap.checkedAt,
        ...(snap.error ? { error: snap.error } : {}),
      }
      const tmp = `${this.cachePath}.${process.pid}.tmp`
      writeFileSync(tmp, `${JSON.stringify(payload, null, 2)}\n`, {
        encoding: 'utf-8',
        mode: 0o600,
      })
      renameSync(tmp, this.cachePath)
    } catch {}
  }

  getCached(): UpdateCheckSnapshot | null {
    this.hydrateFromDisk()
    return this.cached
  }

  isStale(now = this.nowFn()): boolean {
    const snap = this.getCached()
    if (!snap) return true
    const ttl = snap.error ? this.errorTtlMs : this.ttlMs
    return now - snap.checkedAt >= ttl
  }

  async check(force = false): Promise<UpdateCheckSnapshot> {
    this.hydrateFromDisk()
    const now = this.nowFn()
    if (!force && this.cached && !this.isStale(now)) {
      return this.cached
    }
    if (this.inFlight) {
      return this.inFlight
    }

    const task = (async (): Promise<UpdateCheckSnapshot> => {
      const checkedAt = this.nowFn()
      try {
        const res = await this.fetchFn(GITHUB_RELEASES_LATEST_API, {
          method: 'GET',
          headers: {
            Accept: 'application/vnd.github+json',
            'User-Agent': `agy-pulse/${this.currentVersion}`,
          },
          signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        })

        if (!res.ok) {
          throw new Error(`GitHub API HTTP ${res.status}`)
        }

        const data = (await res.json()) as {
          tag_name?: unknown
          html_url?: unknown
          published_at?: unknown
          draft?: unknown
          assets?: Array<{ name?: unknown }>
        }

        if (data?.draft === true) {
          throw new Error('Latest release is a draft')
        }

        const rawTag = typeof data?.tag_name === 'string' ? data.tag_name.trim() : ''
        const latestVersion = rawTag.replace(/^v/i, '')
        if (!latestVersion || !parseSemver(latestVersion)) {
          throw new Error(`Unrecognized release tag "${rawTag}"`)
        }

        const expectedBundle = `agy-pulse-runtime-v${latestVersion}.tar.gz`
        const hasRuntimeBundle = Array.isArray(data?.assets)
          ? data.assets.some((a) => a?.name === expectedBundle)
          : false

        const releaseUrl =
          typeof data?.html_url === 'string' && data.html_url.startsWith('https://')
            ? data.html_url
            : `${GITHUB_RELEASES_PAGE}/tag/v${latestVersion}`

        const snapshot: UpdateCheckSnapshot = {
          currentVersion: this.currentVersion,
          latestVersion,
          updateAvailable: compareSemver(latestVersion, this.currentVersion) > 0,
          hasRuntimeBundle,
          releaseUrl,
          ...(typeof data?.published_at === 'string' ? { publishedAt: data.published_at } : {}),
          checkedAt,
        }
        this.cached = snapshot
        this.persistToDisk(snapshot)
        return snapshot
      } catch (err) {
        const prev = this.cached
        const latestVersion = prev?.latestVersion ?? null
        const snapshot: UpdateCheckSnapshot = {
          currentVersion: this.currentVersion,
          latestVersion,
          updateAvailable:
            latestVersion !== null && compareSemver(latestVersion, this.currentVersion) > 0,
          releaseUrl: prev?.releaseUrl ?? GITHUB_RELEASES_PAGE,
          ...(prev?.publishedAt ? { publishedAt: prev.publishedAt } : {}),
          checkedAt,
          error: err instanceof Error ? err.message : String(err),
        }
        this.cached = snapshot
        this.persistToDisk(snapshot)
        return snapshot
      } finally {
        this.inFlight = null
      }
    })()

    this.inFlight = task
    return task
  }
}

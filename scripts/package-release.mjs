import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(__dirname, '..')

function parseArgValue(argv, flag) {
  const idx = argv.indexOf(flag)
  if (idx === -1) return undefined
  return argv[idx + 1]
}

const args = process.argv.slice(2)
const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf-8'))
const version = (parseArgValue(args, '--version') || pkg.version || '0.0.0').replace(/^v/i, '')
const outDir = resolve(ROOT, parseArgValue(args, '--out') || 'release-assets')
const archiveName = `agy-pulse-runtime-v${version}.tar.gz`
const archivePath = join(outDir, archiveName)

const distDir = join(ROOT, 'sidecars', 'pulse', 'dist')
const requiredDistFiles = [
  'server.mjs',
  'mcp-server.mjs',
  'hook-session.mjs',
  'main.js',
  'styles.css',
]
for (const file of requiredDistFiles) {
  const full = join(distDir, file)
  if (!existsSync(full)) {
    console.error(`[package-release] Missing required artifact: ${full}. Run "npm run build" first.`)
    process.exit(1)
  }
}

const stageRoot = mkdtempSync(join(tmpdir(), 'agy-pulse-pkg-'))
try {
  const stageDist = join(stageRoot, 'sidecars', 'pulse', 'dist')
  mkdirSync(stageDist, { recursive: true })

  for (const rel of ['plugin.json', 'mcp_config.json', 'hooks.json', 'README.md', 'LICENSE']) {
    const src = join(ROOT, rel)
    if (existsSync(src)) cpSync(src, join(stageRoot, rel))
  }
  for (const dir of ['assets', 'rules', 'skills']) {
    const src = join(ROOT, dir)
    if (existsSync(src)) cpSync(src, join(stageRoot, dir), { recursive: true })
  }
  for (const rel of ['sidecars/pulse/index.html', 'sidecars/pulse/sidecar.json']) {
    const src = join(ROOT, rel)
    if (existsSync(src)) cpSync(src, join(stageRoot, rel))
  }
  for (const file of [
    'server.mjs',
    'mcp-server.mjs',
    'hook-session.mjs',
    'main.js',
    'main.css',
    'styles.css',
  ]) {
    const src = join(distDir, file)
    if (existsSync(src)) cpSync(src, join(stageDist, file))
  }

  mkdirSync(outDir, { recursive: true })
  execFileSync('tar', ['-czf', archivePath, '-C', stageRoot, '.'], { stdio: 'inherit' })

  const sha256 = createHash('sha256').update(readFileSync(archivePath)).digest('hex')
  console.log(`[package-release] Packed ${archivePath}`)
  console.log(`[package-release] sha256: ${sha256}  ${archiveName}`)
} finally {
  rmSync(stageRoot, { recursive: true, force: true })
}

import { spawn, type ChildProcess } from 'node:child_process'
import { accessSync, constants as fsConstants, statSync } from 'node:fs'
import path from 'node:path'

export type DirectRuntimeId = 'python' | 'node' | 'python-repl' | 'node-repl'

export function isDirectRuntimeShell(shell: string | undefined): shell is DirectRuntimeId {
  return shell === 'python' || shell === 'node' || shell === 'python-repl' || shell === 'node-repl'
}

export function isPersistentReplShell(shell: string | undefined): shell is 'python-repl' | 'node-repl' {
  return shell === 'python-repl' || shell === 'node-repl'
}

export interface RuntimeExecOptions {
  runtime: DirectRuntimeId
  code: string
  cwd: string
  env: NodeJS.ProcessEnv
  timeoutMs: number
  sessionKey: string
  resetRepl?: boolean
}

export interface RuntimeExecResult {
  stdout: string
  stderr: string
  exitCode: number | null
  signal: string | null
  timedOut: boolean
  replReused?: boolean
  replReset?: boolean
  errorCode?: string
  errorMessage?: string
}

interface ResolvedInterpreter {
  executable: string
  prefixArgs: string[]
}

const REPL_FRAME_PREFIX = '__AGY_PULSE_REPL__:'
const IDLE_TTL_MS = 15 * 60 * 1000
const MAX_ACTIVE_REPLS = 8
const MAX_CAPTURE_BYTES = 8 * 1024 * 1024

const PYTHON_REPL_HARNESS = `
import sys, os, io, json, traceback, contextlib

_real_out = sys.stdout
_real_err = sys.stderr
_ns = {"__name__": "__main__"}
_PREFIX = "${REPL_FRAME_PREFIX}"

for _raw in sys.stdin:
    _line = _raw.strip()
    if not _line:
        continue
    try:
        _req = json.loads(_line)
    except Exception:
        continue
    _rid = _req.get("id", "")
    _code = _req.get("code", "")
    _cwd = _req.get("cwd")
    _out_buf = io.StringIO()
    _err_buf = io.StringIO()
    _exit_code = 0
    try:
        if _cwd:
            os.chdir(_cwd)
        with contextlib.redirect_stdout(_out_buf), contextlib.redirect_stderr(_err_buf):
            exec(compile(_code, "<pulse-python-repl>", "exec"), _ns, _ns)
    except SystemExit as _se:
        _exit_code = _se.code if isinstance(_se.code, int) else (1 if _se.code else 0)
    except BaseException:
        _exit_code = 1
        traceback.print_exc(file=_err_buf)
    _payload = json.dumps({
        "id": _rid,
        "stdout": _out_buf.getvalue(),
        "stderr": _err_buf.getvalue(),
        "exitCode": _exit_code,
    }, ensure_ascii=False)
    _real_out.write(_PREFIX + _payload + "\\n")
    _real_out.flush()
`.trim()

const NODE_REPL_HARNESS = `
const readline = require('node:readline');
const vm = require('node:vm');
const util = require('node:util');
const PREFIX = '${REPL_FRAME_PREFIX}';
const realWriteOut = process.stdout.write.bind(process.stdout);
let curOut = [];
let curErr = [];

function fmtArgs(args) {
  return args.map((a) => (typeof a === 'string' ? a : util.inspect(a, { depth: 4, colors: false }))).join(' ') + '\\n';
}

const sandboxConsole = {
  log: (...a) => curOut.push(fmtArgs(a)),
  info: (...a) => curOut.push(fmtArgs(a)),
  debug: (...a) => curOut.push(fmtArgs(a)),
  warn: (...a) => curErr.push(fmtArgs(a)),
  error: (...a) => curErr.push(fmtArgs(a)),
  dir: (obj, opts) => curOut.push(util.inspect(obj, { depth: 4, colors: false, ...opts }) + '\\n'),
};

const ctx = vm.createContext({
  console: sandboxConsole,
  require,
  process,
  Buffer,
  URL,
  URLSearchParams,
  TextEncoder,
  TextDecoder,
  setTimeout,
  clearTimeout,
  setInterval,
  clearInterval,
  queueMicrotask,
  structuredClone,
  fetch: globalThis.fetch,
});
ctx.global = ctx;
ctx.globalThis = ctx;

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
const queue = [];
let running = false;

async function drain() {
  if (running) return;
  running = true;
  while (queue.length > 0) {
    const line = queue.shift();
    let req;
    try { req = JSON.parse(line); } catch { continue; }
    curOut = [];
    curErr = [];
    let exitCode = 0;
    try {
      if (req.cwd) process.chdir(req.cwd);
      const val = vm.runInContext(req.code || '', ctx, { filename: '<pulse-node-repl>' });
      if (val && typeof val.then === 'function') {
        await val;
      }
    } catch (err) {
      exitCode = 1;
      curErr.push((err && err.stack ? err.stack : String(err)) + '\\n');
    }
    const payload = JSON.stringify({
      id: req.id || '',
      stdout: curOut.join(''),
      stderr: curErr.join(''),
      exitCode,
    });
    realWriteOut(PREFIX + payload + '\\n');
  }
  running = false;
}

rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  queue.push(trimmed);
  void drain();
});
`.trim()

function isExecutableFile(filePath: string): boolean {
  try {
    const st = statSync(filePath)
    if (!st.isFile()) return false
    if (process.platform === 'win32') return true
    accessSync(filePath, fsConstants.X_OK)
    return true
  } catch {
    return false
  }
}

function isWindowsStorePythonStub(candidate: string): boolean {
  if (process.platform !== 'win32') return false
  return candidate.toLowerCase().includes('\\windowsapps\\')
}

function findBinaryInPath(names: string[], reject?: (candidate: string) => boolean): string | null {
  const rawPath = process.env.PATH || process.env.Path || ''
  const dirs = rawPath.split(path.delimiter).filter(Boolean)
  for (const dir of dirs) {
    for (const name of names) {
      const candidate = path.join(dir, name)
      if (reject && reject(candidate)) continue
      if (isExecutableFile(candidate)) return candidate
    }
  }
  return null
}

let cachedPython: ResolvedInterpreter | null | undefined

export function resolvePythonInterpreter(): ResolvedInterpreter | null {
  if (cachedPython !== undefined) return cachedPython
  if (process.platform === 'win32') {
    const pyDirect = findBinaryInPath(['python.exe', 'python3.exe'], isWindowsStorePythonStub)
    if (pyDirect) {
      cachedPython = { executable: pyDirect, prefixArgs: [] }
      return cachedPython
    }
    const pyLauncher = findBinaryInPath(['py.exe'], isWindowsStorePythonStub)
    if (pyLauncher) {
      cachedPython = { executable: pyLauncher, prefixArgs: ['-3'] }
      return cachedPython
    }
    cachedPython = null
    return null
  }

  const pyPosix = findBinaryInPath(['python3', 'python'])
  cachedPython = pyPosix ? { executable: pyPosix, prefixArgs: [] } : null
  return cachedPython
}

export function resolveNodeInterpreter(): ResolvedInterpreter {
  return { executable: process.execPath, prefixArgs: [] }
}

interface PendingEval {
  id: string
  resolve: (res: RuntimeExecResult) => void
  timer: ReturnType<typeof setTimeout>
}

class PersistentReplWorker {
  readonly kind: 'python-repl' | 'node-repl'
  private child: ChildProcess | null = null
  private stdoutBuffer = ''
  private stderrTail = ''
  private pending: PendingEval | null = null
  private chain: Promise<void> = Promise.resolve()
  private reqCounter = 0
  lastUsedAt = Date.now()

  constructor(kind: 'python-repl' | 'node-repl') {
    this.kind = kind
  }

  isAlive(): boolean {
    return Boolean(this.child && this.child.exitCode === null && !this.child.killed)
  }

  private ensureSpawned(cwd: string, env: NodeJS.ProcessEnv): { ok: true; reused: boolean } | { ok: false; code: string; message: string } {
    if (this.isAlive()) {
      return { ok: true, reused: true }
    }

    const interp = this.kind === 'python-repl' ? resolvePythonInterpreter() : resolveNodeInterpreter()
    if (!interp) {
      return {
        ok: false,
        code: 'RUNTIME_UNAVAILABLE',
        message: 'Python interpreter was not found in PATH.',
      }
    }

    const args =
      this.kind === 'python-repl'
        ? [...interp.prefixArgs, '-u', '-c', PYTHON_REPL_HARNESS]
        : [...interp.prefixArgs, '-e', NODE_REPL_HARNESS]

    const child = spawn(interp.executable, args, {
      cwd,
      env: { ...env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    })

    this.child = child
    this.stdoutBuffer = ''
    this.stderrTail = ''

    child.stdout?.on('data', (chunk: Buffer) => {
      this.stdoutBuffer += chunk.toString('utf-8')
      let nl = this.stdoutBuffer.indexOf('\n')
      while (nl >= 0) {
        const line = this.stdoutBuffer.slice(0, nl).replace(/\r$/, '')
        this.stdoutBuffer = this.stdoutBuffer.slice(nl + 1)
        this.handleStdoutLine(line)
        nl = this.stdoutBuffer.indexOf('\n')
      }
    })

    child.stderr?.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf-8')
      this.stderrTail = (this.stderrTail + text).slice(-4096)
    })

    child.on('exit', (code, signal) => {
      if (this.child === child) {
        this.child = null
      }
      if (this.pending) {
        const p = this.pending
        this.pending = null
        clearTimeout(p.timer)
        p.resolve({
          stdout: '',
          stderr: this.stderrTail || `REPL process exited unexpectedly (code=${code ?? 'null'}, signal=${signal ?? 'none'}).`,
          exitCode: code ?? 1,
          signal: signal ?? null,
          timedOut: false,
        })
      }
    })

    child.on('error', (err) => {
      if (this.child === child) {
        this.child = null
      }
      if (this.pending) {
        const p = this.pending
        this.pending = null
        clearTimeout(p.timer)
        p.resolve({
          stdout: '',
          stderr: err.message,
          exitCode: null,
          signal: null,
          timedOut: false,
          errorCode: 'SPAWN_FAILED',
          errorMessage: err.message,
        })
      }
    })

    return { ok: true, reused: false }
  }

  private handleStdoutLine(line: string): void {
    const idx = line.indexOf(REPL_FRAME_PREFIX)
    if (idx < 0) return
    const jsonPart = line.slice(idx + REPL_FRAME_PREFIX.length)
    try {
      const parsed = JSON.parse(jsonPart) as {
        id?: string
        stdout?: string
        stderr?: string
        exitCode?: number
      }
      if (this.pending && parsed.id === this.pending.id) {
        const p = this.pending
        this.pending = null
        clearTimeout(p.timer)
        const extraOut = idx > 0 ? line.slice(0, idx) : ''
        p.resolve({
          stdout: extraOut + (parsed.stdout ?? ''),
          stderr: parsed.stderr ?? '',
          exitCode: typeof parsed.exitCode === 'number' ? parsed.exitCode : 0,
          signal: null,
          timedOut: false,
        })
      }
    } catch {
      return
    }
  }

  eval(code: string, cwd: string, env: NodeJS.ProcessEnv, timeoutMs: number): Promise<RuntimeExecResult> {
    const run = async (): Promise<RuntimeExecResult> => {
      this.lastUsedAt = Date.now()
      const started = this.ensureSpawned(cwd, env)
      if (!started.ok) {
        return {
          stdout: '',
          stderr: '',
          exitCode: null,
          signal: null,
          timedOut: false,
          errorCode: started.code,
          errorMessage: started.message,
        }
      }

      const id = `r${++this.reqCounter}_${Date.now().toString(36)}`
      const payload = JSON.stringify({ id, code, cwd }) + '\n'

      const result = await new Promise<RuntimeExecResult>((resolve) => {
        const timer = setTimeout(() => {
          if (this.pending?.id === id) {
            this.pending = null
            this.dispose()
            resolve({
              stdout: '',
              stderr: `Persistent ${this.kind} timed out after ${timeoutMs}ms and was restarted.`,
              exitCode: null,
              signal: 'SIGTERM',
              timedOut: true,
            })
          }
        }, Math.max(1000, timeoutMs))

        this.pending = { id, resolve, timer }
        try {
          this.child?.stdin?.write(payload, 'utf-8')
        } catch (err) {
          clearTimeout(timer)
          this.pending = null
          this.dispose()
          resolve({
            stdout: '',
            stderr: err instanceof Error ? err.message : String(err),
            exitCode: 1,
            signal: null,
            timedOut: false,
          })
        }
      })

      this.lastUsedAt = Date.now()
      return { ...result, replReused: started.reused }
    }

    const next = this.chain.then(run, run)
    this.chain = next.then(
      () => undefined,
      () => undefined,
    )
    return next
  }

  dispose(): void {
    if (this.pending) {
      const p = this.pending
      this.pending = null
      clearTimeout(p.timer)
    }
    const child = this.child
    this.child = null
    if (child && child.exitCode === null && !child.killed) {
      try {
        child.kill('SIGTERM')
      } catch {
        // ignore
      }
    }
  }
}

export class PulseRuntimeManager {
  private readonly repls = new Map<string, PersistentReplWorker>()
  private readonly reaperTimer: ReturnType<typeof setInterval>

  constructor() {
    this.reaperTimer = setInterval(() => this.reapIdle(), 60_000)
    this.reaperTimer.unref()
  }

  async execute(options: RuntimeExecOptions): Promise<RuntimeExecResult> {
    if (options.runtime === 'python' || options.runtime === 'node') {
      return this.runOneShot(options)
    }

    const key = `${options.sessionKey || 'default'}::${options.runtime}`
    let wasReset = false
    if (options.resetRepl) {
      const existing = this.repls.get(key)
      if (existing) {
        existing.dispose()
        this.repls.delete(key)
        wasReset = true
      }
    }

    let worker = this.repls.get(key)
    if (!worker) {
      this.evictIfFull()
      worker = new PersistentReplWorker(options.runtime)
      this.repls.set(key, worker)
    }

    const res = await worker.eval(options.code, options.cwd, options.env, options.timeoutMs)
    return { ...res, replReset: wasReset }
  }

  private runOneShot(options: RuntimeExecOptions): Promise<RuntimeExecResult> {
    const interp = options.runtime === 'python' ? resolvePythonInterpreter() : resolveNodeInterpreter()
    if (!interp) {
      return Promise.resolve({
        stdout: '',
        stderr: '',
        exitCode: null,
        signal: null,
        timedOut: false,
        errorCode: 'RUNTIME_UNAVAILABLE',
        errorMessage: 'Python interpreter was not found in PATH.',
      })
    }

    const args =
      options.runtime === 'python'
        ? [...interp.prefixArgs, '-u', '-']
        : [...interp.prefixArgs, '-']

    return new Promise<RuntimeExecResult>((resolve) => {
      const child = spawn(interp.executable, args, {
        cwd: options.cwd,
        env: { ...options.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' },
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      })

      let stdout = ''
      let stderr = ''
      let timedOut = false
      let settled = false

      const finish = (res: RuntimeExecResult) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve(res)
      }

      const timer = setTimeout(() => {
        timedOut = true
        try {
          child.kill('SIGTERM')
        } catch {
          // ignore
        }
      }, Math.max(1000, options.timeoutMs))

      child.stdout?.on('data', (chunk: Buffer) => {
        if (stdout.length < MAX_CAPTURE_BYTES) {
          stdout += chunk.toString('utf-8')
        }
      })

      child.stderr?.on('data', (chunk: Buffer) => {
        if (stderr.length < MAX_CAPTURE_BYTES) {
          stderr += chunk.toString('utf-8')
        }
      })

      child.on('error', (err) => {
        finish({
          stdout,
          stderr: stderr || err.message,
          exitCode: null,
          signal: null,
          timedOut,
          errorCode: 'SPAWN_FAILED',
          errorMessage: err.message,
        })
      })

      child.on('close', (code, signal) => {
        finish({
          stdout,
          stderr,
          exitCode: code,
          signal: signal ?? null,
          timedOut,
        })
      })

      child.stdin?.end(options.code, 'utf-8')
    })
  }

  private evictIfFull(): void {
    if (this.repls.size < MAX_ACTIVE_REPLS) return
    let oldestKey: string | null = null
    let oldestAt = Infinity
    for (const [k, w] of this.repls.entries()) {
      if (w.lastUsedAt < oldestAt) {
        oldestAt = w.lastUsedAt
        oldestKey = k
      }
    }
    if (oldestKey) {
      this.repls.get(oldestKey)?.dispose()
      this.repls.delete(oldestKey)
    }
  }

  private reapIdle(): void {
    const now = Date.now()
    for (const [k, w] of this.repls.entries()) {
      if (now - w.lastUsedAt > IDLE_TTL_MS) {
        w.dispose()
        this.repls.delete(k)
      }
    }
  }

  disposeAll(): void {
    clearInterval(this.reaperTimer)
    for (const w of this.repls.values()) {
      w.dispose()
    }
    this.repls.clear()
  }
}

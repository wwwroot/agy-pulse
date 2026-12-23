import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { after, describe, it } from 'node:test'

import {
  PulseRuntimeManager,
  resolvePythonInterpreter,
} from '../src/server/runtime-repl.ts'

describe('v1.2.0 Direct inline runtimes & persistent REPLs', () => {
  const manager = new PulseRuntimeManager()
  const workDir = mkdtempSync(path.join(tmpdir(), 'agy-pulse-v120-'))

  after(async () => {
    manager.disposeAll()
    await new Promise((r) => setTimeout(r, 80))
    try {
      rmSync(workDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
    } catch {
      // ignore Windows handle release race
    }
  })

  it('runs direct inline node code with quotes and multiline strings without shell escaping', async () => {
    const res = await manager.execute({
      runtime: 'node',
      code: [
        'const msg = `hello "world" \'single\' $RAW \\\\slash`;',
        'console.log(msg);',
      ].join('\n'),
      cwd: workDir,
      env: process.env,
      timeoutMs: 10_000,
      sessionKey: 'test-node-direct',
    })
    assert.equal(res.exitCode, 0)
    assert.equal(res.timedOut, false)
    assert.match(res.stdout, /hello "world" 'single' \$RAW \\slash/)
  })

  it('keeps state warm across turns in persistent node-repl and clears on resetRepl', async () => {
    const first = await manager.execute({
      runtime: 'node-repl',
      code: 'var counter = 40; function bump(n) { counter += n; return counter; } console.log(bump(2));',
      cwd: workDir,
      env: process.env,
      timeoutMs: 10_000,
      sessionKey: 'test-node-repl',
    })
    assert.equal(first.exitCode, 0)
    assert.equal(first.replReused, false)
    assert.equal(first.stdout.trim(), '42')

    const second = await manager.execute({
      runtime: 'node-repl',
      code: 'console.log(bump(8));',
      cwd: workDir,
      env: process.env,
      timeoutMs: 10_000,
      sessionKey: 'test-node-repl',
    })
    assert.equal(second.exitCode, 0)
    assert.equal(second.replReused, true)
    assert.equal(second.stdout.trim(), '50')

    const reset = await manager.execute({
      runtime: 'node-repl',
      code: 'console.log(typeof counter);',
      cwd: workDir,
      env: process.env,
      timeoutMs: 10_000,
      sessionKey: 'test-node-repl',
      resetRepl: true,
    })
    assert.equal(reset.exitCode, 0)
    assert.equal(reset.replReset, true)
    assert.equal(reset.stdout.trim(), 'undefined')
  })

  it('runs direct python and persistent python-repl when Python is available', async (t) => {
    if (!resolvePythonInterpreter()) {
      t.skip('Python interpreter not installed on this host')
      return
    }

    const binPath = path.join(workDir, 'sample.bin')
    writeFileSync(binPath, Buffer.from([0xde, 0xad, 0xbe, 0xef, 0x01, 0x02, 0x03, 0x04]))

    const direct = await manager.execute({
      runtime: 'python',
      code: 'name = "pulse"\nprint(f"direct:{name}:$ok:\'q\'")',
      cwd: workDir,
      env: process.env,
      timeoutMs: 10_000,
      sessionKey: 'test-py-direct',
    })
    assert.equal(direct.exitCode, 0)
    assert.equal(direct.stdout.trim(), "direct:pulse:$ok:'q'")

    const r1 = await manager.execute({
      runtime: 'python-repl',
      code: [
        'import struct',
        'with open("sample.bin", "rb") as f:',
        '    blob = f.read()',
        'def u32(off):',
        '    return struct.unpack_from(">I", blob, off)[0]',
        'print(hex(u32(0)))',
      ].join('\n'),
      cwd: workDir,
      env: process.env,
      timeoutMs: 10_000,
      sessionKey: 'test-py-repl',
    })
    assert.equal(r1.exitCode, 0)
    assert.equal(r1.replReused, false)
    assert.equal(r1.stdout.trim(), '0xdeadbeef')

    const r2 = await manager.execute({
      runtime: 'python-repl',
      code: 'print(hex(u32(4)), len(blob))',
      cwd: workDir,
      env: process.env,
      timeoutMs: 10_000,
      sessionKey: 'test-py-repl',
    })
    assert.equal(r2.exitCode, 0)
    assert.equal(r2.replReused, true)
    assert.equal(r2.stdout.trim(), '0x1020304 8')

    const rReset = await manager.execute({
      runtime: 'python-repl',
      code: 'print("blob" in globals())',
      cwd: workDir,
      env: process.env,
      timeoutMs: 10_000,
      sessionKey: 'test-py-repl',
      resetRepl: true,
    })
    assert.equal(rReset.exitCode, 0)
    assert.equal(rReset.replReset, true)
    assert.equal(rReset.stdout.trim(), 'False')
  })
})

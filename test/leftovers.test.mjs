// What a check leaves behind, however it ends (nothing), and what it does when its port is taken. A stand-in for a server
// and a check of it, so that no build is needed: `bun test ./test/leftovers.test.mjs`.
import { afterAll, describe, expect, setDefaultTimeout, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { limited } from './lib.mjs'

const dir = mkdtempSync(join(tmpdir(), 'vein-leftovers-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))
const file = (name, text) => {
  writeFileSync(join(dir, name), text)
  return join(dir, name)
}

// Like an app's server: a second process behind it, here with a port of its own so that it shows when it is left.
const behind = file('behind.mjs', `Bun.serve({ port: Number(process.argv[2]), hostname: '127.0.0.1', fetch: () => new Response() })`)
const server = file(
  'server.mjs',
  `const [port, second] = process.argv.slice(2)
  Bun.spawn([process.execPath, ${JSON.stringify(behind)}, second])
  for (;;) try { await fetch('http://127.0.0.1:' + second); break } catch { await Bun.sleep(20) }
  Bun.serve({ port: Number(port), hostname: '127.0.0.1', fetch: () => new Response() })`,
)
const check = file(
  'check.mjs',
  `import { chromium } from ${JSON.stringify(Bun.resolveSync('playwright', import.meta.dir))}
  import { answers, port, serve } from ${JSON.stringify(join(import.meta.dir, 'lib.mjs'))}
  const [how, first, second] = process.argv.slice(2)
  const PORT = await port(Number(first))
  console.log('began')
  const srv = serve([process.execPath, ${JSON.stringify(server)}, first, second])
  await answers(srv, 'http://127.0.0.1:' + PORT)
  await (await chromium.launch()).newPage()
  // Everything it has started by now, for the test to look for.
  const list = Bun.spawnSync(['ps', '-A', '-o', 'pid=,ppid=']).stdout.toString().trim().split('\\n').map(l => l.trim().split(/\\s+/).map(Number))
  const mine = new Set([process.pid])
  for (let size = 0; size < mine.size; ) {
    size = mine.size
    for (const [pid, parent] of list) if (mine.has(parent)) mine.add(pid)
  }
  mine.delete(process.pid)
  console.log('started ' + [...mine].join(' '))
  if (how === 'passes') process.exit(0)
  if (how === 'fails') process.exit(1)
  if (how === 'throws') throw Error('on purpose')
  if (how === 'frozen') {
    // As a check of a stopped app does, with an error before it lets it go on.
    const app = Bun.spawnSync(['pgrep', '-P', String(srv.pid)]).stdout.toString()
    process.kill(Number(app), 'SIGSTOP')
    throw Error('on purpose')
  }
  if (how === 'stuck') for (;;) {}
  await Bun.sleep(600_000)`,
)

const free = () => {
  const s = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Response() }),
    n = s.port
  s.stop(true)
  return n
}
const taken = async port => {
  try {
    await fetch('http://127.0.0.1:' + port)
    return true
  } catch {
    return false
  }
}
// Gone, or waiting only to be collected.
const alive = pid =>
  /^[^Z\s]/.test(
    Bun.spawnSync(['ps', '-o', 'stat=', '-p', String(pid)])
      .stdout.toString()
      .trim(),
  )

async function nothingLeft(text, ports) {
  const started = text.match(/^started (.*)$/m)?.[1].split(' ')
  // The server, the process behind it and a browser.
  expect(started?.length).toBeGreaterThan(2)
  // What was orphaned a moment ago may take another to go.
  for (const end = Date.now() + 2000; started.some(alive) && Date.now() < end;) await Bun.sleep(20)
  expect(started.filter(alive)).toEqual([])
  for (const port of ports) expect(await taken(port)).toBe(false)
}

// Each starts a browser, and two of them wait for a time limit.
setDefaultTimeout(40_000)

describe('a check leaves nothing running', () => {
  for (const [how, code] of [
    ['passes', 0],
    ['fails', 1],
    ['throws', 1],
    ['frozen', 1],
  ])
    test(`one that ${how === 'frozen' ? 'fails while the app is frozen' : how}`, async () => {
      const ports = [free(), free()],
        r = await limited([check, how, ...ports.map(String)], 30_000)
      expect(r.code).toBe(code)
      await nothingLeft(r.text, ports)
    })

  for (const [name, how, code] of [
    ['one that runs out of time', 'waits', 143],
    // Too busy to hear that its time is up, so it is stopped from outside.
    ['one that runs out of time and is stuck', 'stuck', 137],
  ])
    test(name, async () => {
      const ports = [free(), free()],
        r = await limited([check, how, ...ports.map(String)], 15_000, { grace: 1000 })
      expect(r.code).toBe(code)
      await nothingLeft(r.text, ports)
    })

  for (const [signal, code] of [
    ['SIGINT', 130],
    ['SIGTERM', 143],
  ])
    test(`one that gets ${signal}`, async () => {
      const ports = [free(), free()],
        p = Bun.spawn([process.execPath, check, 'waits', ...ports.map(String)], { stdout: 'pipe', stderr: 'inherit' })
      let text = ''
      const read = new TextDecoder()
      for await (const d of p.stdout) {
        text += read.decode(d, { stream: true })
        if (/^started .*\n/m.test(text)) p.kill(signal)
      }
      expect(await p.exited).toBe(code)
      await nothingLeft(text, ports)
    })
})

describe('a check whose port is taken', () => {
  for (const hostname of ['127.0.0.1', '0.0.0.0'])
    test(`says so and does not begin, with one listening on ${hostname}`, async () => {
      let asked = 0
      const other = Bun.serve({ port: 0, hostname, fetch: () => (asked++, new Response()) }),
        port = other.port
      const r = await limited([check, 'passes', String(port), String(free())], 30_000)
      other.stop(true)
      expect(r.code).toBe(1)
      expect(r.text).toContain(`port ${port} is already taken`)
      expect(r.text).not.toContain('began')
      expect(asked).toBe(0)
    })
})

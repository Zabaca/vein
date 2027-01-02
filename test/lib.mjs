import { existsSync, readFileSync } from 'fs'
import { join } from 'path'
import { chromium } from 'playwright'
import { root } from '../tools/blood.mjs'
// A machine may have a Chromium of its own and no way to download Playwright's: CHROMIUM names it.
const own = process.env.CHROMIUM || process.env.TR_CHROMIUM
if (own) {
  const launch = chromium.launch.bind(chromium)
  chromium.launch = options => launch({ executablePath: own, ...options })
}
// However a check ends (passed, failed, an error nothing caught, Ctrl-C or a TERM), whatever it started is stopped with
// it: servers, the processes behind them, browsers and builds. A check killed with KILL can't, and the next one then
// finds its port taken, which `port` says.
process.on('exit', () => stopTree(process.pid))
for (const [signal, number] of Object.entries({ SIGHUP: 1, SIGINT: 2, SIGTERM: 15 })) process.on(signal, () => process.exit(128 + number))

const processes = () =>
  Bun.spawnSync(['ps', '-A', '-o', 'pid=,ppid=,stat='])
    .stdout.toString()
    .trim()
    .split('\n')
    .map(line => line.trim().split(/\s+/))
    .map(([pid, parent, state]) => ({ pid: Number(pid), parent: Number(parent), state }))

/** Stops every process that `top` started, and theirs, and `top` too unless it is this one. Returns once they're gone. */
export function stopTree(top) {
  const held = new Set()
  const hold = pid => {
    if (pid === process.pid || held.has(pid)) return false
    try {
      process.kill(pid, 'SIGSTOP')
    } catch {
      return false // gone already
    }
    held.add(pid)
    return true
  }
  hold(top)
  // Each is held still as it is found, so that none starts another unseen. Again until there is no new one.
  for (let more = true; more;) {
    more = false
    const list = processes(),
      tree = new Set([top])
    for (let size = 0; size < tree.size;) {
      size = tree.size
      for (const p of list) if (tree.has(p.parent)) tree.add(p.pid)
    }
    for (const pid of tree) if (hold(pid)) more = true
  }
  for (const pid of held)
    try {
      process.kill(pid, 'SIGKILL')
    } catch {}
  // A port is free only once its process is gone. One that waits to be collected (`Z`) has let go of it.
  for (const end = Date.now() + 2000; held.size && Date.now() < end; Bun.sleepSync(10))
    if (!processes().some(p => held.has(p.pid) && !p.state.startsWith('Z'))) break
}

/**
 * The port `n` that a check's server is to have, or the end of the check when something has it already: the check would
 * talk to that instead. Call it before anything else is done.
 */
export async function port(n) {
  const reached = hostname =>
    Bun.connect({ hostname, port: n, socket: { data() {} } }).then(
      s => (s.end(), true),
      () => false,
    )
  let taken = (await reached('127.0.0.1')) || (await reached('::1'))
  // One that listens on another of this machine's addresses.
  for (const hostname of ['127.0.0.1', '0.0.0.0'])
    try {
      Bun.listen({ hostname, port: n, socket: { data() {} } }).stop(true)
    } catch {
      taken = true
    }
  if (!taken) return n
  console.log(
    `FAIL port ${n} is already taken: something else listens there, such as a server left by an earlier run. Stop it, then run this check again.`,
  )
  process.exit(1)
}

/**
 * Runs a check, `bun` with `args`, for `ms` at most. One that takes longer is told to end, and stops what it started as
 * it does; one too stuck to do that within `grace` is stopped from here, with all of it. With `echo`, what it says also
 * goes there as it comes.
 */
export async function limited(args, ms, { cwd, grace = 10_000, echo } = {}) {
  const p = Bun.spawn(['bun', ...args], { cwd, stdout: 'pipe', stderr: 'pipe' })
  let force
  const stop = setTimeout(() => {
    console.error(args.join(' ') + ' took too long')
    p.kill()
    force = setTimeout(() => stopTree(p.pid), grace)
  }, ms)
  const keep = async stream => {
    const text = new TextDecoder()
    let all = ''
    for await (const d of stream) {
      const more = text.decode(d, { stream: true })
      all += more
      echo?.write(more)
    }
    return all
  }
  const said = await Promise.all([keep(p.stdout), keep(p.stderr)])
  const code = await p.exited
  clearTimeout(stop)
  clearTimeout(force)
  return { code, text: said.join('').trim() }
}
// The status for a request that reached this machine under `host`.
export const as = (host, url, more) => fetch(url, { ...more, headers: { ...more?.headers, host } }).then(r => r.status)
export const out = join(root, 'test-out')

// Starts a server and keeps what it says, so that one which doesn't answer fails in its own words. With `log`, its
// ordinary output goes to that file, and what it says on the error side still shows as it comes.
export function serve(args, { log, ...options } = {}) {
  const p = Bun.spawn(args, { ...options, stdout: log ? Bun.file(log) : 'pipe', stderr: 'pipe' })
  let said = ''
  const keep = async (stream, echo) => {
    const text = new TextDecoder()
    for await (const d of stream) {
      const more = text.decode(d, { stream: true })
      said += more
      if (echo) process.stderr.write(more)
    }
  }
  const all = Promise.all([keep(p.stderr, log), log ? null : keep(p.stdout)])
  p.words = async () => {
    // Something the server started may hold the pipes open after it has gone.
    await Promise.race([all, Bun.sleep(500)])
    return (log && existsSync(log) ? readFileSync(log, 'utf8') : '') + said
  }
  // One that gives up by itself in the middle of a check says why. A check stops its servers with a signal.
  p.exited.then(async code => {
    if (p.answered && !p.signalCode && code) console.log(`a server stopped with ${code}:\n${await p.words()}`)
  })
  return p
}
// Asks `url` until the server `p` answers, for `ms` at most.
export async function answers(p, url, ms = 5000) {
  for (const end = Date.now() + ms; Date.now() < end && p.exitCode === null && p.signalCode === null; await Bun.sleep(50))
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(Math.max(1, end - Date.now())) })
      p.answered = true
      return r
    } catch {}
  const how = p.exitCode === null && p.signalCode === null ? `did not answer in ${ms / 1000} s` : 'stopped before it answered'
  p.kill()
  await p.exited
  throw Error(`the server at ${url} ${how}. It said:\n${(await p.words()) || '(nothing)'}`)
}

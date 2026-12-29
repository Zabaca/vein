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

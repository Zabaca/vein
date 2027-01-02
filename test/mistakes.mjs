// A mistake in the test app's code (test/probe): it ends the program, which says what and where. Started again, as a
// host would do it, open pages carry on.
import { chromium } from 'playwright'
import { rmSync } from 'fs'
import { command } from '../tools/blood.mjs'
import { answers, out, port, serve } from './lib.mjs'

const cwd = out + '/probe',
  PORT = await port(27871),
  u = `http://127.0.0.1:${PORT}/`,
  args = [...command('./probeserver'), String(PORT), 'mistakes.db', 'files']
let bad = 0
const ok = (n, c, x = '') => {
  if (!c) bad++
  console.log(c ? 'ok  ' : 'FAIL', n, c ? '' : x)
}
const running = () =>
  Bun.spawnSync(['pgrep', '-f', `probeserver ${PORT} `])
    .stdout.toString()
    .split('\n')
    .filter(Boolean)
    .map(Number)
for (const x of ['', '-wal', '-shm']) rmSync(cwd + '/mistakes.db' + x, { force: true })

let srv
const start = async () => {
  srv = serve(args, { cwd })
  await answers(srv, u)
  // That it stops with an error is what is checked here, so `serve` need not say it.
  srv.answered = false
}
const ended = () => Promise.race([srv.exited, Bun.sleep(5000).then(() => 'still running')])
const traps = async () => (await srv.words()).match(/blood trap: .* at .*server\.blood:\d+/g)?.length ?? 0
await start()

const b = await chromium.launch(),
  errs = []
const open = async (path, who) => {
  const context = await b.newContext()
  await context.addCookies([{ name: 'who', value: who, url: u }])
  const p = await context.newPage()
  p.setDefaultTimeout(8000)
  p.on('pageerror', e => errs.push(e.message))
  await p.goto(u + path)
  await p.waitForFunction('window.ready')
  return p
}
const shows = (p, text, ms = 15_000) =>
  p
    .locator('#notes', { hasText: text })
    .waitFor({ timeout: ms })
    .then(
      () => true,
      () => false,
    )
const keep = async (p, note) => {
  await p.fill('[aria-label=Note]', note)
  await p.click('text=Keep')
}
const notes = async who => (await fetch(u + 'me', { headers: { cookie: 'who=' + who } })).text()

// Bob has a page open with something half typed, and saves from another device.
const bob = await open('me', 'bob'),
  other = await open('me', 'bob'),
  ann = await open('me', 'ann')
await keep(other, 'before')
await keep(ann, 'from ann')
ok('saved and live before anything goes wrong', (await shows(bob, 'before')) && (await shows(ann, 'from ann')))
ok('one process runs while the app serves', running().length === 1, running())
const box = bob.locator('[aria-label=Note]')
await box.pressSequentially('half typed')
await box.evaluate(e => e.setSelectionRange(4, 4))
await bob.evaluate(() => (window.same = 1))
const untouched = () => box.evaluate(e => [window.same, e.value, e.selectionStart, e.selectionEnd, document.activeElement === e].join())
const wanted = '1,half typed,4,4,true'

// The program ends, and is started again after `away` ms.
const stops = async (what, away = 0) => {
  const code = await ended(),
    said = await srv.words()
  ok(`${what}: ends the program with an error`, code === 101, [code, said])
  ok(`${what}: which prints what went wrong and where, once`, (await traps()) === 1, said)
  ok(`${what}: nothing is left running`, !running().length, running())
  await Bun.sleep(away)
  await start()
  await keep(other, 'after ' + what)
  ok(`${what}: started again, the open page is live again`, await shows(bob, 'after ' + what))
  ok(`${what}: what was typed there is still there, with the cursor`, (await untouched()) === wanted, await untouched())
}

// in `route`, and the server is away for a while
await fetch(u + 'crash', { keepalive: false }).catch(() => {})
await stops('a route', 12_000)

// a page
const eve = await open('plain', 'eve')
await eve.goto(u + 'boom').catch(() => {})
await stops('a page')

// a save
await ann.click('text=Crash')
await ann.locator('#broke', { hasText: 'Something went wrong' }).waitFor()
ok('a save with a mistake: the one who saved is told that it failed', true)
await stops('a save')
const kept = await notes('ann')
ok('what was saved before is there, and nothing half saved', kept.includes('from ann') && !kept.includes('half saved'), kept)
await keep(ann, 'ann again')
ok('and the next save works', await shows(ann, 'ann again'))

// a link, and the data of its page, cut off: asked again by itself
await eve.goto(u + 'plain')
await eve.waitForFunction('window.ready')
process.kill(srv.pid, 'SIGSTOP')
await eve.locator('nav a', { hasText: 'Write' }).click()
await eve.waitForTimeout(200)
srv.kill('SIGKILL')
await srv.exited
await Bun.sleep(1000)
await start()
await eve.waitForURL(u + 'write')
ok('a link that was cut off is asked again, and arrives', await eve.evaluate(() => !!window.ready))

// a save cut off is not sent again by the page, and the app is told
const cy = await open('me', 'cy')
let sent = 0
cy.on('request', r => r.url().endsWith('/_vein/call') && sent++)
process.kill(srv.pid, 'SIGSTOP')
await cy.click('text=Crash')
await cy.waitForTimeout(200)
srv.kill('SIGKILL')
await srv.exited
await cy.locator('#broke', { hasText: 'Something went wrong' }).waitFor()
await cy.waitForTimeout(1000)
ok('a save that was cut off is sent once by the page, which says that it failed', sent === 1, sent)
await start()

// a program's socket ends with the app, and can connect again
const program = () =>
  new Promise((done, failed) => {
    const ws = new WebSocket(u.replace('http', 'ws') + 'socket', { headers: { authorization: 'Bearer bot' } })
    ws.closed = new Promise(c => (ws.onclose = c))
    ws.onmessage = e => done([ws, e.data])
    ws.onerror = failed
  })
const [ws, hello] = await program()
await fetch(u + 'crash', { keepalive: false }).catch(() => {})
await ws.closed
await srv.exited
await start()
const [ws2, again] = await program()
ok('a program loses its socket and gets another', hello === 'hello bot' && again === 'hello bot', [hello, again])
ws2.close()

// a link to a page with a mistake is not asked again for ever, by a host that starts the app each time it stops
await eve.goto(u + 'plain')
await eve.waitForFunction('window.ready')
let restarts = 0,
  hosting = true
const host = (async () => {
  while (hosting) {
    await srv.exited
    if (!hosting) break
    restarts++
    await start().catch(() => {})
  }
})()
await eve.locator('nav a', { hasText: 'Boom' }).click()
// The browser shows that it can't be had; `waitForURL` would give up on that rather than wait for it.
for (const end = Date.now() + 15_000; !eve.url().startsWith('chrome-error:') && Date.now() < end;) await Bun.sleep(50)
const there = eve.url()
await Bun.sleep(3000)
ok(
  'a link to a page with a mistake is asked again, then left to the browser',
  // Three times its data and once itself, each of which the browser may send twice.
  there.startsWith('chrome-error:') && restarts >= 2 && restarts <= 8,
  [there, restarts],
)
hosting = false

await b.close()
ok('no page errors', !errs.length, errs)

// stopping
for (const signal of ['SIGTERM', 'SIGINT']) {
  if (signal === 'SIGINT') await start()
  const one = running().length
  srv.kill(signal)
  await ended()
  ok(`${signal} ends it in good order, and nothing is left running`, one === 1 && srv.signalCode === signal && !running().length, [
    one,
    srv.signalCode,
    running(),
  ])
}
await host

// As the first process of a container, which is sent no signal it hasn't asked for. Not every machine lets one be made.
const first = ['unshare', '-Urpf', '--kill-child']
if (Bun.which('unshare') && Bun.spawnSync([...first, 'true']).exitCode === 0) {
  for (const [signal, number] of [['SIGTERM', 15], ['SIGINT', 2]]) {
    srv = serve([...first, ...args], { cwd })
    await answers(srv, u)
    srv.answered = false
    // To the app itself, whose command line has no `unshare` before it.
    const app = running().find(pid => pid !== srv.pid)
    process.kill(app, signal)
    const code = await ended()
    ok(`${signal} also ends it where it is the first process`, code === 128 + number && !running().length, [code, running()])
    srv.kill('SIGKILL')
  }
} else console.log('--   not checked as the first process of a container: this machine lets none be made')

// a port that is taken is said, and ends it
const holder = Bun.listen({ hostname: '127.0.0.1', port: PORT, socket: { data() {} } })
srv = serve(args, { cwd })
const status = await Promise.race([srv.exited, Bun.sleep(10_000).then(() => 'still running')])
const why = await srv.words()
ok('a port in use is said, and ends it', status === 2 && why.includes('the port is in use'), [status, why])
srv.kill()
holder.stop()

console.log(bad ? `${bad} failed` : 'all passed')
process.exit(bad ? 1 : 0)

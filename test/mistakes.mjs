// A mistake in the test app's code (test/probe): it cuts off what was being answered, the app is back at once by itself,
// and open pages carry on.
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
// The server's two processes, whichever of them is left.
const running = () =>
  Bun.spawnSync(['pgrep', '-f', `probeserver ${PORT} `])
    .stdout.toString()
    .split('\n')
    .filter(Boolean)
    .map(Number)
const gone = async (ms = 2000) => {
  for (const end = Date.now() + ms; running().length && Date.now() < end;) await Bun.sleep(20)
  return !running().length
}
for (const x of ['', '-wal', '-shm']) rmSync(cwd + '/mistakes.db' + x, { force: true })

let srv = serve(args, { cwd })
await answers(srv, u)
// The app's process: the one that the other started.
const app = () => Number(Bun.spawnSync(['pgrep', '-P', String(srv.pid)]).stdout.toString())
// How long until the app answers. Each try gets a tenth of a second: a knock that the machine loses while the port is
// being opened is sent again only after a whole one, which says nothing about the app.
const back = async () => {
  const from = performance.now()
  while (performance.now() - from < 5000)
    try {
      await (await fetch(u + 'hello', { keepalive: false, signal: AbortSignal.timeout(100) })).text()
      return performance.now() - from
    } catch {
      await Bun.sleep(5)
    }
  return Infinity
}
// Asks on a connection of its own, so that nothing sends it again: the status, or `cut` for no answer.
const ask = (path, options) =>
  fetch(u + path, { keepalive: false, ...options }).then(
    r => r.status,
    () => 'cut',
  )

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
const shows = (p, text, ms = 8000) =>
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
const times = (text, part) =>
  text
    .match(/<p id="notes">([^<]*)</)?.[1]
    .split('; ')
    .filter(n => n === part).length ?? 0

// Bob has a page open with something half typed, and saves from another device.
const bob = await open('me', 'bob'),
  other = await open('me', 'bob'),
  ann = await open('me', 'ann')
await keep(other, 'before')
await keep(ann, 'from ann')
ok('saved and live before anything goes wrong', (await shows(bob, 'before')) && (await shows(ann, 'from ann')))
const box = bob.locator('[aria-label=Note]')
await box.pressSequentially('half typed')
await box.evaluate(e => e.setSelectionRange(4, 4))
await bob.evaluate(() => (window.same = 1))
const untouched = () => box.evaluate(e => [window.same, e.value, e.selectionStart, e.selectionEnd, document.activeElement === e].join())
const wanted = '1,half typed,4,4,true'

// How many mistakes there have been. A browser sends a request again by itself when the connection it kept is closed
// under it, and that one is a mistake more if the app is back by then: so what a page's requests made is counted.
let met = 0
const traps = async p => (await p.words()).match(/blood trap: bounds_check in probeserver:.* at .*server\.blood:\d+/g)?.length ?? 0
// After each mistake the app is back at once, Bob saves, and the open page shows it without being loaded anew.
const goesOn = async what => {
  const took = await back()
  ok(`${what}: the app is back within a quarter of a second`, took < 250, took)
  await keep(other, 'after ' + what)
  ok(`${what}: another saves, and the open page hears of it again`, await shows(bob, 'after ' + what))
  ok(`${what}: what was typed there is still there, with the cursor`, (await untouched()) === wanted, await untouched())
}

// a route
const route = await ask('crash')
met++
ok('a route with a mistake: cut off', route === 'cut', route)
await goesOn('a route')

// a page
const eve = await open('plain', 'eve')
let from = await traps(srv)
const loaded = await eve.goto(u + 'boom').then(
  () => 'loaded',
  () => 'cut',
)
await goesOn('a page')
const asks = (await traps(srv)) - from
met += asks
ok('a page with a mistake: cut off', loaded === 'cut' && asks >= 1 && asks <= 2, [loaded, asks])

// a server function, with another's save on its way at the same moment
await Promise.all([ann.click('text=Crash'), keep(other, 'at the same moment')])
met++
await ann.locator('#broke', { hasText: 'Something went wrong' }).waitFor()
ok('a server function with a mistake: the one who called it is told that it failed', true)
await goesOn('a server function')
ok('a save on its way at that moment ran once at most', times(await notes('bob'), 'at the same moment') <= 1, await notes('bob'))

const kept = await notes('ann')
ok('what was saved before is there, and nothing half saved', kept.includes('from ann') && !kept.includes('half saved'), kept)
await keep(ann, 'ann again')
ok('and the database is not locked', await shows(ann, 'ann again'))

// A browser sends a request again by itself when the connection it kept closes under it, also one that has run.
const call = (id, op, ...of) =>
  ask('_vein/call', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-vein-try': id, cookie: 'who=dan' },
    body: JSON.stringify({ path: '/me', call: { op, args: of.map(a => JSON.stringify(a)) } }),
  })
const first = await call('page.1', 'keep', 'only once')
await ask('crash')
met++
await back()
const second = await call('page.1', 'keep', 'only once')
ok('a save sent again after the app stopped is refused', first === 200 && second === 500, [first, second])
ok('and has run once', times(await notes('dan'), 'only once') === 1, await notes('dan'))
ok('a new one runs', (await call('page.2', 'keep', 'the next')) === 200 && times(await notes('dan'), 'the next') === 1, await notes('dan'))
const crashing = await call('page.3', 'crash')
met++
await back()
const resent = await call('page.3', 'crash')
ok('so is the one that stopped it, which is not run again', crashing === 'cut' && resent === 500, [crashing, resent])

// a link, and the data of its page, cut off: asked again by itself
await eve.goto(u + 'plain')
await eve.waitForFunction('window.ready')
let pid = app()
process.kill(pid, 'SIGSTOP')
await eve.locator('nav a', { hasText: 'Write' }).click()
await eve.waitForTimeout(200)
process.kill(pid, 'SIGKILL')
await eve.waitForURL(u + 'write')
ok('a link that was cut off is asked again, and arrives', (await eve.evaluate(() => !!window.ready)) && app() !== pid)

// a save cut off is not sent again by the page, and the app is told
await back()
const cy = await open('me', 'cy')
let sent = 0
cy.on('request', r => r.url().endsWith('/_vein/call') && sent++)
from = await traps(srv)
pid = app()
process.kill(pid, 'SIGSTOP')
await cy.click('text=Crash')
await cy.waitForTimeout(200)
process.kill(pid, 'SIGKILL')
await cy.locator('#broke', { hasText: 'Something went wrong' }).waitFor()
await cy.waitForTimeout(1000)
// The app never read it, so the browser's own second one is the first to be run.
const ran = (await traps(srv)) - from
met += ran
ok('a save that was cut off is sent once by the page, which says that it failed', sent === 1 && ran <= 1, [sent, ran])

// a link to a page with a mistake is not asked again for ever
await back()
const until = await traps(srv)
await eve.goto(u + 'plain')
await eve.waitForFunction('window.ready')
await eve.locator('nav a', { hasText: 'Boom' }).click()
// The browser shows that it can't be had; `waitForURL` would give up on that rather than wait for it.
for (const end = Date.now() + 15_000; !eve.url().startsWith('chrome-error:') && Date.now() < end;) await Bun.sleep(50)
const there = eve.url()
await Bun.sleep(3000)
const stops = (await traps(srv)) - until
met += stops
ok(
  'a link to a page with a mistake is asked again, then left to the browser',
  // Three times its data and once itself, each of which the browser may send twice.
  there.startsWith('chrome-error:') && stops >= 2 && stops <= 8,
  [there, stops],
)

// ten in a row, each as soon as the app is back
let slowest = 0
for (let i = 0; i < 10; i++) {
  await ask('crash')
  met++
  slowest = Math.max(slowest, await back())
}
ok('ten mistakes in a row: back within a quarter of a second each time, and still running', slowest < 250 && running().length === 2, [
  slowest,
  running(),
])

// a program's socket ends with the app, and can connect again
const program = () =>
  new Promise((done, failed) => {
    const ws = new WebSocket(u.replace('http', 'ws') + 'socket', { headers: { authorization: 'Bearer bot' } })
    ws.closed = new Promise(c => (ws.onclose = c))
    ws.onmessage = e => done([ws, e.data])
    ws.onerror = failed
  })
const [ws, hello] = await program()
await ask('crash')
met++
await ws.closed
await back()
const [ws2, again] = await program()
ok('a program loses its socket and gets another', hello === 'hello bot' && again === 'hello bot', [hello, again])
ws2.close()

await b.close()
ok('no page errors', !errs.length, errs)

ok('each time, what went wrong and where is printed', (await traps(srv)) === met, [await traps(srv), met, await srv.words()])

// stopping
for (const signal of ['SIGTERM', 'SIGINT']) {
  if (signal === 'SIGINT') {
    srv = serve(args, { cwd })
    await answers(srv, u)
  }
  const two = running().length
  srv.kill(signal)
  await srv.exited
  ok(`${signal} stops all of it`, two === 2 && (await gone()), [two, running()])
}
srv = serve(args, { cwd })
await answers(srv, u)
srv.kill('SIGKILL')
await srv.exited
ok('and even a killed one leaves nothing behind', await gone(), running())

// an app that stops as soon as it has started
srv = serve([...args, 'fails-at-start'], { cwd })
const code = await Promise.race([srv.exited, Bun.sleep(10_000).then(() => 'still running')])
const said = await srv.words()
ok(
  'an app that fails as soon as it starts is given up after three tries, and says so',
  code === 101 && (await traps(srv)) === 3 && said.includes('not started again') && (await gone()),
  [code, said],
)
srv.kill()

// an app that listens and then stops, before anything is asked of it: here it is killed, each time it has begun to
// listen. A connection that asks for nothing tells that it has.
srv = serve(args, { cwd })
const listens = () =>
  Bun.connect({ hostname: '127.0.0.1', port: PORT, socket: { data() {} } }).then(
    s => (s.end(), true),
    () => false,
  )
let kills = 0,
  last = 0
for (const end = Date.now() + 20_000; kills < 5 && srv.exitCode === null && Date.now() < end; await Bun.sleep(10)) {
  const child = app()
  if (!child || child === last || !(await listens())) continue
  // Long enough for it to have said that it listens.
  await Bun.sleep(100)
  process.kill(child, 'SIGKILL')
  last = child
  kills++
}
const ended = await Promise.race([srv.exited, Bun.sleep(5000).then(() => 'still running')])
const last_words = await srv.words()
ok(
  'an app that stops before anything is asked of it is given up after three times, and says so',
  kills === 3 && ended === 101 && last_words.includes('the app stopped 3 times as soon as it was started') && (await gone()),
  [kills, ended, last_words],
)
srv.kill()

// a port that is taken is said at once, and the app is not started over and over for it
const holder = Bun.listen({ hostname: '127.0.0.1', port: PORT, socket: { data() {} } })
srv = serve(args, { cwd })
const status = await Promise.race([srv.exited, Bun.sleep(10_000).then(() => 'still running')])
const why = await srv.words()
ok('a port in use is said, and ends it', status === 2 && why.includes('the port is in use') && !why.includes('started again'), [
  status,
  why,
])
srv.kill()
holder.stop()

console.log(bad ? `${bad} failed` : 'all passed')
process.exit(bad ? 1 : 0)

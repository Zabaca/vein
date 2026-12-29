// A mistake in the test app's code (test/probe): it costs the one who meets it an error, and nobody else anything.
import { chromium } from 'playwright'
import { rmSync } from 'fs'
import { command } from '../tools/blood.mjs'
import { answers, out, serve } from './lib.mjs'

const cwd = out + '/probe',
  PORT = 27871,
  u = `http://127.0.0.1:${PORT}/`,
  args = [...command('./probeserver'), String(PORT), 'mistakes.db', 'files']
let bad = 0
const ok = (n, c, x = '') => {
  if (!c) bad++
  console.log(c ? 'ok  ' : 'FAIL', n, c ? '' : x)
}
// The server's two processes, whichever of them is left.
const running = () => Bun.spawnSync(['pgrep', '-f', `probeserver ${PORT} `]).stdout.toString().split('\n').filter(Boolean).map(Number)
const gone = async (ms = 2000) => {
  for (const end = Date.now() + ms; running().length && Date.now() < end;) await Bun.sleep(20)
  return !running().length
}
Bun.spawnSync(['pkill', '-9', '-f', `probeserver ${PORT} `]) // left by a run that crashed
await gone()
for (const x of ['', '-wal', '-shm']) rmSync(cwd + '/mistakes.db' + x, { force: true })

let srv = serve(args, { cwd })
await answers(srv, u)
const b = await chromium.launch(),
  errs = []
const open = async (path, who) => {
  const context = await b.newContext()
  await context.addCookies([{ name: 'who', value: who, url: u }])
  const p = await context.newPage()
  p.setDefaultTimeout(6000)
  p.on('pageerror', e => errs.push(e.message))
  await p.goto(u + path)
  await p.waitForFunction('window.ready')
  return p
}
const shows = (p, text, ms = 2000) =>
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

let met = 0
// After each mistake, Bob saves at once, and the open page shows it without being loaded anew.
const goesOn = async what => {
  const from = performance.now()
  await keep(other, 'after ' + what)
  const there = await shows(bob, 'after ' + what)
  ok(`${what}: the other visitor saves, and the open page shows it within 2 s`, there && performance.now() - from < 2000, performance.now() - from)
  ok(`${what}: what was typed there is still there, with the cursor`, (await untouched()) === wanted, await untouched())
}
const errorPage = async p => [await p.locator('h1').innerText(), await p.title()].join()

// a page
const eve = await open('plain', 'eve')
const loaded = await eve.goto(u + 'boom')
met++
ok('a page with a mistake: an error page', loaded.status() === 500 && (await errorPage(eve)) === 'Something went wrong,Something went wrong', [
  loaded.status(),
  await errorPage(eve),
])
await goesOn('a page')

// reached by a link: the app asks for the page's data, then the browser for the page
await eve.goto(u + 'plain')
await eve.waitForFunction('window.ready')
await eve.locator('nav a', { hasText: 'Boom' }).click()
await eve.locator('h1', { hasText: 'Something went wrong' }).waitFor()
met += 2
ok('the same by a link: an error page', true)
await goesOn('a link')

// a route
const route = await fetch(u + 'crash')
met++
ok('a route with a mistake: an error page', route.status === 500 && (await route.text()).includes('Something went wrong'), route.status)
await goesOn('a route')

// a server function, with another's save on its way at the same moment
const at = performance.now()
await Promise.all([ann.click('text=Crash'), keep(other, 'at the same moment')])
met++
await ann.locator('#broke', { hasText: 'Something went wrong' }).waitFor()
ok('a server function with a mistake: the one who called it is told', true)
ok('a save on its way at that moment is not lost', (await shows(bob, 'at the same moment')) && performance.now() - at < 2000)
await goesOn('a server function')

const notes = await (await fetch(u + 'me', { headers: { cookie: 'who=ann' } })).text()
ok('what was saved before is there, and nothing half saved', notes.includes('from ann') && !notes.includes('half saved'), notes)
await keep(ann, 'ann again')
ok('and the database is not locked', await shows(ann, 'ann again'))

// a program's socket ends with the app, and can connect again
const program = () =>
  new Promise((done, failed) => {
    const ws = new WebSocket(u.replace('http', 'ws') + 'socket', { headers: { authorization: 'Bearer bot' } })
    ws.closed = new Promise(c => (ws.onclose = c))
    ws.onmessage = e => done([ws, e.data])
    ws.onerror = failed
  })
const [ws, hello] = await program()
await fetch(u + 'crash')
met++
await ws.closed
const [ws2, again] = await program()
ok('a program loses its socket and gets another', hello === 'hello bot' && again === 'hello bot', [hello, again])
ws2.close()

await b.close()
ok('no page errors', !errs.length, errs)

const traps = async p => (await p.words()).match(/blood trap: bounds_check in probeserver:.* at .*server\.blood:\d+/g)?.length ?? 0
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

console.log(bad ? `${bad} failed` : 'all passed')
process.exit(bad ? 1 : 0)

// A mistake that stops the page's program in the browser (test/probe, /faulty): it is said, the page goes on from where
// it was, and one that can't be got over ends in a line that says so.
import { chromium } from 'playwright'
import { rmSync } from 'fs'
import { command } from '../tools/blood.mjs'
import { answers, out, port, serve } from './lib.mjs'

const cwd = out + '/probe',
  PORT = await port(27874),
  u = `http://127.0.0.1:${PORT}/`
let bad = 0
const ok = (n, c, x = '') => {
  if (!c) bad++
  console.log(c ? 'ok  ' : 'FAIL', n, c ? '' : x)
}
for (const x of ['', '-wal', '-shm']) rmSync(cwd + '/stops.db' + x, { force: true })
const srv = serve([...command('./probeserver'), String(PORT), 'stops.db', 'files'], { cwd })
await answers(srv, u)
const b = await chromium.launch(),
  errs = []

// A page of its own, so that no mistake counts towards another's. `before` sets up what it loads.
const open = async before => {
  const p = await (await b.newContext()).newPage()
  p.setDefaultTimeout(6000)
  p.said = []
  p.asked = []
  p.on('pageerror', e => errs.push(e.message))
  // Not what the browser itself says, as of an icon that isn't there.
  p.on('console', m => m.type() === 'error' && m.text().startsWith('Vein:') && p.said.push(m.text()))
  p.on('request', r => {
    const at = new URL(r.url()).pathname
    if (/^\/_vein\/(act|call|data|live)$/.test(at)) p.asked.push(at.slice(7))
  })
  await before?.(p)
  await p.goto(u + 'faulty')
  await p.waitForFunction('window.ready')
  await p.waitForTimeout(100)
  return p
}
const press = (p, name) => p.getByRole('button', { name, exact: true }).click()
const is = (p, id, text) =>
  p
    .locator(id, { hasText: new RegExp(`^${text}$`) })
    .waitFor()
    .then(
      () => true,
      () => false,
    )
const draft = p => p.locator('[aria-label=Draft]')
const fields = p =>
  p.evaluate(() => {
    const [a, b] = ['Draft', 'Loose'].map(n => document.querySelector(`[aria-label=${n}]`))
    return [a.value, a.selectionStart, a.selectionEnd, b.value].join()
  })
// Half typed, with the cursor in the middle.
const half = async p => {
  await p.fill('[aria-label=Loose]', 'loose')
  await draft(p).pressSequentially('half typed')
  await draft(p).evaluate(e => e.setSelectionRange(4, 4))
}
const stops = p => p.locator('#vein-stopped')

// one in `on`, in `draw` and in a component's own message
for (const [button, kind, what] of [
  ['Bad', 'reading past the end of a list or text', 'in the message Bad.'],
  ['Bad draw', 'a failed `assert`', 'while drawing after the message BadDraw.'],
  ['Trip', 'reading past the end of a list or text', 'in the message Trip of the component "faulty".'],
]) {
  const p = await open()
  await press(p, 'Press')
  await press(p, 'Tap')
  await half(p)
  await press(p, button)
  await p.waitForTimeout(100)
  ok(`${button}: the console says what, and in which message`, p.said.length === 1 && p.said[0].includes(`${kind}, ${what}`), p.said)
  ok(`${button}: the fields keep what was typed, with the cursor`, (await fields(p)) === 'half typed,4,4,loose', await fields(p))
  await press(p, 'Press')
  await press(p, 'Tap')
  ok(`${button}: the next press works, on the model as it was`, (await is(p, '#pressed', 2)) && (await is(p, '#taps', 2)), [
    await p.locator('#pressed').innerText(),
    await p.locator('#taps').innerText(),
  ])
  await draft(p).press('End')
  await draft(p).pressSequentially('!')
  ok(`${button}: and typing goes on`, (await fields(p)).startsWith('half typed!,11,11'), await fields(p))
  ok(`${button}: the page has not stopped`, (await stops(p).count()) === 0 && p.said.length === 1, p.said)
  await p.context().close()
}

// long after the page was opened: it goes back to a copy of the program's memory and what came after
const l = await open()
await half(l)
await press(l, 'Tap')
for (let i = 0; i < 130; i++) await press(l, 'Press')
await press(l, 'Tap')
await press(l, 'Trip')
await press(l, 'Press')
await press(l, 'Tap')
ok('after many messages nothing of them is lost', (await is(l, '#pressed', 131)) && (await is(l, '#taps', 3)), [
  await l.locator('#pressed').innerText(),
  await l.locator('#taps').innerText(),
])
ok('nor of what was typed', (await fields(l)) === 'half typed,4,4,loose', await fields(l))
await l.context().close()

// a save under way, and one pressed meanwhile: each is sent once
const held = [],
  s = await open(p => p.route('**/_vein/act', route => held.push(route)))
await press(s, 'Store')
await press(s, 'Bad')
await press(s, 'Store')
for (const end = Date.now() + 5000; held.length < 1 && Date.now() < end;) await s.waitForTimeout(20)
await held[0].continue()
for (const end = Date.now() + 5000; held.length < 2 && Date.now() < end;) await s.waitForTimeout(20)
await held[1]?.continue()
// What the server has taken, as another page of it shows.
const taken = async () => (await (await fetch(u + 'x')).text()).match(/<li id="said">([^<]*)</)?.[1]
for (const end = Date.now() + 5000; (await taken()) !== 'saved; saved' && Date.now() < end;) await s.waitForTimeout(20)
ok('saves waiting at a mistake are both taken', (await taken()) === 'saved; saved', await taken())
ok('and no more', s.asked.filter(a => a === 'act').length === 2, s.asked)
await s.context().close()

// three within ten seconds
const t = await open()
await half(t)
for (let i = 0; i < 3; i++) await press(t, 'Bad')
await stops(t).waitFor()
ok(
  'after three mistakes in ten seconds the page says that it has stopped',
  (await stops(t).innerText()).startsWith('This page has stopped. Load it again.'),
  await stops(t).innerText(),
)
ok('what was typed is still there to be copied', (await fields(t)) === 'half typed,4,4,loose', await fields(t))
t.asked.length = 0
await press(t, 'Store')
await press(t, 'Press')
await t.waitForTimeout(500)
ok('it asks the server nothing more, and says no more', !t.asked.length && t.said.length === 3, [t.asked, t.said])
await t.evaluate(() => (window.same = 1))
await stops(t).getByRole('button', { name: 'Load again' }).click()
await t.waitForFunction('window.ready && !window.same')
await press(t, 'Press')
ok('its button loads the page anew', (await is(t, '#pressed', 1)) && (await stops(t).count()) === 0)
await t.context().close()

// a `draw` that always fails: the browser is given a state that the server does not have
const spoil = p =>
  p.route(u + 'faulty', async route => {
    const r = await route.fetch(),
      html = await r.text()
    const body = html.replace(/(<script type="application\/json" id="vein-kept">)(.*?)(<\/script>)/s, (all, open, json, close) => {
      // Its names, then the page and what has been said.
      const kept = JSON.parse(json)
      kept[2] = JSON.stringify(['spoil'])
      return open + JSON.stringify(kept) + close
    })
    await route.fulfill({ response: r, body })
  })
const d = await open(spoil)
await stops(d).waitFor()
await d.waitForTimeout(1000)
ok('a page whose draw always fails shows the line', (await stops(d).count()) === 1)
ok('after it was started twice', d.said.length === 2 && d.said.every(x => x.includes('a failed `assert`, while starting')), d.said)
ok('and asks the server nothing', !d.asked.length, d.asked)
await d.context().close()

// an app's own line
const own = await open(async p => {
  await spoil(p)
  await p.route('**/_vein/files/start.js', async route => {
    const r = await route.fetch(),
      js = await r.text()
    await route.fulfill({ response: r, body: js.replace('kept,', "kept, stopped: 'Sidan har stannat.', again: 'Ladda om',") })
  })
})
await stops(own).waitFor()
ok('an app writes its own line', (await stops(own).innerText()) === 'Sidan har stannat. Ladda om', await stops(own).innerText())

await b.close()
ok('no page errors', !errs.length, errs)
srv.kill()
console.log(bad ? `${bad} failed` : 'all passed')
process.exit(bad ? 1 : 0)

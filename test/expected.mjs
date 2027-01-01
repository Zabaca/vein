// What a visitor expects of any page (test/probe, /expected) in a real browser, with no script of the app's own:
// typing and clicks are not lost, a page that is away comes back, and one line or attribute does the rest.
import { rmSync } from 'fs'
import { chromium } from 'playwright'
import { command } from '../tools/blood.mjs'
import { answers, out, port, serve } from './lib.mjs'

const cwd = out + '/probe',
  PORT = await port(27873),
  u = `http://127.0.0.1:${PORT}/`
let bad = 0,
  srv
const ok = (n, c, x = '') => {
  if (!c) bad++
  console.log(c ? 'ok  ' : 'FAIL', n, c ? '' : x)
}
const up = async () => {
  srv = serve([...command('./probeserver'), String(PORT), 'expected.db', 'files'], { cwd })
  return answers(srv, u)
}
for (const x of ['', '-wal', '-shm']) rmSync(cwd + '/expected.db' + x, { force: true })
await up()
const b = await chromium.launch(),
  errs = []
const fresh = async (path = 'expected', before) => {
  const context = await b.newContext({ timezoneId: 'Asia/Tokyo', locale: 'en-GB' })
  const p = await context.newPage()
  p.setDefaultTimeout(8000)
  p.on('pageerror', e => errs.push(e.message))
  await before?.(p)
  await p.goto(u + path, { waitUntil: before ? 'commit' : 'load' })
  return p
}
const open = async (path, before) => {
  const p = await fresh(path, before)
  await p.waitForFunction('window.ready')
  await p.waitForTimeout(100)
  return p
}
// Holds back what goes to `address` until it is let go.
const hold = async (p, address) => {
  let go
  const held = new Promise(f => (go = f))
  await p.route(address, async r => (await held, await r.continue()))
  return go
}
const text = (p, id) => p.locator('#' + id).innerText()

// before the script has taken the page over
let release
let p = await fresh('expected', async p => (release = await hold(p, '**/_vein/files/start.js')))
await p.locator('[aria-label=Add]').waitFor()
await p.locator('[aria-label=Add]').pressSequentially('milk')
await p.locator('[aria-label=Add]').press('Enter')
await p.locator('text=Count').click()
await p.locator('text=Count').click()
await p.locator('[type=checkbox]').click()
ok('a form sent before the script has arrived stays on the page', p.url() === u + 'expected', p.url())
ok('a time is readable before then, in UTC', /2026.*UTC/.test(await text(p, 'when')), await text(p, 'when'))
release()
await p.waitForFunction('window.ready')
await p.waitForTimeout(200)
const early = [await text(p, 'added'), await text(p, 'counted'), await text(p, 'ticked'), await p.inputValue('[aria-label=Add]')]
ok('and then Enter and every click are done, once each', early.join() === 'milk,2,true,', early)
ok('the box is ticked as it was left', await p.locator('[type=checkbox]').isChecked())

// what the app's script sends right after `mount` is there for what was pressed before it
p = await fresh('expected', async p => {
  await p.route('**/_vein/files/start.js', async r => {
    const script = await (await r.fetch()).text()
    const sends = script.replace('window.ready = true', "window.app.send('Draft', 'from the script')\nwindow.ready = true")
    release = () => r.fulfill({ body: sends, contentType: 'text/javascript' })
  })
  release = null
})
await p.locator('[aria-label=Add]').waitFor()
await p.locator('[aria-label=Add]').press('Enter')
await p.locator('text=Count').click()
while (!release) await p.waitForTimeout(10)
await release()
await p.waitForFunction('window.veinAlive')
const given = [await text(p, 'added'), await text(p, 'counted')]
ok('presses made before the script are done after what it sends at once', given.join() === 'from the script,1', given)

// white space in preformatted text
{
  const still = await (await b.newContext({ javaScriptEnabled: false })).newPage()
  await still.goto(u + 'expected')
  const lines = p => p.evaluate(() => document.getElementById('pre').textContent)
  const drawn = await lines(still)
  p = await open()
  ok('a pre keeps its line breaks when the page wakes', (await lines(p)) === drawn, [drawn, await lines(p)])
  await p.click('text=Count')
  const counted = drawn.replace('three', 'threenew\nlines')
  ok('also in what is new in it', (await lines(p)) === counted, [counted, await lines(p)])
  await p.click('text=Below')
  const rows = counted + [3, 4, 5].map(i => `row ${i}\nend`).join('')
  ok('and in rows that come', (await lines(p)) === rows, [rows, await lines(p)])
  ok('a textarea keeps its white space', (await p.inputValue('#area')) === '\n  ', JSON.stringify(await p.inputValue('#area')))
}

// a call that gets no answer
{
  p = await open('me', p => p.clock.install())
  const calls = []
  // The first is never answered.
  await p.route('**/_vein/call', r => (calls.push(r.request().postDataJSON().call.op) > 1 ? r.continue() : null))
  await p.getByRole('button', { name: 'Crash' }).click()
  await p.fill('[aria-label=Note]', 'after')
  await p.getByRole('button', { name: 'Keep' }).click()
  await p.clock.fastForward(29_000)
  await p.waitForTimeout(200)
  ok('a call is waited for, and the next waits behind it', calls.join() === 'crash' && (await text(p, 'broke')) === '', calls)
  await p.clock.fastForward(2000)
  await p.waitForTimeout(1000)
  ok('after 30 seconds it ends as one that failed', (await text(p, 'broke')) === 'Something went wrong', await text(p, 'broke'))
  ok('the next goes, and the first is not sent again', calls.join() === 'crash,keep' && (await text(p, 'notes')).includes('after'), [
    calls,
    await text(p, 'notes'),
  ])
}

// a save that gets no answer
{
  p = await open('me', p => p.clock.install())
  const saves = [],
    calls = []
  await p.route('**/_vein/act', r => saves.push(r))
  await p.route('**/_vein/call', r => (calls.push(1), r.continue()))
  await p.fill('[aria-label=Note]', 'typed')
  await p.getByRole('button', { name: 'Store' }).click()
  await p.getByRole('button', { name: 'Keep' }).click()
  await p.clock.fastForward(29_000)
  await p.waitForTimeout(200)
  ok('a save is waited for, and what is behind it waits', saves.length === 1 && !calls.length && (await text(p, 'broke')) === '', calls)
  await p.clock.fastForward(2000)
  await p.waitForTimeout(1000)
  ok('after 30 seconds it ends as one that failed', (await text(p, 'broke')) === 'Not saved', await text(p, 'broke'))
  ok('what was typed is kept', (await p.inputValue('[aria-label=Note]')) === 'typed')
  ok('what waited goes, and the save is not sent again', calls.length === 1 && saves.length === 1, [calls.length, saves.length])
}

// white space between elements: the server's page has what the page draws from the same template
{
  const still = await (await b.newContext({ javaScriptEnabled: false })).newPage()
  await still.goto(u + 'expected')
  // Times are left out: the script writes them anew, in the visitor's own zone.
  const words = p =>
    p.evaluate(() => {
      const app = document.getElementById('app').cloneNode(true)
      for (const t of app.querySelectorAll('time')) t.remove()
      return app.textContent
    })
  const seen = p => p.evaluate(() => document.getElementById('spaces').innerText)
  const drawn = [await words(still), await seen(still)]
  p = await open()
  const woken = [await words(p), await seen(p)]
  ok('the page wakes with the text the server drew', woken[0] === drawn[0], [drawn[0], woken[0]])
  ok('and the reader sees the same spaces', woken[1] === drawn[1], [drawn[1], woken[1]])
}

// white space with a line break that comes from a hole
{
  const still = await (await b.newContext({ javaScriptEnabled: false })).newPage()
  await still.goto(u + 'lines')
  const read = p =>
    p.evaluate(() =>
      Object.fromEntries(
        ['alone', 'own', 'rows', 'part', 'space', 'layout', 'came'].map(id => [id, document.getElementById(id)?.textContent]),
      ),
    )
  // Around a hole on a line of its own, the template's white space stays with what the hole holds, but not alone.
  const spread = gap => `one${gap}two${gap}${gap}longer words${gap}`
  const want = (gap, more) => ({
    alone: `\n  ${gap}\n`,
    own: spread(gap),
    rows: spread(gap) + (more ? spread('\n') : ''),
    part: spread(gap),
    space: '\n   \n',
    layout: '',
    came: more ? '\n' : undefined,
  })
  const holds = async (name, p, gap, more = false) => {
    const got = await read(p),
      wanted = want(gap, more)
    const off = Object.keys(wanted).filter(k => got[k] !== wanted[k])
    ok(name, !off.length, off.map(k => [k, got[k], wanted[k]]))
  }
  await holds('a line break from a hole is in the server’s page', still, '\n')
  p = await open('lines')
  await holds('and stays as the page wakes', p, '\n')
  const count = () => p.getByRole('button', { name: 'Count' }).click()
  await count()
  await holds('a word takes its place', p, 'x')
  await count()
  await holds('and white space with line breaks comes after a change, as it is', p, ' \n\t\n ', true)
  p = await open('')
  await p.evaluate(() => {
    const a = Object.assign(document.createElement('a'), { href: '/lines', textContent: 'there' })
    document.getElementById('app').append(a)
    a.click()
  })
  await p.locator('h1', { hasText: 'Lines' }).waitFor()
  await holds('also on a page come to by a link', p, '\n')
}

// "Older" above the rows of a list: the row in sight stays
// Presses `button` with the list scrolled to `at`, and says how far the row that ends with `row` was from the top of
// what scrolls, before and after `came` is there.
async function pressed(path, { button = 'Older', row = 'a 100', came = 'a 97', at }) {
  p = await open(path)
  const boxed = path.endsWith('/box')
  const top = () =>
    p.evaluate(
      ([row, boxed]) => {
        const list = document.getElementById('list'),
          el = [...list.children].find(r => r.textContent.trim().endsWith(row))
        return el.getBoundingClientRect().top - (boxed ? list.getBoundingClientRect().top : 0)
      },
      [row, boxed],
    )
  await p.evaluate(
    ([at, boxed]) => ((boxed ? document.getElementById('list') : document.scrollingElement).scrollTop = at),
    [at, boxed],
  )
  const was = await top()
  // Pressed where it is: Playwright's own click would first scroll the button into sight.
  await p.getByRole('button', { name: button }).dispatchEvent('click')
  await p.locator('#list li', { hasText: came }).waitFor({ state: 'attached' })
  const moved = [was, await top()]
  await p.context().close()
  return moved
}
const stays = (what, [was, is]) => ok(what, Math.abs(is - was) < 2, [was, is])
const height = at => (at ? 'a little below the top' : 'at the top')
for (const scrolls of ['box', 'wall'])
  // The tall one fills the list, so that only the button is in sight.
  for (const where of ['keyed', 'plain', 'first', 'tall'])
    for (const at of [0, 30])
      stays(
        `older rows from a button (${where}, ${scrolls}, ${height(at)}) leave the row where it was`,
        await pressed(`older/${where}/${scrolls}`, { at }),
      )
// With more than the button around the rows, in both kinds of list.
for (const line of ['hidden', 'shown', 'two'])
  for (const keys of ['keys', 'bare'])
    for (const side of ['between', 'below'])
      for (const kind of ['top', 'bottom'])
        for (const [where, scrolls, at] of [
          ['keyed', 'box', 0],
          ['keyed', 'wall', 30],
          ['tall', 'box', 0],
        ])
          stays(
            `older rows leave the row where it was with ${line} ${side}, ${keys} (${where}, ${kind}, ${scrolls}, ${height(at)})`,
            await pressed(`older/${where}/${line}/${keys}/${side}/${kind}/${scrolls}`, { at }),
          )
// Rows that come under the ones there are take a line below them along, which does not hold the place.
for (const scrolls of ['box', 'wall'])
  for (const keys of ['keys', 'bare'])
    stays(
      `newer rows leave the row where it was with two lines below, ${keys} (${scrolls})`,
      await pressed(`older/keyed/two/${keys}/below/newer/${scrolls}`, { button: 'Newer', row: 'a 128', came: 'a 132', at: 1e6 }),
    )

// while the next page loads
p = await open('')
release = await hold(p, '**/_vein/data')
await p.locator('nav a', { hasText: 'Plain' }).click()
await p.waitForTimeout(100)
await p.locator('[aria-label=Own]').click()
await p.keyboard.type('lost?')
await p.locator('[aria-label=Box]').press('Enter')
ok(
  'the app of the page that is being left hears no typing and no keys: what is typed waits for the next one',
  (await p.inputValue('[aria-label=Own]')) === 'lost?' && (await text(p, 'entered')) === '0',
  [await p.inputValue('[aria-label=Own]'), await text(p, 'entered')],
)
await p.locator('nav a', { hasText: 'Write' }).click()
release()
await p.locator('h1', { hasText: 'Write' }).waitFor()
ok('but a link still works, and the page that arrives takes typing', p.url() === u + 'write', p.url())
await p.keyboard.type('!')
ok('as ever', (await p.inputValue('textarea')) === 'Some words!')

// a server that is away
p = await open('')
await p.fill('[aria-label=Own]', 'still here')
srv.kill()
await srv.exited
await p.locator('nav a', { hasText: 'Plain' }).click()
await p.waitForTimeout(1500)
ok(
  'a link followed while the server is away leaves the page as it is',
  p.url() === u && (await p.inputValue('[aria-label=Own]')) === 'still here',
  p.url(),
)
await up()
await p.locator('h1', { hasText: 'Plain' }).waitFor({ timeout: 10_000 })
ok('and goes there once it is back', p.url() === u + 'plain', p.url())

// the app sends the visitor elsewhere
for (const [button, to, how] of [
  ['Go', 'plain', 'after a message'],
  ['Leave', 'x', 'after a save'],
  ['Part', 'write', 'from a component'],
]) {
  p = await open()
  await p.getByRole('button', { name: button, exact: true }).click()
  await p.waitForURL(u + to)
  ok(`one line sends the visitor to another page ${how}`, true)
}
p = await open()
await p.route('**/_vein/act', r => r.abort())
await p.getByRole('button', { name: 'Leave' }).click()
await p.waitForTimeout(500)
ok('and not after a save that failed', p.url() === u + 'expected', p.url())

// places in lists
p = await open()
const place = () =>
  p.evaluate(() => {
    const list = document.getElementById('kept'),
      row = [...list.children].find(r => r.textContent === 'Line 110')
    return Math.round(row.getBoundingClientRect().top - list.getBoundingClientRect().top)
  })
const left = id => p.evaluate(id => ((e = document.getElementById(id)) => Math.round(e.scrollHeight - e.scrollTop - e.clientHeight))(), id)
ok('a list kept at its bottom starts there', (await left('ends')) <= 1, await left('ends'))
await p.evaluate(() => (document.getElementById('kept').scrollTop = 200))
const was = await place()
await p.click('text=Above')
ok('rows that come above leave the list where it was', (await place()) === was, [was, await place()])
await p.click('text=Below')
ok('one at its bottom stays there as rows come', (await left('ends')) <= 1, await left('ends'))
await p.evaluate(() => (document.getElementById('ends').scrollTop = 50))
await p.click('text=Below')
ok('one that was scrolled up is left alone', (await p.evaluate(() => document.getElementById('ends').scrollTop)) === 50)

await p.evaluate(() => (document.getElementById('kept').scrollTop = 0))
const first = () =>
  p.evaluate(() => {
    const list = document.getElementById('kept'),
      row = [...list.children].find(r => r.textContent === 'Line 97')
    return Math.round(row.getBoundingClientRect().top - list.getBoundingClientRect().top)
  })
const atFirst = await first()
await p.click('text=Above')
ok('also when the list is scrolled to its very top', (await first()) === atFirst, [atFirst, await first()])

const expected = p

// A chat kept at its bottom: in a box of its own, then scrolled by the window.
for (const path of ['chat', 'wall']) {
  const boxed = path === 'chat'
  p = await open(path)
  // How far a row is from the top of what scrolls, and how far that is from its bottom.
  const where = row =>
    p.evaluate(
      ([row, boxed]) => {
        const list = document.getElementById('chat'),
          el = [...list.children].find(r => r.textContent === row)
        return Math.round(el.getBoundingClientRect().top - (boxed ? list.getBoundingClientRect().top : 0))
      },
      [row, boxed],
    )
  const scrolled = to =>
    p.evaluate(
      ([to, boxed]) => {
        const s = boxed ? document.getElementById('chat') : document.scrollingElement
        if (to !== null) s.scrollTop = to
        return { at: Math.round(s.scrollTop), left: Math.round(s.scrollHeight - s.scrollTop - s.clientHeight) }
      },
      [to, boxed],
    )
  const follow = async (link, title, open) => {
    await p.locator('a', { hasText: link }).click()
    await p.locator('h1', { hasText: title }).waitFor()
    await p.locator('aside').waitFor({ state: open ? 'attached' : 'detached' })
  }
  const how = boxed ? 'in a box' : 'the window scrolls'
  ok(`a chat ${how} starts at its bottom`, (await scrolled(null)).left <= 1, await scrolled(null))
  const own = await p.evaluate(() => getComputedStyle(document.getElementById('chat')).overflowY)
  ok(`and it is ${boxed ? 'the box' : 'the window'} that scrolls`, own === (boxed ? 'auto' : 'visible'), own)

  await scrolled(400)
  let was = await where('a 112')
  await follow('Open', 'Chat a', true)
  ok(`${how}: something opened beside it leaves the reader in the middle`, (await where('a 112')) === was, [was, await where('a 112')])
  await scrolled(1e6)
  await follow('Close', 'Chat a', false)
  ok(`${how}: and at the end`, (await scrolled(null)).left <= 1, await scrolled(null))

  await scrolled(400)
  await follow('Other', 'Chat b', false)
  ok(`${how}: another chat starts at its bottom`, (await scrolled(null)).left <= 1, await scrolled(null))

  await follow('Close', 'Chat a', false)
  await scrolled(0)
  was = await where('a 100')
  await p.getByRole('button', { name: 'Older' }).click()
  await p.locator('#chat li', { hasText: 'a 97' }).waitFor()
  ok(`${how}: older rows come above the one at the very top, which stays`, (await where('a 100')) === was, [was, await where('a 100')])
}

p = expected

// focus after a field goes
await p.getByRole('button', { name: 'Edit' }).click()
await p.locator('[aria-label=Edit]').press('Enter')
const focused = () => p.evaluate(() => document.activeElement.getAttribute('aria-label') ?? document.activeElement.textContent)
ok('the focus goes where the app said when a field goes', (await focused()) === 'Next', await focused())

// a button that goes
await p.getByRole('button', { name: 'Start' }).click()
await p.waitForTimeout(100)
ok('a button that goes does not become its neighbour', (await text(p, 'sent')) === '0', await text(p, 'sent'))
await p.getByRole('button', { name: 'Send' }).click()
ok('which works when it is clicked itself', (await text(p, 'sent')) === '1')

// times
const when = () => p.locator('#when, #times li').allInnerTexts()
let said = await when()
// 1790000000 is 21 September 2026, 14:13 UTC, and 23:13 in Tokyo.
ok(
  'a time shows in the visitor’s own zone and language',
  said.join('; ') === '21 Sept 2026, 23:13; 21 Sept 2026, 23:13; 27 Sept 2026, 23:13',
  said,
)
await p.click('text=Below')
said = await when()
ok('also one in a row that changes', said[0] === said[1] && said[2] === '30 Sept 2026, 23:13', said)
await p.screenshot({ path: out + '/expected.png' })

// a tab out of sight
p = await (await b.newContext()).newPage()
p.on('pageerror', e => errs.push(e.message))
await p.clock.install()
await p.goto(u + 'x')
await p.waitForFunction('window.ready')
const sight = state =>
  p.evaluate(s => {
    Object.defineProperty(document, 'visibilityState', { value: s, configurable: true })
    document.dispatchEvent(new Event('visibilitychange'))
  }, state)
const answered = []
p.on('response', r => r.url().endsWith('/_vein/data') && answered.push(r))
await sight('hidden')
await fetch(u + 'say', { method: 'POST', body: 'while away' })
await p.clock.runFor(30_000)
ok('a tab out of sight asks nothing for a while', answered.length === 0, answered.length)
await p.clock.runFor(31_000)
await p.waitForFunction(() => document.title === 'Probe (1)')
const body = await answered[0].text()
ok('then its title shows that something is new', (await p.locator('#said').innerText()) === '')
ok('for a small answer', answered.length === 1 && body.length < 150, [answered.length, body])
console.log(`one look from a tab out of sight: ${body.length} bytes back: ${body}`)
await sight('visible')
await p.locator('#said', { hasText: 'while away' }).waitFor()
ok('back in sight it catches up', (await p.title()) === 'Probe (1)', await p.title())

ok('no page errors', !errs.length, errs)
await b.close()
srv.kill()
console.log(bad ? `${bad} failed` : 'all passed')
process.exit(bad ? 1 : 0)

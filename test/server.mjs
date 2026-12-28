// The todo example with its server and database, in real browsers. Without live updates, which would bring in another
// device's changes before a save does; those are in live.mjs.
import { chromium } from 'playwright'
import { command } from '../tools/blood.mjs'
import { as, out } from './lib.mjs'
import { rmSync } from 'fs'
const L = out + '/server',
  PORT = 47811,
  u = `http://127.0.0.1:${PORT}/`
Bun.spawnSync(['pkill', '-f', 'todoserver ' + PORT])
await Bun.sleep(300) // one left by a run that crashed
for (const x of ['', '-wal', '-shm']) rmSync(L + '/test.db' + x, { force: true })
let srv
const up = async () => {
  srv = Bun.spawn([...command('./todoserver'), String(PORT), 'test.db', 'still'], { cwd: L, stderr: 'ignore' })
  for (let i = 0; i < 100; i++) {
    try {
      await fetch(u)
      return
    } catch {
      await Bun.sleep(50)
    }
  }
  throw Error('server never came up')
}
const down = async () => {
  Bun.spawnSync(['pkill', '-f', 'todoserver ' + PORT])
  await srv.exited
}
let bad = 0
const ok = (n, c, x = '') => {
  if (!c) bad++
  console.log(c ? 'ok  ' : 'FAIL', n, c ? '' : x)
}
await up()
const raw = await (await fetch(u)).text()
ok('first page arrives already drawn', raw.includes('<span>Drag me by the dots</span>'))
const b = await chromium.launch(),
  p = await b.newPage({ viewport: { width: 560, height: 760 } }),
  errs = []
p.setDefaultTimeout(6000)
p.on('pageerror', e => errs.push(e.message))
const nojs = await (await b.newContext({ javaScriptEnabled: false })).newPage()
await nojs.goto(u)
ok('list shows with JavaScript off', (await nojs.locator('li').count()) === 4)
// hydration: count every change made to the page while the app takes over
await p.addInitScript(() => {
  document.addEventListener('DOMContentLoaded', () => {
    window.first = document.querySelector('li')
    window.touched = []
    const app = document.getElementById('app')
    if (app)
      new MutationObserver(m => {
        for (const r of m) {
          if (r.type !== 'childList') touched.push(r.type + ' ' + r.attributeName)
          for (const n of [...r.addedNodes, ...r.removedNodes]) if (n.nodeType !== 3 || n.data.trim()) touched.push(n.nodeName)
        }
      }).observe(app, { subtree: true, childList: true, attributes: true, characterData: true })
  })
})
await p.goto(u)
await p.waitForFunction('window.ready')
await p.waitForTimeout(50)
ok(
  'browser takes over without changing any element, attribute or word',
  await p.evaluate(() => touched.length === 0 && first === document.querySelector('li')),
  await p.evaluate(() => touched),
)
{
  const s = await b.newPage()
  let go
  await s.route('**/_vein/files/todo.wasm', async r => {
    await new Promise(f => (go = f))
    await r.continue()
  })
  await s.goto(u, { waitUntil: 'commit' })
  const f = s.locator('form.add input')
  await f.click()
  await s.keyboard.type('Typed rly')
  for (let i = 0; i < 3; i++) await s.keyboard.press('ArrowLeft')
  while (!go) await s.waitForTimeout(10)
  go()
  await s.waitForFunction('window.ready')
  await s.keyboard.type('ea')
  ok(
    'typing before the app has loaded is kept, caret too',
    (await f.inputValue()) === 'Typed early' && (await f.evaluate(e => document.activeElement === e)),
    await f.inputValue(),
  )
  await s.close()
}
const names = q => q.locator('.name span').allTextContents(),
  saved = () => p.waitForTimeout(250),
  add = async (q, t) => {
    await q.locator('form.add input').fill(t)
    await q.keyboard.press('Enter')
  }
await add(p, 'From <b>one</b>')
await p.locator('.check').nth(0).click()
await p.locator('.name').nth(1).click()
await p.keyboard.type('Edited')
await p.keyboard.press('Enter')
await p.locator('.grip').nth(4).focus()
await p.keyboard.press('ArrowUp')
await saved()
const want = await names(p)
await p.screenshot({ path: out + '/server.png' })
await p.reload()
await p.waitForFunction('window.ready')
ok(
  'add, tick, edit and move survive a reload',
  JSON.stringify(await names(p)) === JSON.stringify(want) &&
    want[3] === 'From <b>one</b>' &&
    want[1] === 'Edited' &&
    (await p.locator('li').first().getAttribute('class')) === 'done',
  await names(p),
)
const q = await (await b.newContext()).newPage()
await q.goto(u)
await q.waitForFunction('window.ready')
await add(q, 'From two')
await q.waitForTimeout(200)
await add(p, 'From one again')
await saved()
ok(
  'second browser: both additions kept, this one catches up',
  (await names(p)).slice(-2).join() === 'From two,From one again',
  await names(p),
)
// saving: what the server sends back
{
  const net = [],
    watch = r => {
      const path = new URL(r.url()).pathname
      if (path.startsWith('/_vein/')) net.push(path.slice(7))
    }
  p.on('request', watch)
  const same = async () => JSON.stringify(await names(p)) === JSON.stringify(await names(await fresh()))
  // The list as a browser sees it that has just opened the page.
  const fresh = async () => {
    await q.goto(u)
    await q.waitForFunction('window.ready')
    return q
  }
  const start = await names(p)
  const reply = p.waitForResponse('**/_vein/act')
  await p.locator('.check').nth(2).click()
  const body = await (await reply).text()
  await p.locator('.check').nth(2).click()
  await p.locator('.grip').nth(1).focus()
  for (const k of ['ArrowDown', 'ArrowDown', 'ArrowUp', 'ArrowUp']) await p.keyboard.press(k)
  await p.getByText('Reverse').click()
  await add(p, 'Quick')
  await p.locator('.x').last().click()
  await p.getByText('Reverse').click()
  await saved()
  ok(
    'saves the server agrees with: only a mark comes back, never the list',
    net.length === 10 && net.every(n => n === 'act') && body.length < 200 && !body.includes(start[0]) && (await same()),
    [net, body],
  )
  // Another device changes the list; the next save here brings it in, with one more request.
  await add(q, 'From the other')
  await q.waitForTimeout(200)
  net.length = 0
  await p.locator('.check').nth(2).click()
  await saved()
  ok(
    'the list changed elsewhere: fetched once, and shown',
    net.join() === 'act,data' && (await names(p)).includes('From the other') && (await same()),
    [net, await names(p)],
  )
  net.length = 0
  await p.locator('.check').nth(2).click()
  await saved()
  ok('and agreed again after that', net.join() === 'act', net)
  // Typing goes on while that fetch is under way.
  await p.route('**/_vein/data', async r => {
    await Bun.sleep(300)
    await r.continue()
  })
  await q.locator('.x').last().click()
  await q.waitForTimeout(200)
  await p.locator('.check').nth(2).click()
  await p.waitForRequest('**/_vein/data')
  await p.locator('.check').nth(2).click()
  await p.locator('form.add input').pressSequentially('half')
  await p.waitForTimeout(1000)
  await saved()
  ok(
    'a change made during the fetch is kept, and so is what was being typed',
    (await same()) && (await p.locator('form.add input').inputValue()) === 'half' && !(await names(p)).includes('From the other'),
    await names(p),
  )
  await p.locator('form.add input').fill('')
  await p.unroute('**/_vein/data')
  // A rename and two saves on a slow connection, which drops before the last: they are all under way at once.
  let acts = 0
  const slow = async r => {
    await Bun.sleep(400)
    if (r.request().url().endsWith('/act') && ++acts > 2) await r.abort()
    else await r.continue()
  }
  await p.route('**/_vein/act', slow)
  await p.route('**/_vein/call', slow)
  await p.route('**/_vein/data', r => r.abort())
  const last = (await names(p)).length - 1
  await p.locator('.name').nth(last).click()
  await p.keyboard.type('Renamed before the drop')
  await p.keyboard.press('Enter')
  await add(p, 'Saved in time')
  await p.locator('.check').nth(last).click()
  await p.locator('.x').first().click()
  await p.locator('form.add input').pressSequentially('kept')
  await p.locator('.notice:not(:empty)').waitFor()
  const now = await names(p)
  ok(
    'connection lost midway: what was saved stays, only the rest is undone',
    now[0] === start[0] &&
      now[last] === 'Renamed before the drop' &&
      now[last + 1] === 'Saved in time' &&
      (await p.locator('li').nth(last).getAttribute('class')) === 'done' &&
      (await p.locator('form.add input').inputValue()) === 'kept' &&
      (await same()),
    [now, await names(q), await p.locator('form.add input').inputValue()],
  )
  await p.unroute('**/_vein/act')
  await p.unroute('**/_vein/data')
  await p.unroute('**/_vein/call')
  await p.locator('form.add input').fill('')
  await p
    .locator('.x')
    .nth(last + 1)
    .click()
  await p.locator('.check').nth(last).click()
  await p.locator('.name').nth(last).click()
  await p.keyboard.type(start[last])
  await p.keyboard.press('Enter')
  await saved()
  ok('and saving works again', JSON.stringify(await names(p)) === JSON.stringify(start) && (await same()), [await names(p), start])
  p.off('request', watch)
}
// failing: tried once, page back to what is saved, the typed text returned
{
  const acts = []
  p.on('request', r => {
    if (r.url().endsWith('/_vein/act')) acts.push(1)
  })
  const before = await names(p),
    notice = p.locator('.notice:not(:empty)'),
    field = p.locator('form.add input')
  await down()
  await add(p, 'While offline')
  await notice.waitFor()
  ok(
    'server gone: page returns to what is saved, says so, gives the text back',
    JSON.stringify(await names(p)) === JSON.stringify(before) && (await field.inputValue()) === 'While offline' && acts.length === 1,
    [await names(p), await field.inputValue(), acts.length],
  )
  await p.screenshot({ path: out + '/offline.png' })
  await up()
  await p.waitForTimeout(1500)
  ok(
    'server back: nothing is resent by itself',
    acts.length === 1 && !(await (await fetch(u)).text()).includes('While offline'),
    acts.length,
  )
  await field.press('Enter')
  await p.waitForFunction(() => ![...document.querySelectorAll('.notice')].some(n => n.textContent))
  await saved()
  ok('Enter sends it again, once', (await names(p)).filter(n => n === 'While offline').length === 1 && acts.length === 2, acts.length)
  await p.route('**/_vein/act', async r => {
    await r.fetch()
    await r.abort()
  })
  await add(p, 'Reply lost')
  await notice.waitFor()
  await p.unroute('**/_vein/act')
  await p.waitForTimeout(700)
  await p.reload()
  await p.waitForFunction('window.ready')
  ok('answer lost after it ran: added once, not twice', (await names(p)).filter(n => n === 'Reply lost').length === 1, await names(p))
  await p.locator('.x').last().click()
  await saved()
}
const code = async (body, type = 'application/json') =>
  (await fetch(u + '_vein/act', { method: 'POST', headers: { 'content-type': type }, body })).status
ok(
  'refuses bad requests',
  (await code('{')) === 422 &&
    (await code('{"path":"/","msg":"\\"Bump\\"","value":""}')) === 422 &&
    (await code('{"path":"/","msg":"\\"Add\\"","value":"x"}', 'text/plain')) === 415 &&
    (await fetch(u + '_vein/files/..%2ftest.db')).status >= 400 &&
    (await fetch(u + 'test.db')).status === 404,
)
{
  const add = { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"path":"/","msg":"\\"Add\\"","value":"Foreign"}' }
  const refused = [
    await as('evil.example', u),
    await as('evil.example', u + '_vein/data'),
    await as('localhost.evil.example', u),
    await as('evil.example', u + '_vein/act', add),
  ]
  const served = [await as('localhost', u), await as('localhost:' + PORT, u), await as('127.0.0.1:' + PORT, u)]
  ok('answers only to its own name', refused.every(c => c === 421) && served.every(c => c === 200), [refused, served])
}
// server functions
{
  const field = p.locator('.title input'),
    why = p.locator('.problem:not(:empty)'),
    open = i => p.locator('.name').nth(i).click(),
    kept = async () => {
      const r = await b.newPage()
      await r.goto(u)
      const n = await names(r)
      await r.close()
      return n
    }
  const n0 = await names(p)
  await open(0)
  await p.keyboard.type('  Fresh title ')
  await p.keyboard.press('Enter')
  await field.waitFor({ state: 'detached' })
  ok(
    'rename: server trims it, both sides show it',
    (await names(p))[0] === 'Fresh title' && (await kept())[0] === 'Fresh title',
    await names(p),
  )
  await open(0)
  await p.keyboard.type(n0[1].toUpperCase())
  await p.keyboard.press('Enter')
  await why.waitFor()
  ok(
    'rename: a taken title says so, keeps the text and the focus',
    /already/.test(await why.textContent()) &&
      (await field.inputValue()) === n0[1].toUpperCase() &&
      (await field.evaluate(e => document.activeElement === e)) &&
      (await kept())[0] === 'Fresh title',
    await why.textContent(),
  )
  await p.screenshot({ path: out + '/refused.png' })
  await p.locator('h1').click()
  await field.waitFor({ state: 'detached' })
  ok('rename: leaving a refused title gives it up', (await names(p))[0] === 'Fresh title')
  await p.route('**/_vein/call', async r => {
    await p.waitForTimeout(250)
    await r.continue()
  })
  await open(0)
  await p.keyboard.type(n0[1])
  await p.locator('li').nth(2).locator('.name').click()
  await why.waitFor()
  ok(
    'rename: refused after moving on, says so by its own row',
    (await p.locator('li').first().locator('.problem').textContent()).includes(n0[1]) &&
      (await p.locator('li').nth(2).locator('input').count()) === 1,
    await why.allTextContents(),
  )
  await p.screenshot({ path: out + '/moved-on.png' })
  await p.keyboard.press('Escape')
  await p.unroute('**/_vein/call')
  let sent = 0
  await p.route('**/_vein/call', async r => {
    sent++
    await r.fetch()
    await r.abort()
  })
  await open(0)
  await p.keyboard.type('Lost answer')
  await p.keyboard.press('Enter')
  await why.waitFor()
  await p.waitForTimeout(700)
  ok('rename: no answer is reported, never sent twice', /reach/.test(await why.textContent()) && sent === 1, [
    sent,
    await why.textContent(),
  ])
  await p.unroute('**/_vein/call')
  await p.keyboard.press('Enter')
  await field.waitFor({ state: 'detached' })
  ok('rename: Enter tries again', (await names(p))[0] === 'Lost answer')
  await q.goto(u)
  await q.waitForFunction('window.ready')
  const last = n0.length - 1
  await q.locator('.x').nth(last).click()
  await q.waitForTimeout(200)
  await open(last)
  await p.keyboard.type('Ghost')
  await p.keyboard.press('Enter')
  await p.waitForFunction(n => document.querySelectorAll('li').length === n, last)
  ok('rename: a todo removed elsewhere says so', /removed/.test(await why.textContent()))
  await p.keyboard.press('Escape')
  const c = async (body, type = 'application/json') => {
    const r = await fetch(u + '_vein/call', {
      method: 'POST',
      headers: { 'content-type': type },
      body: body[0] === '{' && body.length > 1 ? `{"path":"/","call":${body}}` : body,
    })
    return r.status
  }
  ok(
    'server functions refuse what does not fit their types',
    (await c('{')) === 422 &&
      (await c('{"op":"nope","args":[]}')) === 422 &&
      (await c('{"op":"rename","args":["1"]}')) === 422 &&
      (await c('{"op":"rename","args":["\\"1\\"","\\"x\\""]}')) === 422 &&
      (await c('{"op":"rename","args":["1","\\"x\\""]}', 'text/plain')) === 415,
  )
  await p.reload()
  await p.waitForFunction('window.ready')
}
// cookies and redirects
{
  const hide = q => q.locator('footer button').first(),
    ctx = p.context()
  await p.locator('li:not(.done) .check').first().click()
  await saved()
  const all = (await names(p)).length,
    left = await p.locator('li:not(.done)').count()
  await hide(p).click()
  await saved()
  const jar = (await ctx.cookies()).filter(c => c.name === 'hide_done')[0]
  ok(
    'hide done: at once, and in a cookie scripts cannot read',
    (await p.locator('li').count()) === left &&
      left < all &&
      jar?.value === '1' &&
      jar.httpOnly &&
      jar.sameSite === 'Lax' &&
      (await p.evaluate(() => document.cookie)) === '',
    jar,
  )
  await p.screenshot({ path: out + '/hidden.png' })
  const drawn = await (await ctx.request.get(u)).text()
  ok('server draws the list from the cookie', (drawn.match(/<li /g) || []).length === left)
  await p.reload()
  await p.waitForFunction('window.ready')
  ok(
    'still hidden after a reload, nothing redrawn',
    (await p.locator('li').count()) === left && (await p.evaluate(() => touched.length)) === 0,
    await p.evaluate(() => touched),
  )
  await q.reload()
  await q.waitForFunction('window.ready')
  ok('the other browser keeps its own setting', (await q.locator('li').count()) === all)
  await hide(p).click()
  await saved()
  ok(
    'show done: cookie removed, all back',
    (await p.locator('li').count()) === all && !(await ctx.cookies()).some(c => c.name === 'hide_done'),
  )
  for (let n; (n = await p.locator('li.done .check').count());)
    (await p.locator('li.done .check').first().click(), await p.waitForFunction(n => document.querySelectorAll('li.done').length < n, n))
  await saved()
  const r = await fetch(u + 'todo/1/', { redirect: 'manual' })
  ok('a page can redirect', r.status === 302 && r.headers.get('location') === '/todo/1', [r.status, r.headers.get('location')])
  const secure = (
    await fetch(u + '_vein/call', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{"path":"/","call":{"op":"hide_done","args":["true"]}}',
    })
  ).headers.get('set-cookie')
  ok('cookie attributes', /HttpOnly/.test(secure) && /SameSite=Lax/.test(secure) && !/Secure/.test(secure), secure)
  await add(p, 'To be deleted')
  await saved()
  await p.evaluate(() => {
    window.same = 1
  })
  await p.locator('.open').last().click()
  await p.waitForSelector('textarea')
  await p.screenshot({ path: out + '/discard.png' })
  await p.locator('.discard').click()
  await p.waitForSelector('ul')
  ok(
    'a server function can redirect: deleting a todo leads to the list, no reload',
    (await p.evaluate(() => location.pathname === '/' && window.same === 1)) && !(await names(p)).includes('To be deleted'),
    await names(p),
  )
}
// a page older than the server; leaving with an unsaved change
{
  await p.evaluate(() => {
    window.same = 1
  })
  await p.route(
    '**/_vein/data',
    async r => {
      const a = await r.fetch(),
        d = await a.json()
      d.kept[0] = 'page items'
      await r.fulfill({ json: d })
    },
    { times: 1 },
  )
  await p.locator('.open').first().click()
  await p.waitForFunction(() => window.ready && !window.same)
  ok(
    'a state this page cannot read: it reloads itself, on the page asked for',
    (await p.evaluate(() => location.pathname.startsWith('/todo/'))) && (await p.locator('textarea').count()) === 1,
  )
  await p.evaluate(() => {
    window.same = 1
  })
  await p.route('**/_vein/act', async r => {
    await new Promise(go => setTimeout(go, 300))
    await r.abort()
  })
  await p.locator('textarea').fill('not lost')
  await p.locator('nav a').click()
  await p.locator('.notice:not(:empty)').waitFor()
  await p.waitForTimeout(200)
  ok(
    'a link clicked while the note fails to save stays put, and keeps it',
    (await p.evaluate(() => window.same === 1 && location.pathname.startsWith('/todo/'))) &&
      (await p.locator('textarea').inputValue()) === 'not lost',
  )
  await p.unroute('**/_vein/act')
  await p.locator('textarea').fill('')
  await saved()
  await p.locator('nav a').click()
  await p.waitForSelector('ul')
}
// pages
await p.goto(u)
await p.waitForFunction('window.ready')
const heads = () => p.locator('h1').textContent(),
  loads = []
p.on('request', r => loads.push(new URL(r.url()).pathname))
const target = (await names(p))[2],
  id = await p.locator('li').nth(2).getAttribute('data-v-key')
await p.evaluate(() => {
  window.same = 1
})
loads.length = 0
await p.locator('.open').nth(2).click()
await p.waitForSelector('textarea')
ok(
  'link opens the todo without reloading, fetching only its data',
  (await p.evaluate(() => window.same === 1 && location.pathname)) === '/todo/' + id &&
    (await heads()) === target &&
    (await p.title()) === target &&
    loads.join() === '/_vein/data',
  loads,
)
const note = '\n  first line\n\n<b>second</b> & "third" 🩸'
await p.locator('textarea').click()
await p.keyboard.type(note, { delay: 2 })
await p.locator('.check').click()
const mid = await p.locator('textarea').evaluate(e => [e.value, e.selectionStart])
ok('note keeps every character while saving as typed', mid[0] === note && mid[1] === note.length, mid)
await p.locator('.name').click()
await p.keyboard.type('Renamed here')
await p.keyboard.press('Enter')
await p.waitForSelector('.title input', { state: 'detached' })
ok('renaming updates the heading', (await heads()) === 'Renamed here')
await p.locator('nav a').click()
await p.waitForSelector('ul')
ok(
  'back link: list shows the new title and tick',
  (await names(p))[2] === 'Renamed here' &&
    (await p.locator('li').nth(2).getAttribute('class')) === 'done' &&
    (await p.evaluate(() => location.pathname)) === '/',
  await names(p),
)
await p.goBack()
await p.waitForSelector('textarea')
ok('browser Back returns to the todo and its note', (await p.locator('textarea').inputValue()) === note)
await p.goForward()
await p.waitForSelector('ul')
ok('browser Forward returns to the list', (await p.evaluate(() => window.same === 1 && location.pathname)) === '/')
await nojs.goto(u)
await nojs.locator('.open').nth(2).click()
ok(
  'pages work with JavaScript off',
  (await nojs.locator('h1').textContent()) === 'Renamed here' && (await nojs.locator('textarea').inputValue()) === note,
)
await p.goto(u + 'todo/' + id)
await p.waitForFunction('window.ready')
ok(
  'opening a todo by its address',
  (await p.locator('textarea').inputValue()) === note && (await p.evaluate(() => touched.length)) === 0,
  await p.evaluate(() => touched),
)
await p.screenshot({ path: out + '/page.png' })
await p.locator('textarea').press('End')
await p.locator('textarea').fill('typed then left at once')
await p.locator('nav a').click()
await p.waitForSelector('ul')
await p.locator('.open').nth(2).click()
await p.waitForSelector('textarea')
ok(
  'leaving right after typing loses nothing',
  (await p.locator('textarea').inputValue()) === 'typed then left at once',
  await p.locator('textarea').inputValue(),
)
await p.locator('nav a').click()
await p.waitForSelector('ul')
await q.goto(u)
await q.waitForFunction('window.ready')
await q.locator('.x').nth(2).click()
await q.waitForTimeout(200)
await p.locator('.open').nth(2).click()
await p.waitForSelector('text=No such todo')
ok('todo removed elsewhere: says so', true)
const gone = await fetch(u + 'todo/99999'),
  odd = await fetch(u + 'nope')
ok('unknown addresses answer 404', gone.status === 404 && odd.status === 404)
const data = await (await fetch(u + '_vein/data', { headers: { 'x-vein-path': '/' } })).json()
ok(
  'list data leaves notes behind',
  data.kept.length === 5 && JSON.parse(data.kept[4]).length > 2 && JSON.parse(data.kept[4]).every(i => !i.note),
)
const t = []
for (let i = 0; i < 200; i++) {
  const s = performance.now()
  await (await fetch(u)).text()
  t.push(performance.now() - s)
}
t.sort((a, b) => a - b)
console.log('page drawn from database, median ms', t[100].toFixed(2))
ok('no page errors', !errs.length, errs)
await b.close()
await down()
console.log(bad ? bad + ' FAILED' : 'all passed')
process.exit(bad ? 1 : 0)

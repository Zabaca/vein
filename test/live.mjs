// Changes made elsewhere arrive by themselves, and other programs can read and add todos.
import { rmSync } from 'fs'
import { chromium } from 'playwright'
import { command } from '../tools/blood.mjs'
import { as, out } from './lib.mjs'

const cwd = out + '/server',
  PORT = 47856,
  u = `http://127.0.0.1:${PORT}/`
let bad = 0,
  srv
const ok = (n, c, x = '') => {
  if (!c) bad++
  console.log(c ? 'ok  ' : 'FAIL', n, c ? '' : x)
}
const down = async () => {
  Bun.spawnSync(['pkill', '-f', `todoserver ${PORT}`])
  await (srv?.exited ?? Bun.sleep(200))
}
const up = async () => {
  srv = Bun.spawn([...command('./todoserver'), String(PORT), 'live.db', 'files'], { cwd, stderr: 'ignore' })
  for (let i = 0; i < 100; i++) {
    try {
      return await fetch(u)
    } catch {
      await Bun.sleep(50)
    }
  }
}
await down()
for (const x of ['', '-wal', '-shm']) rmSync(`${cwd}/live.db${x}`, { force: true })
await up()
const b = await chromium.launch(),
  errs = []
const open = async path => {
  const p = await (await b.newContext({ viewport: { width: 560, height: 760 } })).newPage()
  p.setDefaultTimeout(6000)
  p.on('pageerror', e => errs.push(e.message))
  p.net = []
  p.on('request', r => {
    const path = new URL(r.url()).pathname
    if (/^\/_vein\/(act|call|data|live)$/.test(path)) p.net.push(path.slice(7))
  })
  await p.goto(u + path)
  await p.waitForFunction('window.ready')
  await p.waitForTimeout(100)
  return p
}
const names = q => q.locator('.name span').allTextContents(),
  has = (q, t) => q.waitForFunction(t => [...document.querySelectorAll('.name span')].some(e => e.textContent === t), t),
  // For a new todo, which is no page's own save: its content type is what a page can't send elsewhere.
  post = (title, type = 'application/json') =>
    fetch(u + 'api/todos', { method: 'POST', headers: { 'content-type': type }, body: JSON.stringify({ title }) }).then(r => r.status),
  add = async (q, t) => {
    await q.locator('form.add input').fill(t)
    await q.keyboard.press('Enter')
  }
const a = await open(''),
  c = await open('')
ok('a page that has just opened keeps one line and fetches nothing more', a.net.join() === 'live' && c.net.join() === 'live', [
  a.net,
  c.net,
])

// one page saves, the other shows it
await c.locator('.name').nth(1).click()
await c.keyboard.type('Being typed')
await c
  .locator('.name')
  .nth(0)
  .evaluate(e => (window.first = e))
a.net.length = c.net.length = 0
await add(a, 'From the other page')
await c.waitForSelector('text=From the other page')
ok(
  'a change shows on the other page, whose open field keeps its text and focus',
  (await c.locator('.title input').inputValue()) === 'Being typed' &&
    (await c.locator('.title input').evaluate(e => document.activeElement === e)) &&
    (await c
      .locator('.name')
      .nth(0)
      .evaluate(e => window.first === e)),
)
await a.waitForTimeout(200)
ok('one request each: the save here, one fetch there', a.net.join() === 'act' && c.net.join() === 'data', [a.net, c.net])
await c.keyboard.press('Escape')

// a save made while that fetch is under way
let go
const held = new Promise(f => (go = f))
let caught = 0
// Only that one waits: what the save fetches gets through before it.
await c.route('**/_vein/data', async r => {
  if (caught++) return r.continue()
  const answer = await r.fetch()
  await held
  await r.fulfill({ response: answer })
})
const asked = c.waitForRequest('**/_vein/data')
await a.locator('.check').nth(3).click()
await asked
await c.waitForTimeout(100)
await add(c, 'Saved during the fetch')
await c.waitForTimeout(200)
go()
await c.waitForTimeout(400)
await has(a, 'Saved during the fetch')
await c.unroute('**/_vein/data')
ok(
  'an old state that arrives after a save here is not shown',
  (await names(c)).at(-1) === 'Saved during the fetch' &&
    (await c.locator('li').nth(3).getAttribute('class')) === 'done' &&
    (await names(a)).join() === (await names(c)).join(),
  [await names(a), await names(c)],
)

// a page out of sight
const sight = (q, state) =>
  q.evaluate(s => {
    Object.defineProperty(document, 'visibilityState', { value: s, configurable: true })
    document.dispatchEvent(new Event('visibilitychange'))
  }, state)
await sight(c, 'hidden')
await c.waitForTimeout(100)
c.net.length = 0
await add(a, 'While away')
await c.waitForTimeout(300)
const away = [...c.net]
await sight(c, 'visible')
await c.waitForSelector('text=While away')
ok('a page out of sight asks nothing, and catches up when it is back', away.length === 0 && c.net.join() === 'live,data', [away, c.net])

// a todo's own page
await c.locator('.open').nth(0).click()
await c.waitForSelector('textarea')
await a.locator('.name').first().click()
await a.keyboard.type('Renamed from the list')
await a.keyboard.press('Enter')
await c.waitForSelector('h1:text("Renamed from the list")')
ok('another page of the app hears of it too', (await c.title()) === 'Renamed from the list', await c.title())
await a.locator('.x').first().click()
await c.waitForSelector('text=No such todo')
ok('a todo removed elsewhere: its open page says so', true)
await c.waitForTimeout(500)
c.net.length = 0
await add(a, 'Quiet')
await c.waitForTimeout(300)
ok('and then rests', c.net.length === 0 && (await c.locator('h1').textContent()) === 'No such todo', c.net)

// other programs
ok('a program adds a todo, and it shows', (await post('From a program')) === 201 && (await has(a, 'From a program').then(() => true)))
ok(
  'but no page of another site can',
  (await post('x', 'text/plain')) === 415 && (await as('evil.example', u + 'api/todos', { method: 'POST' })) === 421,
)
ok(
  'what makes no sense is refused',
  (await post(undefined)) === 422 &&
    (await fetch(u + 'api/todos')).status === 404 &&
    (await fetch(u + 'todo/2', { method: 'POST' })).status === 404,
)
await post('Say "hi", twice')
const csv = await fetch(u + 'todos.csv'),
  text = await csv.text()
ok(
  'the list downloads as a file',
  csv.headers.get('content-type') === 'text/csv; charset=utf-8' &&
    /attachment/.test(csv.headers.get('content-disposition')) &&
    text.startsWith('title,done,note\r\n') &&
    text.includes('"Say ""hi"", twice",false,""\r\n'),
  text,
)

// a lost line
await a.route('**/_vein/live*', r => r.fulfill({ status: 502, body: '' }), { times: 1 })
await down()
await up()
await post('While the server was away')
await a.waitForFunction(() => document.body.textContent.includes('While the server was away'), null, { timeout: 12000 })
ok('server restarted, with a 502 on the way: the page finds its way back', true)

// the server restarts, and a change there undoes what this page has before it is back
const third = () => a.locator('li').nth(2).getAttribute('class'),
  toggle = async () => {
    const id = Number(await a.locator('li').nth(2).getAttribute('data-v-key'))
    const body = JSON.stringify({ path: '/', msg: JSON.stringify({ Toggle: { id } }), value: '' })
    return (await fetch(u + '_vein/act', { method: 'POST', headers: { 'content-type': 'application/json' }, body })).status
  }
// A new line, so that what the page had when it opened is what it has now.
await sight(a, 'hidden')
await sight(a, 'visible')
await a.waitForTimeout(300)
const first = await third()
await toggle()
await a.waitForFunction(was => document.querySelectorAll('li')[2].className !== was, first)
await a.waitForTimeout(100)
await down()
await up()
await toggle()
await a.waitForFunction(was => document.querySelectorAll('li')[2].className === was, first)
ok('a change undone while the line was down is seen as undone', (await third()) === first)

// what gets lost on the way
await a.route('**/_vein/data', r => r.abort(), { times: 1 })
await post('After a lost fetch')
await has(a, 'After a lost fetch')
ok('a fetch that fails is made again', true)
let failing = true
await a.route('**/_vein/data', r => (failing ? r.abort() : r.continue()))
await post('While fetches fail')
await a.waitForTimeout(2500) // now it waits for 4 s
failing = false
const before = Date.now()
await post('News')
await has(a, 'News')
ok('news ends the wait for the next try', Date.now() - before < 1000, Date.now() - before)
await a.unroute('**/_vein/data')
await a.evaluate(() => {
  const real = AbortSignal.timeout.bind(AbortSignal)
  AbortSignal.timeout = ms => real(ms / 100)
})
let unanswered = 0
await a.route('**/_vein/data', r => unanswered++ && r.continue())
await post('After a fetch without an answer')
await has(a, 'After a fetch without an answer')
await a.unroute('**/_vein/data')
ok('and so is one that never gets an answer', unanswered > 1)
await a.route(
  '**/_vein/act',
  async r => {
    await r.fetch()
    await r.fulfill({ status: 502, body: '' })
  },
  { times: 1 },
)
await add(a, 'Ran, but nobody said so')
await a.locator('.notice:not(:empty)').waitFor()
await has(a, 'Ran, but nobody said so')
ok('a save whose answer is lost shows in the end, once', (await names(a)).filter(n => n === 'Ran, but nobody said so').length === 1)

// a note that can't be saved, and then a change from elsewhere
await a.locator('.open').first().click()
await a.waitForSelector('textarea')
await a.route('**/_vein/act', r => r.abort())
await a.locator('textarea').fill('Typed without a connection')
await a.locator('.notice:not(:empty)').waitFor()
await a.waitForTimeout(300)
const still = await a.locator('textarea').inputValue()
await post('Meanwhile')
await a.waitForTimeout(300)
ok(
  'what was typed stays when it could not be saved',
  still === 'Typed without a connection' && (await a.locator('textarea').inputValue()) === still,
  still,
)
await a.unroute('**/_vein/act')
await a.locator('textarea').press('End')
await a.locator('textarea').pressSequentially('!')
await a.waitForTimeout(200)
await a.reload()
await a.waitForFunction('window.ready')
ok('and is saved with the next letter', (await a.locator('textarea').inputValue()) === 'Typed without a connection!')
await a.goto(u)
await a.waitForFunction('window.ready')
await a.waitForTimeout(100)

// leaving a page just as it is removed elsewhere
await a.locator('.open').last().click()
await a.waitForSelector('textarea')
await a.route(
  '**/_vein/data',
  async r => (r.request().headers()['x-vein-path'] === '/' && (await Bun.sleep(500)), await r.continue().catch(() => {})),
)
await a.locator('nav a').click()
const id = Number(new URL(a.url()).pathname.split('/')[2])
await fetch(u + '_vein/act', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ path: '/', msg: JSON.stringify({ Remove: { id } }), value: '' }),
})
await a.waitForSelector('ul')
ok('a link just clicked leads where it says, though its page was removed meanwhile', a.url() === u, a.url())
await a.unroute('**/_vein/data')

// the same with a save under way, and with a slow link that leaves the app
const remove = async () =>
  fetch(u + '_vein/act', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      path: '/',
      msg: JSON.stringify({ Remove: { id: Number(new URL(a.url()).pathname.split('/')[2]) } }),
      value: '',
    }),
  })
await a.locator('.open').last().click()
await a.waitForSelector('textarea')
await a.route('**/_vein/act', async r => (await Bun.sleep(400), await r.continue()), { times: 1 })
await a.locator('.check').click()
await remove()
await a.locator('nav a').click()
await a.waitForSelector('ul')
ok('and with a save under way', a.url() === u, a.url())
await a.locator('.open').last().click()
await a.waitForSelector('textarea')
await a.route('**/slow', async r => (await Bun.sleep(1500), await r.fulfill({ body: 'arrived', contentType: 'text/plain' })))
await a.evaluate(() => {
  const l = Object.assign(document.createElement('a'), { href: '/slow' })
  document.getElementById('app').append(l)
  l.click()
})
await a.waitForTimeout(300)
await remove()
await a.waitForURL('**/slow')
ok('and with a slow link that leaves the app', (await a.textContent('body')) === 'arrived')
await a.unroute('**/slow')
await a.goto(u)
await a.waitForFunction('window.ready')
await a.waitForTimeout(100)

// a link to a file
const file = a.waitForEvent('download')
await a.evaluate(() => {
  const l = Object.assign(document.createElement('a'), { href: '/todos.csv' })
  document.getElementById('app').append(l)
  l.click()
})
await file
await a.waitForTimeout(50)
ok('a link to a download leaves the page as it was', !(await a.locator('.going').isVisible()) && a.url() === u, a.url())
await post('=1+1')
ok('no cell runs as a formula', (await (await fetch(u + 'todos.csv')).text()).includes('"\'=1+1"'))

// many pages at once, fewer than Bun's own limit of 256 requests
const lines = []
for (let i = 0; i < 200; i++) lines.push(fetch(u + '_vein/live?page=%2F').then(r => ({ r: r.body.getReader(), heard: 0 })))
const readers = await Promise.all(lines)
// Each hears once at the start, since it gave no mark, and once more for the save.
const hears = (l, n) =>
  (async () => {
    while (l.heard < n) l.heard += new TextDecoder().decode((await l.r.read()).value).split('data:').length - 1
  })()
await Promise.all(readers.map(l => hears(l, 1)))
await Bun.sleep(200)
const quiet = readers.every(l => l.heard === 1),
  t = performance.now(),
  all = Promise.all(readers.map(l => hears(l, 2))).then(() => performance.now() - t)
await post('To everyone')
const saved = performance.now() - t,
  told = await Promise.race([all, Bun.sleep(5000)])
ok('200 pages hear of a save, once', quiet && told > 0 && readers.every(l => l.heard === 2), [quiet, told])
console.log(`200 open pages: saved in ${saved.toFixed(1)} ms, all told after ${told?.toFixed(1)} ms`)
for (const l of readers) l.r.cancel()
ok('no page errors', !errs.length, errs)
await b.close()
await down()
console.log(bad ? bad + ' FAILED' : 'all passed')
process.exit(bad ? 1 : 0)

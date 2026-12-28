// The document around a page, the bar while one loads, and the pages for when there is none.
import { Database } from 'bun:sqlite'
import { rmSync } from 'fs'
import { chromium } from 'playwright'
import { command } from '../tools/blood.mjs'
import { out } from './lib.mjs'

const cwd = out + '/server',
  PORT = 47855,
  u = `http://127.0.0.1:${PORT}/`
let bad = 0
const ok = (n, c, x = '') => {
  if (!c) bad++
  console.log(c ? 'ok  ' : 'FAIL', n, c ? '' : x)
}
Bun.spawnSync(['pkill', '-f', `todoserver ${PORT}`])
await Bun.sleep(200)
for (const x of ['', '-wal', '-shm']) rmSync(`${cwd}/pages.db${x}`, { force: true })
const srv = Bun.spawn([...command('./todoserver'), String(PORT), 'pages.db', 'files', 'https://todo.example.com'], {
  cwd,
  stderr: 'ignore',
})
for (let i = 0; i < 100; i++) {
  try {
    await fetch(u)
    break
  } catch {
    await Bun.sleep(50)
  }
}
const b = await chromium.launch(),
  p = await b.newPage({ viewport: { width: 560, height: 760 } }),
  errs = []
p.setDefaultTimeout(6000)
p.on('pageerror', e => errs.push(e.message))
await p.goto(u)
await p.waitForFunction('window.ready')

// the document
const icon = await fetch(u + '_vein/files/icon.svg')
ok(
  'the app adds its own icon',
  (await p.locator('link[rel=icon]').count()) === 1 && icon.headers.get('content-type') === 'image/svg+xml',
  icon.headers.get('content-type'),
)
await p.locator('.name').first().click()
await p.keyboard.type('Say "hi" <b>')
await p.keyboard.press('Enter')
await p.waitForTimeout(200)
const html = await (await fetch(u + 'todo/1', { headers: { host: 'todo.example.com' } })).text()
ok(
  'a shared link shows the page it goes to',
  html.includes('property="og:title" content="Say &quot;hi&quot; &lt;b&gt;"') && html.includes('content="https://todo.example.com/todo/1"'),
  html.slice(0, 700),
)

// while a page loads
const bar = p.locator('.going')
const hold = async () => {
  let go
  const held = new Promise(f => (go = f))
  await p.route('**/_vein/data', async r => (await held, await r.continue()))
  return async () => (go(), await p.waitForTimeout(150), await p.unroute('**/_vein/data'))
}
ok('no bar while nothing loads', !(await bar.isVisible()))
let release = await hold()
await p.locator('form.add input').fill('half typed')
await p.locator('.open').first().click()
await bar.waitFor({ state: 'visible' })
ok(
  'the app shows a page is on its way, and stays usable',
  (await p.locator('li').count()) === 4 && (await p.locator('form.add input').inputValue()) === 'half typed',
)
await p.screenshot({ path: out + '/going.png' })
await release()
await p.waitForSelector('textarea')
ok('and stops when it is there', !(await bar.isVisible()))
release = await hold()
await p.goBack()
await bar.waitFor({ state: 'visible' })
await release()
await p.waitForSelector('ul')
ok('going back does the same', !(await bar.isVisible()))
await p.route('**/_vein/act', async r => (await Bun.sleep(300), await r.abort()))
await p.locator('.check').first().click()
await p.locator('.open').first().click()
await p.waitForSelector('.going:not([hidden])', { state: 'attached' })
await p.waitForSelector("text=wasn't saved")
ok('a link that stays, since a save failed, takes the bar away', !(await bar.isVisible()) && p.url() === u, p.url())
await p.unroute('**/_vein/act')

// when there is no page
const none = await fetch(u + 'nope'),
  text = await none.text()
ok(
  "not found is the app's own page, in its own document",
  none.status === 404 && text.includes('No such todo') && text.includes('icon.svg') && !text.includes('start.js'),
  text,
)
const db = new Database(`${cwd}/pages.db`)
db.exec('ALTER TABLE items RENAME TO away')
db.close()
await p.locator('.open').first().click()
await p.waitForSelector("text=That didn't load")
ok('so is a page that failed, also from a link', (await fetch(u)).status === 500 && p.url() === u + 'todo/1', p.url())
await p.screenshot({ path: out + '/failed.png' })
ok('no page errors', !errs.length, errs)
await b.close()
Bun.spawnSync(['pkill', '-f', `todoserver ${PORT}`])
await srv.exited
console.log(bad ? bad + ' FAILED' : 'all passed')
process.exit(bad ? 1 : 0)

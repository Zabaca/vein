// Components (test/probe, /parts) in a real browser: each keeps its own state through what happens to the page around it.
import { chromium } from 'playwright'
import { command } from '../tools/blood.mjs'
import { answers, out, port, serve } from './lib.mjs'
import { rmSync } from 'fs'

const cwd = out + '/probe',
  PORT = await port(27871),
  u = `http://127.0.0.1:${PORT}/`
let bad = 0
const ok = (n, c, x = '') => {
  if (!c) bad++
  console.log(c ? 'ok  ' : 'FAIL', n, c ? '' : x)
}
for (const x of ['', '-wal', '-shm']) rmSync(cwd + '/parts.db' + x, { force: true })
const srv = serve([...command('./probeserver'), String(PORT), 'parts.db', 'files'], { cwd })
await answers(srv, u)
const b = await chromium.launch(process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {}),
  p = await b.newPage(),
  errs = []
p.setDefaultTimeout(6000)
p.on('pageerror', e => errs.push(e.message))
p.on('console', m => m.type() === 'error' && !m.text().startsWith('Failed to load resource') && errs.push(m.text()))
await p.goto(u + 'parts')
await p.waitForFunction('window.ready')

const menu = name => p.locator(`[data-v-c="${name}"]`)
const toggle = name => menu(name).locator('button').first().click()
const open = async name => (await menu(name).locator('input').count()) === 1
const all = async () => [await open('top'), await open('menu 1'), await open('menu 2')].join()

await toggle('menu 1')
ok('one opens and the others stay shut', (await all()) === 'false,true,false', await all())
await menu('menu 1').locator('input').pressSequentially('abc')
const focused = () => p.evaluate(() => [document.activeElement.value, document.activeElement.selectionStart].join())
ok('typing in one keeps the focus and the caret', (await focused()) === 'abc,3', await focused())

await p.evaluate(() => (window.row = document.querySelector('li')))
await p.click('text=Swap')
const order = await p.locator('li vein-c').evaluateAll(all => all.map(e => e.getAttribute('data-v-c')))
ok('a reorder takes the open one along', order.join() === 'menu 2,menu 1' && (await all()) === 'false,true,false', [order, await all()])
ok('with what was typed', (await menu('menu 1').locator('input').inputValue()) === 'abc')

await toggle('top')
await p.click('text=Save')
await p.locator('[data-v-c=top] button', { hasText: 'Top 0 1' }).waitFor()
ok('a save that brings new data reaches its props and leaves it open', (await all()) === 'true,true,false', await all())

await menu('menu 2').locator('button').click()
await menu('menu 2').locator('button', { hasText: /^0$/ }).click()
ok('a choice tells the page its own message', (await p.locator('#chosen').innerText()) === 'row 2')
ok('and shuts that menu alone', (await all()) === 'true,true,false', await all())

await p.locator('nav a', { hasText: 'Plain' }).click()
await p.locator('h1', { hasText: 'Plain' }).waitFor()
await p.locator('nav a', { hasText: 'Home' }).click()
await p.locator('h1', { hasText: 'Home' }).waitFor()
await p.goBack()
await p.goBack()
await p.locator('h1', { hasText: 'Parts' }).waitFor()
ok('on another page it starts afresh', (await all()) === 'false,false,false', await all())

await toggle('menu 1')
await p.screenshot({ path: out + '/components.png' })
ok('no errors', !errs.length, errs)
await b.close()
srv.kill()
console.log(bad ? `${bad} failed` : 'all passed')
process.exit(bad ? 1 : 0)

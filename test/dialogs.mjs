// Components that hold the page's content and call the server (test/probe, /dialogs) in a real browser.
import { chromium } from 'playwright'
import { command } from '../tools/blood.mjs'
import { answers, out, port, serve } from './lib.mjs'
import { rmSync } from 'fs'

const cwd = out + '/probe',
  PORT = await port(27872),
  u = `http://127.0.0.1:${PORT}/`
let bad = 0
const ok = (n, c, x = '') => {
  if (!c) bad++
  console.log(c ? 'ok  ' : 'FAIL', n, c ? '' : x)
}
for (const x of ['', '-wal', '-shm']) rmSync(cwd + '/dialogs.db' + x, { force: true })
const srv = serve([...command('./probeserver'), String(PORT), 'dialogs.db', 'files'], { cwd })
await answers(srv, u)
const b = await chromium.launch(process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {}),
  p = await b.newPage(),
  errs = []
p.setDefaultTimeout(6000)
p.on('pageerror', e => errs.push(e.message))
p.on('console', m => m.type() === 'error' && !m.text().startsWith('Failed to load resource') && errs.push(m.text()))
await p.goto(u + 'dialogs')
await p.waitForFunction('window.ready')

const opener = p.getByRole('button', { name: 'Rename' }),
  dialog = p.getByRole('dialog'),
  name = p.getByLabel('Name', { exact: true }),
  elsewhere = p.getByRole('button', { name: 'Elsewhere' })
const shown = async () => (await dialog.count()) === 1
// What has the focus, by its label or its words.
const focus = () =>
  p.evaluate(() => {
    const e = document.activeElement
    return e === document.body ? 'body' : (e.getAttribute('aria-label') ?? e.textContent.trim())
  })
const until = (what, f) => p.waitForFunction(f, null, { timeout: 4000 }).catch(() => ok(what, false, 'never'))

// Content of the page's in a component.
ok('shut, the content is not to be seen', !(await shown()) && !(await name.isVisible()))
await opener.click()
ok('opening shows it, with the focus where the page asked', (await shown()) && (await name.isVisible()) && (await focus()) === 'Name', await focus())
await dialog.getByRole('button', { name: 'Renew' }).click()
await dialog.getByRole('button', { name: 'Renew' }).click()
ok('a click in the content reaches the page', (await p.locator('#renewed').innerText()) === '2')
ok('and leaves the dialog open', await shown())
await dialog.getByRole('button', { name: 'Kind' }).click()
ok('a component in the content has its own state', (await dialog.getByLabel('Kind filter').count()) === 1)
await dialog.getByLabel('Kind filter').fill('pear')
await dialog.getByRole('button', { name: 'Renew' }).click()
ok('which it keeps while the page draws the content again', (await dialog.getByLabel('Kind filter').inputValue()) === 'pear')
await dialog.locator('button', { hasText: /^0$/ }).click()
ok('and tells the page from there', (await p.locator('#chosen').innerText()) === 'kind' && (await shown()))

// The focus stays in.
const seen = new Set()
for (let i = 0; i < 9; i++) {
  await p.keyboard.press('Tab')
  seen.add(await focus())
  if (!(await p.evaluate(() => !!document.activeElement.closest('[role=dialog]')))) seen.add('OUT')
}
ok('Tab goes round inside the dialog', !seen.has('OUT') && ['Name', 'Save', 'Renew', 'Kind', 'Close'].every(x => seen.has(x)), [...seen])
await name.focus()
await p.keyboard.press('Shift+Tab')
ok('and so does Shift+Tab', (await focus()) === 'Close', await focus())

// Closing.
await p.keyboard.press('Escape')
ok('Escape shuts it', !(await shown()))
ok('and the focus goes back to what opened it', (await focus()) === 'Rename', await focus())
await p.keyboard.press('Enter')
ok('the keyboard opens it', (await shown()) && (await focus()) === 'Name', await focus())
await p.keyboard.press('End')
await p.keyboard.type(' L')
await p.keyboard.press('Enter')
ok('its form sends the page its message', (await p.locator('#name').innerText()) === 'Ada L', await p.locator('#name').innerText())
ok('and the dialog shuts when the page has saved', !(await shown()))
ok('with the focus back again', (await focus()) === 'Rename', await focus())
await opener.click()
ok('opened again, the content is as the page has it', (await name.inputValue()) === 'Ada L')
await dialog.click({ position: { x: 2, y: 2 } })
ok('a click inside leaves it open', await shown())
const box = await name.boundingBox()
await p.mouse.move(box.x + 5, box.y + 5)
await p.mouse.down()
await p.mouse.move(600, 700)
await p.mouse.up()
ok('and so does a selection dragged out of it', await shown())
await p.mouse.click(700, 700)
ok('a click outside shuts it', !(await shown()))
await opener.click()
await dialog.getByRole('button', { name: 'Close' }).click()
ok('its own button shuts it, and the focus goes back', !(await shown()) && (await focus()) === 'Rename', await focus())

// Calling the server: every call waits here until it is let through.
const held = []
await p.route('**/_vein/call', route => held.push(route))
const asked = async n => {
  for (let i = 0; i < 200 && held.length < n; i++) await p.waitForTimeout(20)
  return held.length >= n
}
const let_go = async i => {
  const done = p.waitForResponse(r => r.request() === held[i].request())
  await held[i].continue()
  await (await done).finished()
  await p.waitForTimeout(100)
}
const first = p.getByLabel('First'),
  second = p.getByLabel('Second'),
  found = field => field.locator('..').locator('li').allInnerTexts()
await first.pressSequentially('ap')
await second.pressSequentially('e')
ok('each field asks, and none waits for another', await asked(3), held.length)
await let_go(2)
ok('the second gets its answer first', (await found(second)).join() === 'apple,cherry,grape', await found(second))
ok('and the first none of it', (await found(first)).length === 0)
await let_go(1)
ok('the newer answer of the first field shows', (await found(first)).join() === 'apple,apricot,grape', await found(first))
await let_go(0)
ok('and the older one that comes after it does not take its place', (await found(first)).join() === 'apple,apricot,grape', await found(first))
ok('typing keeps the focus', (await focus()) === 'Second', await focus())

await p.keyboard.press('Escape')
ok('Escape shuts the one the focus is in', (await found(second)).length === 0 && (await found(first)).length === 3, [await found(first), await found(second)])
held.length = 0
await second.pressSequentially('r')
await asked(1)
await let_go(0)
await elsewhere.click()
ok('a click outside them shuts both', (await found(first)).length === 0 && (await found(second)).length === 0, [await found(first), await found(second)])

// With the keyboard alone.
held.length = 0
await first.focus()
await p.keyboard.press('End')
await p.keyboard.type('r')
await asked(1)
await let_go(0)
await p.keyboard.press('Tab')
await p.keyboard.press('Enter')
ok('a suggestion is picked with the keyboard', (await first.inputValue()) === 'apricot', await first.inputValue())
ok('which tells the page', (await p.locator('#chosen').innerText()) === 'apricot')
ok('and the focus goes back to the field', (await focus()) === 'First', await focus())
held.length = 0
await p.keyboard.type('s')
await asked(1)
await held[0].continue()
await until('an answer with nothing in it', () => !document.querySelector('li'))

// A call that fails.
held.length = 0
await second.fill('fail')
await asked(1)
await let_go(0)
ok('a call that fails is told to the component', (await second.locator('..').locator('p').innerText()) === 'No answer')
held.length = 0
await second.fill('ban')
await asked(1)
await held[0].abort()
await until('a lost connection', () => document.querySelector('[aria-label=Second] ~ p').textContent === 'No answer')
ok('and so is one that gets no answer at all', true)

// One that has gone.
held.length = 0
await second.fill('gra')
await asked(1)
await p.locator('nav a', { hasText: 'Plain' }).click()
await p.locator('h1', { hasText: 'Plain' }).waitFor()
await let_go(0)
ok('an answer for a component that has gone is dropped', !errs.length && (await p.locator('li').count()) === 0, errs)
await p.unroute('**/_vein/call')

// Arriving from another page, the content is there all the same.
await p.locator('nav a', { hasText: 'Dialogs' }).click()
await p.locator('h1', { hasText: 'Dialogs' }).waitFor()
ok('on a page gone to, the dialog is shut', !(await shown()) && !(await name.isVisible()))
await opener.click()
ok('and opens with its content', (await name.isVisible()) && (await focus()) === 'Name', await focus())
await dialog.getByRole('button', { name: 'Renew' }).click()
ok('which works there', (await p.locator('#renewed').innerText()) === '1', await p.locator('#renewed').innerText())
await first.evaluate(e => e.scrollIntoView())
await p.screenshot({ path: out + '/dialog.png' })
ok('no errors', !errs.length, errs)
await b.close()
srv.kill()
console.log(bad ? `${bad} failed` : 'all passed')
process.exit(bad ? 1 : 0)

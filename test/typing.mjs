// What is typed while the next page is on its way: it is in the field that takes its place there, and Enter sends it
// once, from that page. With the answers held back 0, 100 and 300 ms.
import { chromium, devices } from 'playwright'
import { rmSync } from 'fs'
import { command } from '../tools/blood.mjs'
import { answers, out, port, serve } from './lib.mjs'

const cwd = out + '/probe',
  PORT = await port(27867),
  u = `http://127.0.0.1:${PORT}/`
let bad = 0
const ok = (n, c, x = '') => {
  if (!c) bad++
  console.log(c ? 'ok  ' : 'FAIL', n, c ? '' : JSON.stringify(x))
}
for (const x of ['', '-wal', '-shm']) rmSync(cwd + '/typing.db' + x, { force: true })
const srv = serve([...command('./probeserver'), String(PORT), 'typing.db', 'files'], { cwd })
await answers(srv, u)
const b = await chromium.launch(),
  errs = []

// A page with `late` ms on the way of every next page's data. `said` is what was saved, and where.
const open = async (path, late, more = {}) => {
  const p = await (await b.newContext(more)).newPage()
  p.setDefaultTimeout(6000)
  p.on('pageerror', e => errs.push(e.message))
  p.said = []
  p.on('request', r => {
    if (new URL(r.url()).pathname !== '/_vein/act') return
    const { path, value } = r.postDataJSON()
    p.said.push(`${path} ${value}`)
  })
  await p.goto(u + path)
  await p.waitForFunction('window.veinAlive')
  await p.route('**/_vein/data', async r => (await Bun.sleep(late), await r.continue()))
  return p
}
// Holds the next answers back until the returned function is called, and `late` ms more: for what has to be done before
// the page is there, whatever the machine's pace.
const hold = async (p, late) => {
  let go
  const held = new Promise(f => (go = f))
  await p.unroute('**/_vein/data')
  await p.route('**/_vein/data', async r => (await held, await Bun.sleep(late), await r.continue()))
  return go
}
const box = p => p.locator('[aria-label=Message]')
const link = (p, name) => p.locator('a', { hasText: name }).first().click()
const title = (p, text) => p.locator('h1', { hasText: text }).waitFor()
const settled = p => p.waitForTimeout(250)
// The field with the focus, and where the cursor is in it.
const at = p =>
  p.evaluate(() => {
    const e = document.activeElement
    return e.matches('input, textarea') ? [e.getAttribute('aria-label'), e.value, e.selectionStart] : [e.nodeName]
  })
const here = (value, cursor = value.length, label = 'Message') => JSON.stringify([label, value, cursor])
const is = async (p, name, want) => {
  const got = JSON.stringify(await at(p))
  ok(name, got === want, got)
}
const told = (p, name, want) => ok(name, JSON.stringify(p.said) === JSON.stringify(want), p.said)

for (const late of [0, 100, 300]) {
  const ms = `${late} ms:`
  // A link, and typing at once: to an element that stays, and to one that is new.
  for (const [from, to, name] of [
    ['ann', 'ben', 'Ben'],
    ['ben', 'ann', 'Ann'],
    ['ann', 'form', 'Form'],
  ]) {
    const p = await open('room/' + from, late)
    await box(p).fill('unsent')
    await link(p, name)
    await p.keyboard.type('Hello there', { delay: 15 })
    await title(p, 'Room ' + to)
    await settled(p)
    await is(p, `${ms} ${from} to ${to}, all that was typed is in the new box, with the cursor after it`, here('Hello there'))
    await p.keyboard.type('!')
    await is(p, `${ms} ${from} to ${to}, and typing goes on there`, here('Hello there!'))

    // Enter as well
    const q = await open('room/' + from, late)
    await box(q).fill('unsent')
    await link(q, name)
    await q.keyboard.type('Hi', { delay: 15 })
    await q.keyboard.press('Enter')
    await title(q, 'Room ' + to)
    await settled(q)
    told(q, `${ms} ${from} to ${to}, Enter sends it once, to the conversation that was pressed`, [`/room/${to} Hi`])
    await is(q, `${ms} ${from} to ${to}, and leaves the box empty`, here(''))
  }

  // Two messages and a third under way
  let p = await open('room/ann', late)
  await box(p).click()
  await link(p, 'Ben')
  await p.keyboard.type('one')
  await p.keyboard.press('Enter')
  await p.keyboard.type('two')
  await p.keyboard.press('Enter')
  await p.keyboard.type('thr')
  await title(p, 'Room ben')
  await settled(p)
  await p.keyboard.type('ee')
  told(p, `${ms} two messages go, in order`, ['/room/ben one', '/room/ben two'])
  await is(p, `${ms} and what follows stays in the box`, here('three'))

  // The cursor can be moved in what was typed
  p = await open('room/ann', late)
  await box(p).click()
  await link(p, 'Ben')
  await p.keyboard.type('acd')
  for (const key of ['ArrowLeft', 'ArrowLeft']) await p.keyboard.press(key)
  await p.keyboard.type('b')
  await title(p, 'Room ben')
  await settled(p)
  await is(p, `${ms} the cursor is where it was left`, here('abcd', 2))

  // A box that holds something already: nothing is sent that the visitor didn't see
  p = await open('room/ann', late)
  await box(p).click()
  let go = await hold(p, late)
  await link(p, 'Kept')
  await p.keyboard.type('new')
  await p.keyboard.press('Enter')
  go()
  await title(p, 'Room kept')
  await settled(p)
  await is(p, `${ms} a box with something in it gets the text after that`, here('Kept new'))
  told(p, `${ms} and nothing is sent from it unseen`, [])

  // No such field
  p = await open('room/ann', late)
  await box(p).fill('Dear ')
  go = await hold(p, late)
  await link(p, 'Nowhere')
  await p.keyboard.type('friend')
  go()
  await title(p, 'Plain')
  await settled(p)
  ok(`${ms} a page without the field gets none of it`, (await p.locator('input, textarea').count()) === 0)
  await p.goBack()
  await title(p, 'Room ann')
  await settled(p)
  ok(`${ms} and it is in its box again on going back`, (await box(p).inputValue()) === 'friend', await box(p).inputValue())

  // Nothing typed: as before, and nothing of the old box comes along
  p = await open('room/ann', late)
  await box(p).fill('stays behind')
  await link(p, 'Ben')
  await title(p, 'Room ben')
  await settled(p)
  await is(p, `${ms} with nothing typed the new box is empty, and has the focus as the old one had`, here(''))
  p = await open('room/ann', late)
  await link(p, 'Ben')
  await title(p, 'Room ben')
  await settled(p)
  await is(p, `${ms} from no field, the title has the focus as before`, JSON.stringify(['H1']))

  // A field that goes to an address on each letter
  p = await open('find', late)
  await p.locator('[aria-label=Find]').click()
  await p.keyboard.type('banana', { delay: 30 })
  await title(p, 'Find banana')
  await p.waitForTimeout(late + 250)
  await is(p, `${ms} every letter is there, and the focus stays`, here('banana', 6, 'Find'))
  ok(`${ms} the last address wins`, new URL(p.url()).pathname === '/find/banana', p.url())
  await p.keyboard.press('Backspace')
  await p.keyboard.press('Backspace')
  await title(p, 'Find bana')
  await p.waitForTimeout(late + 250)
  await is(p, `${ms} and so is what was taken away`, here('bana', 4, 'Find'))

  // Two links, with typing between, the second pressed before the first page is there
  p = await open('room/ann', late)
  await box(p).click()
  go = await hold(p, late)
  await link(p, 'Ben')
  await p.keyboard.type('first')
  await p.keyboard.press('Enter')
  await link(p, 'Form')
  await p.keyboard.type('second')
  go()
  await title(p, 'Room form')
  await settled(p)
  await is(p, `${ms} after two links all of it is on the last page, each message apart`, here('first second'))
  told(p, `${ms} and what was sent for the page never shown is not sent to another`, [])

  // The back button
  p = await open('room/ann', late)
  await link(p, 'Ben')
  await title(p, 'Room ben')
  await box(p).fill('ben draft')
  await p.goBack()
  await p.keyboard.type('back again')
  await title(p, 'Room ann')
  await settled(p)
  await is(p, `${ms} typing after the back button is on the page gone back to`, here('back again'))

  // An input method
  p = await open('room/ann', late)
  await box(p).fill('unsent')
  await link(p, 'Ben')
  const ime = await p.context().newCDPSession(p)
  const compose = async (...steps) => {
    for (const text of steps) {
      await ime.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length })
      await p.waitForTimeout(40)
    }
  }
  await compose('n', 'に', 'にh', 'にほ')
  await ime.send('Input.insertText', { text: '日本' })
  await compose('g', 'ご')
  await ime.send('Input.insertText', { text: '語' })
  await title(p, 'Room ben')
  await settled(p)
  await is(p, `${ms} words from an input method arrive whole`, here('日本語'))

  // A page that fails to load
  p = await open('room/ann', late)
  await box(p).fill('before ')
  await p.unroute('**/_vein/data')
  await p.route('**/_vein/data', async r => (await Bun.sleep(late), await r.abort()))
  await link(p, 'Ben')
  await p.keyboard.type('after')
  await p.keyboard.press('Enter')
  await p.waitForFunction(() => document.querySelector('textarea').value.startsWith('before'), null, { timeout: 15_000 })
  await settled(p)
  ok(`${ms} a page that fails to load leaves this one`, new URL(p.url()).pathname === '/room/ann', p.url())
  await is(p, `${ms} with the text in its box`, here('before after'))
  told(p, `${ms} unsent`, [])
}

// Keys that are for something else
let p = await open('room/ann', 400)
await box(p).click()
await link(p, 'Ben')
await p.keyboard.press('Tab')
ok('Tab after a link goes on from the link', (await p.evaluate(() => document.activeElement.textContent)) === 'Form', await at(p))
await title(p, 'Room ben')

// An input method's word that is still being put together when the page comes
p = await open('room/ann', 0)
await box(p).click()
let go = await hold(p, 0)
await link(p, 'Ben')
const ime = await p.context().newCDPSession(p)
await ime.send('Input.imeSetComposition', { text: 'にほ', selectionStart: 2, selectionEnd: 2 })
go()
await p.waitForTimeout(500)
ok('the page waits for the word to be finished', (await p.locator('h1').innerText()) === 'Room ann')
await ime.send('Input.insertText', { text: '日本' })
await title(p, 'Room ben')
await settled(p)
await is(p, 'and the word arrives whole', here('日本'))

// An app that locks its own field
p = await open('room/lock', 0)
await box(p).click()
go = await hold(p, 0)
await link(p, 'Ann')
await p.keyboard.type('no')
ok('a locked box takes nothing', (await box(p).inputValue()) === '', await box(p).inputValue())
go()
await title(p, 'Room ann')
await settled(p)
ok('and nothing of it turns up on the next page', (await box(p).inputValue()) === '', await box(p).inputValue())

// A touch screen: a field is tapped while the page is on its way
p = await open('room/ann', 0, devices['Pixel 7'])
await box(p).fill('unsent')
go = await hold(p, 0)
await p.locator('a', { hasText: 'Ben' }).tap()
await box(p).tap()
await p.keyboard.type('tapped')
go()
await title(p, 'Room ben')
await settled(p)
await is(p, 'what is typed into a tapped field arrives too', here('tapped'))

ok('no page errors', !errs.length, errs)
await b.close()
srv.kill()
console.log(bad ? `${bad} failed` : 'all passed')
process.exit(bad ? 1 : 0)

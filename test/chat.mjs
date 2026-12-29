// The chat example, with several people at once: channels, direct messages, threads, and what each of them hears.
import { rmSync } from 'fs'
import { chromium } from 'playwright'
import { command } from '../tools/blood.mjs'
import { out } from './lib.mjs'

const cwd = out + '/chat',
  PORT = 47853,
  u = `http://127.0.0.1:${PORT}/`
let bad = 0
const ok = (n, c, x = '') => {
  if (!c) bad++
  console.log(c ? 'ok  ' : 'FAIL', n, c ? '' : x)
}
Bun.spawnSync(['pkill', '-f', `chatserver ${PORT}`])
await Bun.sleep(100)
for (const x of ['', '-wal', '-shm']) rmSync(`${cwd}/chat.db${x}`, { force: true })
const srv = Bun.spawn([...command('./chatserver'), String(PORT), 'chat.db', 'files'], { cwd, stderr: 'ignore' })
for (let i = 0; i < 100; i++) {
  try {
    await fetch(u)
    break
  } catch {
    await Bun.sleep(50)
  }
}
const b = await chromium.launch(),
  errs = []
const open = async (path = '', more = {}) => {
  const p = await (await b.newContext({ viewport: { width: 1100, height: 640 }, ...more })).newPage()
  p.setDefaultTimeout(6000)
  p.on('pageerror', e => errs.push(e.message))
  await p.goto(u + path)
  await p.waitForFunction('window.ready')
  return p
}
const enter = async (p, name, password = 'correct horse') => {
  await p.fill('#name', name)
  await p.fill('#password', password)
  await p.click('.door button')
}
const person = async (name, path, more) => {
  const p = await open(path, more)
  await enter(p, name)
  await p.waitForSelector('aside', { state: 'attached' })
  return p
}
const ROOM = '.room:not(.thread) ',
  THREAD = '.thread '
const box = (p, where = ROOM) => p.locator(where + 'textarea')
const say = async (p, text, where) => {
  await box(p, where).fill(text)
  await box(p, where).press('Enter')
}
const hears = (p, text, where = ROOM) =>
  p
    .locator(where + '.text', { hasText: text })
    .first()
    .waitFor()
const texts = (p, where = ROOM) => p.locator(where + '.text').allInnerTexts()
const go = async (p, name) => {
  await p.locator('aside li a', { hasText: name }).click()
  await p.locator('h1', { hasText: name }).waitFor()
}
const badge = (p, name) => p.locator('aside li a', { hasText: name }).locator('.badge')

// Enter before the app is there to take it
{
  const p = await (await b.newContext()).newPage()
  await p.route('**/chat.wasm', () => {})
  await p.goto(u + 'c/1', { waitUntil: 'domcontentloaded' })
  await p.fill('#name', 'Eve')
  await p.fill('#password', 'my secret password')
  await p.press('#password', 'Enter')
  await p.waitForTimeout(300)
  ok('a password never gets into the address', !p.url().includes('secret'), p.url())
  await p.close()
}

// getting in
const ann = await person('Ann', 'c/2')
ok('someone new goes in, to the page they asked for', ann.url() === u + 'c/2' && (await ann.locator('h1').innerText()) === '# random')
const wrong = await open()
await enter(wrong, 'ann', 'something else')
await wrong.locator('.problem', { hasText: "isn't their password" }).waitFor()
ok("a name can't be taken with another password", (await wrong.locator('aside').count()) === 0)
await wrong.close()
await go(ann, 'general')
const bob = await person('Bob')
ok(
  'someone new shows in the sidebar of the others',
  await ann
    .locator('aside', { hasText: 'Bob' })
    .waitFor()
    .then(() => true),
)
const focus = p => p.evaluate(() => document.activeElement.getAttribute('aria-label'))
ok('the message box has the focus', (await focus(bob)) === 'Message #general', await focus(bob))

// a channel
await say(ann, 'hello <b>all</b> <img src=x onerror=alert(1)>')
await hears(bob, 'hello')
ok(
  'text is text',
  (await texts(bob))[0] === 'hello <b>all</b> <img src=x onerror=alert(1)>' && (await bob.locator('.text b, .text img').count()) === 0,
  await texts(bob),
)
await box(ann).pressSequentially('one')
await box(ann).press('Shift+Enter')
await box(ann).pressSequentially('see https://example.com/a?b=1, or javascript:alert(1)')
ok('Shift and Enter starts a new line', (await box(ann).inputValue()).startsWith('one\nsee'))
await box(ann).press('Enter')
await hears(bob, 'see https')
ok(
  'Enter sends, line breaks stay, and the box is empty',
  (await texts(bob))[1] === 'one\nsee https://example.com/a?b=1, or javascript:alert(1)' && (await box(ann).inputValue()) === '',
  await texts(bob),
)
const links = await bob.locator('.text a').evaluateAll(l => l.map(a => [a.href, a.rel].join(' ')))
ok('only web addresses are links', links.join() === 'https://example.com/a?b=1 noopener noreferrer', links)
await ann.waitForFunction(() => !document.querySelector('.sending'))
ok('both have the same messages and times', (await ann.locator('ol').innerText()) === (await bob.locator('ol').innerText()))
ok(
  'times are those of the browser',
  (await ann.locator('time').first().innerText()) ===
    (await ann.evaluate(() => new Date().toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }).replace('\u202f', ' '))) ||
    new Date().getSeconds() < 5,
)

// unread
await go(bob, 'random')
await say(ann, 'are you there?')
await badge(bob, 'general').waitFor()
ok(
  'a message elsewhere counts as unread, in the title too',
  (await badge(bob, 'general').innerText()) === '1' && (await bob.title()) === '(1) #random',
  await bob.title(),
)
await go(bob, 'general')
ok('and no longer once it is on screen', (await badge(bob, 'general').count()) === 0 && (await bob.title()) === '#general')

// half a message
await box(bob).fill('I was about to')
await go(bob, 'random')
ok(
  'another channel has its own box, with the focus',
  (await box(bob).inputValue()) === '' && (await focus(bob)) === 'Message #random',
  await focus(bob),
)
await go(bob, 'general')
ok(
  'what was half typed is still there, with the caret after it',
  (await box(bob).inputValue()) === 'I was about to' && (await box(bob).evaluate(t => t.selectionStart)) === 14,
)
await say(ann, 'while you type')
await hears(bob, 'while you type')
ok('and stays when a message arrives', (await box(bob).inputValue()) === 'I was about to' && (await focus(bob)) === 'Message #general')
await box(bob).fill('')

// a thread
const post = (p, text) => p.locator(ROOM + 'li', { hasText: text })
await post(bob, 'are you there?').hover()
await post(bob, 'are you there?').locator('.start').click()
await box(bob, THREAD).waitFor()
ok(
  'a thread opens beside the channel, ready to type in',
  (await focus(bob)) === 'Reply in this thread' && (await texts(bob, THREAD)).join() === 'are you there?',
)
await say(bob, 'yes', THREAD)
await ann.locator('.chip.fresh').waitFor()
ok(
  'who started it sees that there is a reply',
  (await ann.locator('.chip').innerText()) === '1 reply, new' && (await badge(ann, 'general').innerText()) === '1',
)
ok('a reply stays out of the channel', !(await texts(ann)).includes('yes'))
await ann.locator('.chip').click()
await hears(ann, 'yes', THREAD)
ok('reading it settles that', (await ann.locator('.chip').innerText()) === '1 reply' && (await badge(ann, 'general').count()) === 0)
await say(ann, 'good', THREAD)
await hears(bob, 'good', THREAD)
ok('replies arrive in the open thread', (await texts(bob, THREAD)).join() === 'are you there?,yes,good', await texts(bob, THREAD))
await ann.locator('.close').click()
await ann.locator('.thread').waitFor({ state: 'detached' })

// direct messages
const cy = await person('Cy')
ok('someone new has nothing unread', (await cy.locator('.badge').count()) === 0)
await go(ann, 'Bob')
await say(ann, 'just between us')
await badge(bob, 'Ann').waitFor()
await cy.waitForTimeout(200)
ok('only the other person hears of it', (await cy.locator('.badge').count()) === 0)
await go(bob, 'Ann')
await hears(bob, 'just between us')
const peek = async path => (await cy.request.get(u + '_vein/data', { headers: { 'x-vein-path': path } })).text()
const rooms = await Promise.all(
  ['/dm/1', '/dm/2', '/c/3', '/c/4', '/c/1/t/6', '/c/1/t/7', '/c/1/t/8', '/dm/1/t/7', '/dm/2/t/7', '/dm/2/t/8'].map(peek),
)
ok('and nobody else can get at it', !rooms.some(r => r.includes('between us')))
const out1 = await (await fetch(u + 'c/1')).text()
ok('without an account there is only the door', out1.includes('class="door"') && !out1.includes('are you there'))
const act = await fetch(u + '_vein/act', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ path: '/c/1', msg: '"Send"', value: 'x' }),
})
ok('and nothing to say', act.status === 422, act.status)

// a new channel
await cy.click('[aria-label="Add a channel"]')
await cy.fill('.new input', 'General')
await cy.press('.new input', 'Enter')
await cy.locator('.problem', { hasText: 'There is a channel' }).waitFor()
await cy.fill('.new input', 'Big plans')
await cy.press('.new input', 'Enter')
await cy.locator('h1', { hasText: '# big-plans' }).waitFor()
await ann.locator('aside', { hasText: 'big-plans' }).waitFor()
ok('a new channel opens, and shows for everyone', (await cy.locator('.new').count()) === 0)

// a long channel
const plans = new URL(cy.url()).pathname
for (let i = 1; i <= 130; i++) await cy.request.post(u + '_vein/act', { data: { path: plans, msg: '"Send"', value: 'line ' + i } })
await hears(cy, 'line 130')
const place = p =>
  p
    .locator(ROOM + '.scroll')
    .evaluate(s =>
      Math.round(
        s.scrollHeight -
          s.clientHeight -
          (s.scrollTop <= 0 && getComputedStyle(s).flexDirection === 'column-reverse'
            ? s.scrollHeight - s.clientHeight + s.scrollTop
            : s.scrollTop),
      ),
    )
ok(
  'new messages keep the newest in view',
  Math.abs(await place(cy)) < 2 &&
    (await cy
      .locator(ROOM + '.text')
      .last()
      .isVisible()),
  await place(cy),
)
await go(ann, 'big-plans')
ok('a channel opens at its newest message', Math.abs(await place(ann)) < 2 && (await texts(ann)).length === 100)
const seen = () => ann.locator(ROOM + 'li', { hasText: 'line 60' }).evaluate(l => Math.round(l.getBoundingClientRect().top))
await ann.locator(ROOM + 'li', { hasText: 'line 60' }).scrollIntoViewIfNeeded()
const was = await seen()
await cy.request.post(u + '_vein/act', { data: { path: plans, msg: '"Send"', value: 'line 131' } })
await hears(ann, 'line 131')
ok('someone reading further up is left where they are', Math.abs((await seen()) - was) < 2, [was, await seen()])
await ann.locator(ROOM + '.scroll').evaluate(s => s.scrollTo(0, -1e6))
await ann.locator('.older').click()
await ann.locator('.older').waitFor({ state: 'detached' })
ok('older messages are a click away', (await texts(ann)).length === 131 && (await ann.locator('.older').count()) === 0)

// no connection
await go(ann, 'general')
await ann.route('**/_vein/act', r => r.abort())
await say(ann, 'into the void')
await ann.locator('.problem', { hasText: "wasn't sent" }).waitFor()
ok(
  'a message that could not be sent goes back in the box',
  (await box(ann).inputValue()) === 'into the void' && !(await texts(ann)).includes('into the void'),
  await box(ann).inputValue(),
)
await ann.unroute('**/_vein/act')
await box(ann).press('Enter')
await hears(bob.context().pages()[0], 'just between us')
await go(bob, 'general')
await hears(bob, 'into the void')
ok('and goes out at the next try', (await texts(bob)).filter(t => t === 'into the void').length === 1)
await ann.waitForFunction(() => !document.querySelector('.sending'))

// not sent, and then to another channel and back
await ann.route('**/_vein/act', r => r.abort())
await say(ann, 'not yet out')
await ann.locator('.problem', { hasText: "wasn't sent" }).waitFor()
await ann.unroute('**/_vein/act')
await go(ann, 'random')
ok('it stays out of the box of another channel', (await box(ann).inputValue()) === '')
await go(ann, 'general')
ok(
  'and is still there on the way back',
  (await box(ann).inputValue()) === 'not yet out' && (await ann.locator(ROOM + '.problem').innerText()).includes("wasn't sent"),
)
await box(ann).fill('')

// sent, but the answer is lost
await ann.route('**/_vein/act', async r => {
  if (!r.request().postData().includes('Send')) return r.continue()
  await r.fetch()
  await r.fulfill({ status: 502, body: '' })
})
await say(ann, 'sent without a word back')
await hears(bob, 'sent without a word back')
await ann.waitForFunction(() => !document.querySelector('.sending'))
await ann.waitForTimeout(300)
ok(
  'a message that did arrive does not go back in the box',
  (await box(ann).inputValue()) === '' &&
    !(await ann.locator(ROOM + '.problem').innerText()) &&
    (await texts(ann)).filter(t => t === 'sent without a word back').length === 1,
  await box(ann).inputValue(),
)
await ann.unroute('**/_vein/act')

// the same while the next message is being typed
await ann.route('**/_vein/act', async r => {
  if (!r.request().postData().includes('Send')) return r.continue()
  await r.fetch()
  await Bun.sleep(300)
  await r.fulfill({ status: 502, body: '' })
})
await say(ann, 'the answer took a while')
await box(ann).fill('typing on')
await hears(bob, 'the answer took a while')
await say(bob, 'got it')
await hears(ann, 'got it')
await ann.waitForFunction(() => !document.querySelector('.sending'))
await ann.waitForTimeout(400)
ok('nor while the next one is being typed', (await box(ann).inputValue()) === 'typing on', await box(ann).inputValue())
await ann.unroute('**/_vein/act')

// someone else signs in on the same browser, in another tab
{
  const one = await person('Dee')
  await box(one).fill('for no one else to see')
  await one.waitForTimeout(200)
  const two = await one.context().newPage()
  await two.goto(u + 'c/2')
  await two.waitForFunction('window.ready')
  await two.click('text=Sign out')
  await two.locator('#name').waitFor()
  await enter(two, 'Eli')
  await two.locator('aside', { hasText: 'Eli (you)' }).waitFor()
  await say(bob, 'hello whoever')
  await one.locator('aside', { hasText: 'Eli (you)' }).waitFor()
  ok('what one person typed is not shown to the next', (await box(one).inputValue()) === '', await box(one).inputValue())
  await one.context().close()
}

// two windows of one person
const ann2 = await ann.context().newPage()
ann2.setDefaultTimeout(6000)
ann2.on('pageerror', e => errs.push(e.message))
await ann2.goto(u + 'c/1')
await ann2.waitForFunction('window.ready')
await box(ann2).fill('half typed in the second')
await ann2.waitForTimeout(150)
await box(ann).fill('typed in the first')
await say(bob, 'interrupting')
await hears(ann, 'interrupting')
await hears(ann2, 'interrupting')
ok(
  'two windows each keep what is typed in them',
  (await box(ann2).inputValue()) === 'half typed in the second' && (await box(ann).inputValue()) === 'typed in the first',
)
await box(ann2).fill('half typed in the second!')
await ann2.waitForTimeout(150)
await say(ann, 'hi')
await hears(ann2, 'hi')
ok('and sending from one leaves the other', (await box(ann2).inputValue()) === 'half typed in the second!')
// The server keeps one draft for a person in a room: the one typed last, in whichever window.
await box(ann2).fill('typed last')
await ann2.waitForFunction(() => !document.querySelector('.sending'))
await ann2.waitForTimeout(150)
await say(bob, 'once more')
await hears(ann2, 'once more')
await ann2.reload()
await ann2.waitForFunction('window.ready')
ok('what was typed last is there after a reload', (await box(ann2).inputValue()) === 'typed last', await box(ann2).inputValue())
await box(ann2).fill('')
await go(ann2, 'random')
await go(ann, 'big-plans')
await say(bob, 'for either window')
await badge(ann, 'general').waitFor()
await badge(ann2, 'general').waitFor()
await go(ann, 'general')
await badge(ann2, 'general').waitFor({ state: 'detached' })
ok('what is read in one window is read in the other', true)
await ann2.close()

// a reply to something long gone from the screen
await go(ann, 'random')
await cy.goto(u + plans.slice(1) + '/t/3')
await cy.waitForFunction('window.ready')
await cy.request.post(u + '_vein/act', { data: { path: plans + '/t/3', msg: '"Reply"', value: 'mine' } })
await cy.goto(u + 'c/2')
await cy.waitForFunction('window.ready')
await bob.request.post(u + '_vein/act', { data: { path: plans + '/t/3', msg: '"Reply"', value: 'a late answer' } })
await badge(cy, 'big-plans').waitFor()
await go(cy, 'big-plans')
await cy.locator('.older.fresh', { hasText: 'line 3' }).click()
await hears(cy, 'a late answer', THREAD)
await badge(cy, 'big-plans').waitFor({ state: 'detached' })
ok('a late reply to an old message can be found', (await cy.locator('.older.fresh').count()) === 0)

// a phone
const phone = await person('Dee', 'c/1', { viewport: { width: 390, height: 700 }, hasTouch: true, isMobile: true })
ok('a phone shows the channel alone', !(await phone.locator('aside').isVisible()) && (await box(phone).isVisible()))
await phone.locator('.back').click()
await phone.locator('aside').waitFor()
ok('and the list on a page of its own', !(await box(phone).isVisible()) && phone.url() === u)
await phone.locator('aside li a', { hasText: 'general' }).click()
await box(phone).waitFor()
ok('where the keyboard stays away until it is wanted', (await phone.evaluate(() => document.activeElement.nodeName)) !== 'TEXTAREA')
await phone.goto(u + 'c/1/t/3')
await phone.waitForFunction('window.ready')
await say(bob, 'behind the thread')
await phone.waitForFunction(() => document.title.startsWith('('))
ok('and a message behind an open thread still counts as unread', (await phone.title()) === '(1) #general', await phone.title())
await phone.locator(THREAD + '.back').click()
await phone.waitForFunction(() => !document.title.startsWith('('))
ok('nothing sticks out', await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth))

// going
await cy.locator('aside header button').click()
await cy.waitForSelector('.door')
ok(
  'signing out leaves nothing behind',
  !(await cy.content()).includes('line 1') && (await peek(plans)).includes('"to":null') && !(await peek(plans)).includes('line 1'),
)
ok('no page errors', errs.length === 0, errs)
srv.kill()
await b.close()
console.log(bad ? bad + ' FAILED' : 'all passed')
process.exit(bad ? 1 : 0)

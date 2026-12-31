// The test app (test/probe) in real browsers: what is carried to the next page, keys, focus, who hears of a change, and
// that one visitor never gets what is another's.
import { chromium, devices } from 'playwright'
import { command } from '../tools/blood.mjs'
import { answers, out, port, serve } from './lib.mjs'
import { rmSync } from 'fs'

const cwd = out + '/probe',
  PORT = await port(27863),
  u = `http://127.0.0.1:${PORT}/`
let bad = 0
const ok = (n, c, x = '') => {
  if (!c) bad++
  console.log(c ? 'ok  ' : 'FAIL', n, c ? '' : x)
}
for (const x of ['', '-wal', '-shm']) rmSync(cwd + '/probe.db' + x, { force: true })
const srv = serve([...command('./probeserver'), String(PORT), 'probe.db', 'files'], { cwd })
await answers(srv, u)
const b = await chromium.launch(),
  errs = []
// Each in a browser of its own, with the requests it makes to vein noted.
const open = async (path = '', who = '', more = {}) => {
  const context = await b.newContext(more)
  if (who) await context.addCookies([{ name: 'who', value: who, url: u }])
  const p = await context.newPage()
  p.setDefaultTimeout(6000)
  p.on('pageerror', e => errs.push(e.message))
  p.net = []
  p.on('request', r => {
    const at = new URL(r.url()).pathname
    if (/^\/_vein\/(call|data)$/.test(at)) p.net.push(at.slice(7))
  })
  await p.goto(u + path)
  await p.waitForFunction('window.ready')
  await p.waitForTimeout(100)
  return p
}
const go = async (p, link, title) => {
  await p.locator('nav a', { hasText: link }).click()
  await p.locator('h1', { hasText: title }).waitFor()
  await p.waitForTimeout(50)
}

// moved
const p = await open()
await p.fill('[aria-label=Carried]', 'taken along')
await p.fill('[aria-label=Own]', 'left behind')
await go(p, 'Plain', 'Plain')
await go(p, 'Home', 'Home')
const fields = [await p.inputValue('[aria-label=Carried]'), await p.inputValue('[aria-label=Own]')]
ok('what `moved` takes from a page is still there two pages on, and the rest starts afresh', fields.join() === 'taken along,', fields)

// @keydown.enter
const box = p.locator('[aria-label=Box]'),
  entered = () => p.locator('#entered').innerText()
await box.pressSequentially('one')
await box.press('Shift+Enter')
ok('Enter with Shift is left to the browser', (await box.inputValue()) === 'one\n' && (await entered()) === '0', [
  await box.inputValue(),
  await entered(),
])
await box.press('Enter')
ok('Enter is the app’s, and the browser’s own is stopped', (await box.inputValue()) === 'one\n' && (await entered()) === '1', [
  await box.inputValue(),
  await entered(),
])

// arriving at a page
const at = q =>
  q.evaluate(() => {
    const e = document.activeElement
    return [e.nodeName, e.selectionStart ?? '', e.value?.length ?? ''].join()
  })
await go(p, 'Plain', 'Plain')
ok('a page without a field gives its title the focus', (await at(p)) === 'H1,,', await at(p))
await go(p, 'Write', 'Write')
ok('a field with autofocus wins over the title, with the caret at its end', (await at(p)) === 'TEXTAREA,10,10', await at(p))
const phone = await open('', '', devices['Pixel 7'])
await go(phone, 'Write', 'Write')
ok('a touch screen leaves the field alone', (await at(phone)) === 'H1,,', await at(phone))

// watch and changed
const x = await open('x'),
  x2 = await open('x'),
  y = await open('y')
x.net.length = y.net.length = 0
await fetch(u + 'say', { method: 'POST', body: 'news for x' })
await x.locator('#said', { hasText: 'news for x' }).waitFor()
await y.waitForTimeout(400)
ok('a page that does not watch x hears nothing', y.net.length === 0 && (await y.locator('#said').innerText()) === '', y.net)

// unchanged
x2.net.length = 0
await x.click('text=Peek')
await x2.waitForTimeout(500)
ok('a server function that says it only read sends no other page looking', x2.net.length === 0 && x.net.includes('call'), [x.net, x2.net])
x2.net.length = 0
await x.click('text=Poke')
await x2.waitForTimeout(500)
ok('where one that does not say so does', x2.net.join() === 'data', x2.net)

// one visitor's data
const ann = await open('me', 'ann'),
  bob = await open('me', 'bob')
bob.net.length = 0
await ann.fill('[aria-label=Note]', 'ann-secret')
await ann.click('text=Keep')
await ann.locator('#notes', { hasText: 'ann-secret' }).waitFor()
await bob.fill('[aria-label=Note]', 'bob-secret')
await bob.waitForTimeout(400)
ok('a change to what is one visitor’s tells nobody else', bob.net.length === 0, bob.net)
await bob.click('text=Keep')
await bob.locator('#notes', { hasText: 'bob-secret' }).waitFor()
// Many at once, so that requests overlap: each answer has the asker's own and nothing of the other's.
const peek = async (who, path, headers = {}) => {
  const r = await fetch(u + path, { headers: { cookie: 'who=' + who, ...headers } })
  return { who, kept: r.headers.get('cache-control'), text: await r.text() }
}
const got = await Promise.all(
  Array.from({ length: 40 }, (_, i) => {
    const who = i % 2 ? 'ann' : 'bob'
    return i % 4 < 2 ? peek(who, 'me') : peek(who, '_vein/data', { 'x-vein-path': '/me' })
  }),
)
const wrong = got.filter(g => !g.text.includes(g.who + '-secret') || g.text.includes((g.who === 'ann' ? 'bob' : 'ann') + '-secret'))
ok('one visitor’s page and data never hold another’s', !wrong.length, wrong[0])
ok(
  'and nothing between them may keep it for the next',
  got.every(g => g.kept === 'no-store'),
  got[0].kept,
)

// signing out leaves nothing of the visitor's in the document of any window
const word = 'eve-only-word'
const eve = await open('me', 'eve')
await eve.fill('[aria-label=Note]', word)
await eve.click('text=Keep')
await eve.locator('#notes', { hasText: word }).waitFor()
await eve.fill('[aria-label=Note]', '')
// Both newly loaded, so that each has the word in what it was started with.
const eve2 = await eve.context().newPage()
eve2.setDefaultTimeout(6000)
eve2.on('pageerror', e => errs.push(e.message))
const served = await (await eve2.goto(u + 'me')).text()
await eve.reload()
for (const w of [eve, eve2]) await w.waitForFunction('window.veinAlive')
ok('the server starts the page with the visitor’s data', served.split('id="vein-kept">')[1]?.split('</script>')[0].includes(word), served)
const held = w => w.evaluate(() => ({ text: document.getElementById('vein-kept')?.textContent, all: document.documentElement.outerHTML }))
for (const w of [eve, eve2]) {
  const h = await held(w)
  ok('once read, it is emptied, and its element stays', h.text === '', h.text)
}
// The first goes on to another page of the app, and signs out there: going back must not bring the word with it.
await go(eve, 'Plain', 'Plain')
await eve.evaluate(() => fetch('/out', { method: 'POST' }))
await eve2.locator('h1', { hasText: 'nobody' }).waitFor()
const clear = async (w, when) => {
  const h = await held(w)
  ok(`${when}, the word is nowhere in the document`, h.text === '' && !h.all.includes(word), h.all)
}
await clear(eve, 'after signing out')
await clear(eve2, 'in the other window too')
await eve.goBack()
await eve.locator('h1', { hasText: 'nobody' }).waitFor()
await clear(eve, 'going back')
// Out of the app to a page of its own and back, as the browser does it.
await eve.goto(u + 'hello')
await eve.goBack()
await eve.locator('h1', { hasText: 'nobody' }).waitFor()
await eve.waitForFunction('window.veinAlive')
await clear(eve, 'going back from a page that is not the app’s')
// A browser that kept the whole page shows it again without loading it: this one here does not, so it is told so.
await eve2.waitForTimeout(300)
const asked = eve2
  .waitForRequest(r => new URL(r.url()).pathname === '/_vein/data', { timeout: 6000 })
  .then(
    () => true,
    () => false,
  )
await eve2.evaluate(() => dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })))
ok('a page the browser kept and shows again asks for what is so now', await asked)

// the app's own pages for no such page and for a failure, drawn so that they run in the browser. A page whose loading
// stops the app gets no answer at all: test/mistakes.mjs holds that.
const watched = async path => {
  const p = await (await b.newContext()).newPage()
  p.setDefaultTimeout(6000)
  p.on('pageerror', e => errs.push(e.message))
  p.loads = 0
  p.live = 0
  p.on('request', r => {
    if (r.isNavigationRequest()) p.loads++
    if (new URL(r.url()).pathname === '/_vein/live') p.live++
  })
  await p.goto(u + path)
  await p.waitForFunction('window.veinAlive')
  return p
}
const title = (p, text) => p.locator('h1', { hasText: text }).waitFor()
const say = path => fetch(u + path, { method: 'POST', body: 'there' })

const none = await watched('thing')
await none.waitForTimeout(3000)
ok('a page for no such address is loaded once and stays', none.loads === 1 && (await none.title()) === 'Not found', none.loads)
await say('say')
await title(none, 'Thing')
ok('it turns into the real page when that comes to be, without a load', none.loads === 1 && (await none.title()) === 'Probe', none.loads)
await say('unsay')
await title(none, 'Nothing here')
await none.waitForTimeout(3000)
ok('a page removed elsewhere loads once, and then stays', none.loads === 2 && (await none.title()) === 'Not found', none.loads)
await say('say')
await title(none, 'Thing')
ok('and comes back when the page does', none.loads === 2, none.loads)

const failed = await watched('failing')
await failed.waitForTimeout(3000)
await say('say') // news that other pages hear
await failed.waitForTimeout(500)
ok(
  'the error page for a page that failed is loaded once, and asks for nothing',
  failed.loads === 1 && failed.live === 0 && (await failed.locator('h1').innerText()) === 'Something went wrong',
  [failed.loads, failed.live],
)

ok('no page errors', !errs.length, errs)
await b.close()
srv.kill()
console.log(bad ? `${bad} failed` : 'all passed')
process.exit(bad ? 1 : 0)

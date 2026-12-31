// Numbers in styles, what a template leaves out, and a form sent with scripts off (test/probe, /styles).
import { rmSync } from 'fs'
import { chromium } from 'playwright'
import { command } from '../tools/blood.mjs'
import { answers, out, port, serve } from './lib.mjs'

const cwd = out + '/probe',
  PORT = await port(27891),
  u = `http://127.0.0.1:${PORT}/`
let bad = 0
const ok = (n, c, x = '') => {
  if (!c) bad++
  console.log(c ? 'ok  ' : 'FAIL', n, c ? '' : x)
}
for (const x of ['', '-wal', '-shm']) rmSync(cwd + '/styles.db' + x, { force: true })
const srv = serve([...command('./probeserver'), String(PORT), 'styles.db', 'files'], { cwd })
await answers(srv, u)
const b = await chromium.launch()

const LEFT = 'Vein: left out a value in the `style` attribute of a <p>.'
const styles = p =>
  p.evaluate(() => [...document.querySelectorAll('#app [style]')].filter(e => e.tagName !== 'VEIN-C').map(e => e.getAttribute('style')))
const wanted = n => [
  `width: ${n}%; top: -2.5em; --done: ${n}; color: #336699`,
  'width: ',
  ...[1, 2, 3].map(id => `width: ${n * id}%; left: -${id}px; --done: ${n * id}`),
  `margin-left: ${n}px`,
]

// Scripts off: what the server drew.
const off = await b.newContext({ javaScriptEnabled: false }),
  q = await off.newPage()
await q.goto(u + 'styles')
const drawn = await styles(q)
ok('the server writes numbers and colours in a style', drawn.join('|') === wanted(0).join('|'), drawn)
const sent = await (await fetch(u + 'styles')).text()
ok('the page carries no note of what was left out', !sent.includes('vein-left-out'))

await q.getByLabel('Password').fill('hunter2')
const [request] = await Promise.all([q.waitForRequest(r => r.isNavigationRequest()), q.click('text=Sign in')])
await q.waitForLoadState()
ok('a form sent with scripts off is posted', request.method() === 'POST', request.method())
ok('and nothing typed is in the address', q.url() === u + 'styles' && request.url() === u + 'styles', [q.url(), request.url()])
ok('it gets the page again', (await q.locator('h1').innerText()) === 'Styles' && (await q.locator('#sent').innerText()) === '0')
await off.close()

const p = await b.newPage(),
  errs = [],
  warned = []
p.setDefaultTimeout(6000)
p.on('pageerror', e => errs.push(e.message))
p.on('console', m => {
  if (m.type() === 'error' && !m.text().startsWith('Failed to load resource')) errs.push(m.text())
  if (m.type() === 'warning') warned.push(m.text())
})
await p.goto(u + 'styles')
await p.waitForFunction('window.ready')
ok('the browser draws them the same', (await styles(p)).join('|') === wanted(0).join('|'), await styles(p))
for (let n = 1; n <= 3; n++) await p.click('text=Count')
ok('and changes them with the page: its own, a row’s and a component’s', (await styles(p)).join('|') === wanted(3).join('|'), await styles(p))
const style = await p.locator('#own').evaluate(e => [e.style.getPropertyValue('--done'), e.style.color])
ok('as CSS the browser reads', style.join() === '3,rgb(51, 102, 153)', style)
await p.click('text=Sign in')
await p.locator('#sent', { hasText: '1' }).waitFor()
ok('with scripts on the form is the app’s', p.url() === u + 'styles', p.url())
ok('the console names what was left out, once', warned.length === 1 && warned[0].startsWith(LEFT), warned)
ok('no errors', !errs.length, errs)

await b.close()
srv.kill()
await srv.exited
const said = (await srv.words()).split('\n').filter(l => l.startsWith(LEFT))
ok('the server names it too, once for all its pages', said.length === 1, await srv.words())
console.log(bad ? `${bad} failed` : 'all passed')
process.exit(bad ? 1 : 0)

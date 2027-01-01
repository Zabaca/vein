// Drop-down lists and drawings filled from lists (test/probe, /choices) in a real browser: as the server draws them, as
// they grow and shrink, and after a save. What was chosen stays chosen, and no text becomes markup.
import { chromium } from 'playwright'
import { command } from '../tools/blood.mjs'
import { answers, out, port, serve } from './lib.mjs'
import { rmSync } from 'fs'

const cwd = out + '/probe',
  PORT = await port(27875),
  u = `http://127.0.0.1:${PORT}/`
let bad = 0
const ok = (n, c, x = '') => {
  if (!c) bad++
  console.log(c ? 'ok  ' : 'FAIL', n, c ? '' : x)
}
for (const x of ['', '-wal', '-shm']) rmSync(cwd + '/choices.db' + x, { force: true })
const srv = serve([...command('./probeserver'), String(PORT), 'choices.db', 'files'], { cwd })
await answers(srv, u)
const HOSTILE = '</option></text></title></svg></select><img src=x onerror=window.broke=1><script>window.broke=1</script>'
const say = line => fetch(u + 'say', { method: 'POST', body: line })
await say(HOSTILE)
await say('javascript:window.broke=1')

const b = await chromium.launch(process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {}),
  errs = []

// What the three drop-down lists and the two drawings hold, and whether any text has become markup.
const shown = p =>
  p.evaluate(() => {
    const of = s => [...document.querySelectorAll(s)]
    const svg = 'http://www.w3.org/2000/svg'
    return {
      rows: of('#rows option').map(o => o.textContent),
      plain: of('#plain option').map(o => o.textContent),
      marked: of('#marked option').map(o => o.textContent),
      shapes: of('#shapes > g').map(g => g.querySelector('text').textContent),
      titles: of('#shapes title').map(t => t.textContent),
      dots: of('#dots circle').map(c => c.dataset.id),
      chosen: of('select').map(s => s.selectedOptions[0]?.textContent),
      foreign: of('svg *').every(e => e.namespaceURI === svg),
      markup: of('#app img, #app script, #app animate').length + (window.broke ?? 0),
      links: of('#shapes a')
        .map(a => a.getAttribute('href'))
        .filter(h => /^\s*javascript:/i.test(h)),
    }
  })
// All five have the same, in order: the ids, what has been said and what is typed.
const holds = async (p, ids, said, what, typed = []) => {
  const labels = [...ids.map(i => `Choice ${i}`), ...said, ...typed]
  await p.waitForFunction(n => document.querySelectorAll('#dots circle').length === n, labels.length)
  const s = await shown(p),
    want = JSON.stringify(labels)
  for (const k of ['rows', 'plain', 'marked', 'shapes', 'titles']) ok(`${what}: ${k}`, JSON.stringify(s[k]) === want, s[k])
  ok(`${what}: dots`, s.dots.join() === [...ids, ...said.map((_, i) => 100 + i), ...typed.map(() => 99)].join(), s.dots)
  ok(`${what}: shapes are the drawing's own elements`, s.foreign)
  ok(`${what}: no text is markup`, s.markup === 0 && !s.links.length, [s.markup, s.links])
}
const chosen = async p => (await shown(p)).chosen.join()
const first = [HOSTILE, 'javascript:window.broke=1']

// As the server draws it, before any script.
const bare = await (await b.newContext({ javaScriptEnabled: false })).newPage()
await bare.goto(u + 'choices')
await holds(bare, [10, 11, 12], first, 'from the server')
ok('from the server: the marked one is chosen', (await chosen(bare)) === 'Choice 10,Choice 10,Choice 11', await chosen(bare))

const p = await b.newPage()
p.setDefaultTimeout(6000)
p.on('pageerror', e => errs.push(e.message))
const warned = []
p.on('console', m => {
  if (m.type() === 'error' && !m.text().startsWith('Failed to load resource')) errs.push(m.text())
  if (m.type() === 'warning') warned.push(m.text())
})
await p.goto(u + 'choices')
await p.waitForFunction('window.ready')
await holds(p, [10, 11, 12], first, 'taken over')
ok('HTML with an animate stays out of a drawing, and that is said', warned.some(w => w.includes('inside <svg>')), warned)

const pick = () => Promise.all(['#rows', '#plain', '#marked'].map(s => p.selectOption(s, { label: 'Choice 12' })))
const kept = 'Choice 12,Choice 12,Choice 12'
await pick()
await p.click('text=More')
await holds(p, [7, 8, 9, 10, 11, 12], first, 'grown')
ok('grown: what was chosen is kept', (await chosen(p)) === kept, await chosen(p))

for (let i = 0; i < 4; i++) await p.click('text=Fewer')
await holds(p, [11, 12], first, 'shrunk')
ok('shrunk: what was chosen is kept', (await chosen(p)) === kept, await chosen(p))

await p.click('text=Store')
await holds(p, [11, 12], [...first, 'saved'], 'after a save')
ok('after a save: what was chosen is kept', (await chosen(p)) === kept, await chosen(p))

await p.fill('[aria-label=Typed]', '"><circle onload=window.broke=1>')
await holds(p, [11, 12], [...first, 'saved'], 'typed', ['"><circle onload=window.broke=1>'])
await p.fill('[aria-label=Typed]', '')
await holds(p, [11, 12], [...first, 'saved'], 'typed and taken back')

await p.selectOption('#marked', { label: 'Choice 11' })
await p.click('text=Mark next')
ok('the app marking another one chooses it', (await chosen(p)) === 'Choice 12,Choice 12,Choice 12', await chosen(p))
await p.selectOption('#marked', { label: 'Choice 11' })
await p.click('text=More')
await holds(p, [8, 9, 10, 11, 12], [...first, 'saved'], 'grown again')
ok('a mark that stays does not take the choice back', (await chosen(p)) === 'Choice 12,Choice 12,Choice 11', await chosen(p))

// A chosen one that goes leaves the list as a first visit would have it.
for (let i = 0; i < 5; i++) await p.click('text=Fewer')
await holds(p, [], [...first, 'saved'], 'choices gone')
const after = await chosen(p)
ok('a choice that went gives way to the first', after === [HOSTILE, HOSTILE, HOSTILE].join(), after)

ok('no errors in the page', !errs.length, errs)
await b.close()
srv.kill()
process.exit(bad ? 1 : 0)

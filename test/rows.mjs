// Many random rows, drawn both ways: by the bridge as it is, which sets on a row only the texts and values that differ,
// and by one that gives every drawn row to the browser to parse, as all of the page is. Both must show the same page
// with the same elements kept. The rows are the test app's (test/probe). `bun test/run.mjs` builds what this reads.
import { readFileSync } from 'fs'
import { join } from 'path'
import { chromium } from 'playwright'
import { root } from '../tools/blood.mjs'
import { out } from './lib.mjs'

const bridge = readFileSync(join(root, 'web/bridge.js'), 'utf8')
const swap = (text, from, to) => {
  if (!text.includes(from)) throw Error(`bridge.js no longer has: ${from}`)
  return text.replace(from, to)
}
const files = {
  // The one under test counts the rows it did its own way.
  'bridge.js': swap(
    swap(bridge, 'const row = made.proto.cloneNode(true),', 'window.made++\n  const row = made.proto.cloneNode(true),'),
    'on.vals = vals\n',
    'on.vals = vals\n  window.updated++\n',
  ),
  // The other has the app write every row as `html` does, and parses it.
  'plain.js': swap(bridge, 'app = run(OPEN)\n', "app = run(OPEN, 'html')\n"),
}
const srv = Bun.serve({
  port: 0,
  hostname: '127.0.0.1',
  fetch(q) {
    const p = new URL(q.url).pathname.slice(1)
    if (!p)
      return new Response('<!doctype html><meta charset=utf-8><div id=a></div><div id=b></div>', {
        headers: { 'content-type': 'text/html' },
      })
    if (p === 'probe.wasm') return new Response(Bun.file(out + '/probe/files/probe.wasm'), { headers: { 'content-type': 'application/wasm' } })
    // Anything else is a picture some row asked for.
    return new Response(files[p] ?? '', { headers: { 'content-type': files[p] ? 'text/javascript' : 'image/gif' } })
  },
})
const b = await chromium.launch(),
  p = await b.newPage()
// No row's address leaves this machine.
await p.route(
  url => url.hostname !== '127.0.0.1',
  r => r.abort(),
)
const errs = []
p.on('pageerror', e => errs.push(e.message))
await p.goto(srv.url.href)
const res = await p.evaluate(async () => {
  window.made = window.updated = 0
  const sides = []
  for (const [file, id] of [
    ['/bridge.js', 'a'],
    ['/plain.js', 'b'],
  ]) {
    const root = document.getElementById(id)
    sides.push({ root, app: await (await import(file)).mount(root, '/probe.wasm', { call: async () => ({ ok: null }) }) })
  }
  let seed = 11
  const pick = n => (seed = (seed * 48271) % 2147483647) % n
  const BITS = [
    ...['a', 'B', 'word', ' ', '  ', '\n', '\r\n', '\r', '\t', '\0', '\u00a0', 'é', '✓', '⠿', '🩸', '\uE000'],
    ...['<', '>', '&', '"', "'", '`', '=', '="', "='", '/', '?q=', '#', '//x', '\\', '%'],
    ...['</li>', '</span>', '<b>', '<img src=x onerror=window.broke=1>', '<!--vein.-->', '<!--vein+-->', '<!--vein=0,1-->'],
    ...['&amp;', '&quot;', '&lt;', '&#39;', '&nbsp;', '&am', 'javascript:window.broke=1', 'JaVaScRiPt:', 'data:text/html,x', 'vbscript:x'],
  ]
  const word = () => Array.from({ length: pick(4) }, () => BITS[pick(BITS.length)]).join('')
  const row = id => ({ id, kind: pick(3) ? pick(4) : pick(12), a: word(), b: word(), on: !pick(2) })
  // The page with all that can be seen or read back: elements, attributes, texts, and what is in the fields.
  const shown = n =>
    n.nodeType !== 1
      ? [n.nodeType, n.data]
      : [
          n.nodeName,
          [...n.attributes].map(a => `${a.name}=${a.value}`).sort(),
          n.nodeName === 'INPUT' ? [n.value, n.checked] : n.nodeName === 'TEXTAREA' ? n.value : null,
          [...n.childNodes].filter(c => c.nodeType !== 3 || c.data).map(shown),
        ]
  const items = side => new Map([...side.root.querySelectorAll(':scope > ul > li')].map(e => [e.dataset.vKey, e]))
  let list = [],
    next = 1,
    steps = 0,
    drawn = 0
  const wrong = []
  while (steps < 1500 && !wrong.length) {
    const before = sides.map(items)
    const how = pick(20)
    if (how === 0) list = Array.from({ length: 1 + pick(10) }, () => row(next++))
    else if (how === 1) list.reverse()
    else if (how === 2 && list.length > 1) list.splice(pick(list.length), 1)
    else if (how < 6) list.splice(pick(list.length + 1), 0, row(next++))
    else if (how === 6 && list.length > 1) list.push(...list.splice(pick(list.length), 1))
    else
      for (let i = pick(4); i >= 0 && list.length; i--) {
        const at = pick(list.length),
          fresh = row(list[at].id),
          field = ['a', 'b', 'on', 'kind', null][pick(5)]
        list[at] = field ? { ...list[at], [field]: fresh[field] } : fresh
      }
    if (!list.length) list = [row(next++)]
    drawn += list.length
    // Sometimes the elements are new to the bridge, as those of a page the server drew.
    if (!pick(25)) for (const side of sides) side.root.innerHTML = side.root.innerHTML
    // And now and then a text of the row's own is not what was drawn there.
    if (!pick(25))
      for (const side of sides) {
        side.root.innerHTML = side.root.innerHTML
        for (const link of side.root.querySelectorAll('li > a + a')) link.nextSibling.data = ' changed '
      }
    for (const side of sides) side.app.send('Rows', JSON.stringify(list))
    steps++
    const [a, c] = sides.map(s => JSON.stringify([...s.root.children].map(shown)))
    const kept = sides.map((s, i) => [...items(s)].filter(([k, e]) => before[i].get(k) === e).map(([k]) => k).join())
    const at = [...a].findIndex((x, i) => x !== c[i])
    if (a !== c) wrong.push(['the pages differ', steps, a.slice(Math.max(0, at - 200), at + 100), c.slice(Math.max(0, at - 200), at + 100)])
    if (kept[0] !== kept[1]) wrong.push(['different elements kept', steps, ...kept])
    if (items(sides[0]).size !== list.length) wrong.push(['rows are missing', steps, items(sides[0]).size, list.length])
    for (const link of sides[0].root.querySelectorAll('a[href]'))
      if (/^\s*(javascript|data|vbscript):/i.test(link.getAttribute('href'))) wrong.push(['refused address', link.getAttribute('href')])
    if (window.broke) wrong.push(['a value became markup', steps])
  }
  return { wrong: wrong.slice(0, 3), steps, drawn, made: window.made, updated: window.updated }
})
const good = !res.wrong.length && res.steps === 1500 && res.made > 300 && res.updated > 300 && !errs.length
console.log(good ? 'ok  ' : 'FAIL', 'random rows drawn both ways give the same page', JSON.stringify(res), errs.slice(0, 3).join())
await b.close()
srv.stop(true)
process.exit(good ? 0 : 1)

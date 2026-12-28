// The todo example on its own, without a server. `bun test/run.mjs` builds what this reads.
import { chromium } from 'playwright'
import { out } from './lib.mjs'
const T = { html: 'text/html', css: 'text/css', js: 'text/javascript', wasm: 'application/wasm' }
const srv = Bun.serve({
  port: 0,
  hostname: '127.0.0.1',
  fetch(q) {
    let p = new URL(q.url).pathname.slice(1) || 'index.html'
    if (p === 'blank.html')
      return new Response('<!doctype html><meta charset=utf-8><div id=v></div><div id=r></div>', {
        headers: { 'content-type': 'text/html' },
      })
    return new Response(Bun.file(out + '/static/' + p), { headers: { 'content-type': T[p.split('.').pop()] || 'text/plain' } })
  },
})
const u = srv.url.href,
  b = await chromium.launch(),
  p = await b.newPage({ viewport: { width: 560, height: 620 } })
const errs = []
p.on('pageerror', e => errs.push(e.message))
p.on('console', m => m.type() === 'error' && errs.push(m.text()))
let bad = 0
const ok = (n, c, x = '') => {
  if (!c) bad++
  console.log(c ? 'ok  ' : 'FAIL', n, c ? '' : x)
}
const part = process.argv[2]
const inp = p.locator('form.add input'),
  settle = () => p.waitForTimeout(80)
const order = () => p.locator('li').evaluateAll(l => l.map(x => x.dataset.vKey).join(' '))
const grip = async i => {
  const b = await p.locator('.grip').nth(i).boundingBox()
  return [b.x + b.width / 2, b.y + b.height / 2]
}
if (part === 'basic') {
  await p.goto(u)
  await p.waitForFunction('window.ready')
  ok('opens with four rows', (await p.locator('li').count()) === 4)
  while (await p.locator('li').count()) await p.locator('li .x').first().click()
  const titles = () => p.locator('li span').allTextContents()
  await inp.click()
  for (const t of ['Buy milk', '<b>bold</b> & "quotes" 🩸', 'Call Ana']) {
    await p.keyboard.type(t)
    await p.keyboard.press('Enter')
  }
  ok(
    'typing and Enter add rows; markup shown as text',
    JSON.stringify(await titles()) === JSON.stringify(['Buy milk', '<b>bold</b> & "quotes" 🩸', 'Call Ana']),
    await titles(),
  )
  ok('field cleared and still focused', (await inp.inputValue()) === '' && (await inp.evaluate(e => document.activeElement === e)))
  await p.keyboard.type('helo')
  await p.keyboard.press('ArrowLeft')
  await p.keyboard.type('l')
  ok(
    'caret stays put mid-word',
    (await inp.inputValue()) === 'hello' && (await inp.evaluate(e => e.selectionStart)) === 4,
    await inp.inputValue(),
  )
  await p.evaluate(() => {
    window.rows = [...document.querySelectorAll('li')]
  })
  await p.locator('li .check').nth(1).click()
  ok('click toggles only its row', JSON.stringify(await p.locator('li').evaluateAll(l => l.map(x => x.className))) === '["","done",""]')
  ok('count updates', (await p.locator('footer span').textContent()) === '2 left of 3')
  await p.getByText('Reverse').click()
  ok(
    'reverse keeps the same elements',
    await p.evaluate(() => {
      const n = [...document.querySelectorAll('li')]
      return n[0] === rows[2] && n[1] === rows[1] && n[2] === rows[0]
    }),
  )
  await p.screenshot({ path: out + '/shot.png' })
  await p.locator('li .x').first().click()
  ok(
    'remove drops the right row',
    JSON.stringify(await titles()) === JSON.stringify(['<b>bold</b> & "quotes" 🩸', 'Buy milk']),
    await titles(),
  )
  ok('no page errors', !errs.length, errs)
}
if (part === 'reorder') {
  await p.setViewportSize({ width: 560, height: 900 })
  await p.goto(u)
  await p.waitForFunction('window.ready')
  let [x, y0] = await grip(0),
    [, y2] = await grip(2)
  await p.evaluate(() => {
    window.first = document.querySelector('li')
  })
  await p.mouse.move(x, y0)
  await p.mouse.down()
  await p.mouse.move(x, (y0 + y2) / 2, { steps: 5 })
  await p.mouse.move(x, y2 + 6, { steps: 5 })
  await settle()
  await p.screenshot({ path: out + '/drag.png' })
  ok(
    'row follows the pointer while dragging',
    await p.evaluate(() => first.hasAttribute('data-v-dragging') && first.style.transform !== ''),
  )
  await p.mouse.up()
  await settle()
  ok('mouse: first row dragged to third', (await order()) === '2 3 1 4', await order())
  ok(
    'same element, nothing left behind',
    await p.evaluate(
      () => first === document.querySelectorAll('li')[2] && !first.hasAttribute('style') && !first.hasAttribute('data-v-dragging'),
    ),
  )
  ;[x, y0] = await grip(3)
  ;[, y2] = await grip(0)
  await p.mouse.move(x, y0)
  await p.mouse.down()
  await p.mouse.move(x, y2 - 6)
  await settle()
  await p.mouse.up()
  await settle()
  ok('mouse: one fast jump from last to first', (await order()) === '4 2 3 1', await order())
  await p.locator('.grip').first().focus()
  await p.keyboard.press('ArrowDown')
  await p.keyboard.press('ArrowDown')
  ok(
    'keyboard: moves twice and keeps focus',
    (await order()) === '2 3 4 1' && (await p.evaluate(() => document.activeElement.closest('li')?.dataset.vKey)) === '4',
    await order(),
  )
  await p.keyboard.press('ArrowDown')
  await p.keyboard.press('ArrowDown')
  ok('keyboard: stops at the end', (await order()) === '2 3 1 4', await order())
  await p.evaluate(() => {
    Element.prototype.moveBefore = undefined
    delete Element.prototype.moveBefore
  })
  await p.locator('.grip').first().focus()
  await p.keyboard.press('ArrowDown')
  ok(
    'older browsers: still moves and keeps focus',
    (await order()) === '3 2 1 4' && (await p.evaluate(() => document.activeElement.closest('li')?.dataset.vKey)) === '2',
    await order(),
  )
  {
    const c = await b.newContext({ viewport: { width: 390, height: 800 }, hasTouch: true, isMobile: true }),
      q = await c.newPage()
    q.on('pageerror', e => errs.push(e.message))
    await q.goto(u)
    await q.waitForFunction('window.ready')
    const cdp = await c.newCDPSession(q),
      pt = async i => {
        const b = await q.locator('.grip').nth(i).boundingBox()
        return { x: b.x + b.width / 2, y: b.y + b.height / 2 }
      }
    const a = await pt(0),
      z = await pt(3)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [a] })
    for (let i = 1; i <= 12; i++) {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: a.x, y: a.y + ((z.y + 6 - a.y) * i) / 12 }] })
      await q.waitForTimeout(16)
    }
    await q.waitForTimeout(400)
    ok(
      'touch: a short list does not scroll away',
      await q.evaluate(() => {
        const u = document.querySelector('ul')
        return u.scrollTop === 0 && u.scrollHeight <= u.clientHeight
      }),
    )
    await q.screenshot({ path: out + '/touch.png' })
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await q.waitForTimeout(80)
    const o = await q.locator('li').evaluateAll(l => l.map(x => x.dataset.vKey).join(' '))
    ok('touch: first row dragged to last', o === '2 3 4 1', o)
    await q.evaluate(() => app.send({ Fill: { n: 40 } }))
    const s0 = await pt(0),
      ub = await q.locator('ul').boundingBox()
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [s0] })
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: s0.x, y: ub.y + ub.height - 4 }] })
    await q.waitForTimeout(6000)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await q.waitForTimeout(80)
    const l = await q.locator('li').evaluateAll(l => l.map(x => x.querySelector('span').textContent))
    ok(
      'touch: long list scrolls until the row reaches the end',
      l.length === 40 && l[39] === 'Row 0' && l[0] === 'Row 1',
      l.indexOf('Row 0'),
    )
    ok('phone: nothing overflows', await q.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    await c.close()
  }
}
if (part === 'edit') {
  await p.setViewportSize({ width: 560, height: 900 })
  await p.goto(u)
  await p.waitForFunction('window.ready')
  const name = i => p.locator('.name').nth(i),
    field = p.locator('li input'),
    text = () => p.locator('.name span').allTextContents()
  const h0 = await p
    .locator('li')
    .first()
    .evaluate(e => e.offsetHeight)
  await name(0).click()
  ok(
    'edit: opens focused with the text selected, row keeps its height',
    (await field.evaluate(e => document.activeElement === e && e.selectionEnd === e.value.length && e.selectionStart === 0)) &&
      Math.abs(
        (await p
          .locator('li')
          .first()
          .evaluate(e => e.offsetHeight)) - h0,
      ) <= 1,
    [
      h0,
      await p
        .locator('li')
        .first()
        .evaluate(e => e.offsetHeight),
    ],
  )
  await p.keyboard.type('Buy eggs')
  await p.screenshot({ path: out + '/edit.png' })
  await p.keyboard.press('Enter')
  ok(
    'edit: Enter saves, focus returns to the title',
    (await text())[0] === 'Buy eggs' && (await name(0).evaluate(e => document.activeElement === e)),
    await text(),
  )
  await p.keyboard.press('Enter')
  await p.keyboard.type('zzz')
  await p.keyboard.press('Escape')
  ok(
    'edit: Escape cancels',
    (await text())[0] === 'Buy eggs' && (await field.count()) === 0 && (await name(0).evaluate(e => document.activeElement === e)),
    await text(),
  )
  await name(0).click()
  await p.keyboard.type('Buy <i>ham</i>')
  await p.locator('li').nth(2).locator('.name').click()
  ok(
    'edit: clicking another title saves this one and opens that',
    (await p.locator('li').first().locator('.name span').textContent()) === 'Buy <i>ham</i>' &&
      (await p.locator('li').nth(2).locator('input').count()) === 1,
  )
  await p.keyboard.type('Third')
  await p.locator('.check').nth(2).click()
  ok(
    'edit: ticking the row being edited saves and ticks',
    (await text())[2] === 'Third' && (await p.locator('li').nth(2).getAttribute('class')) === 'done',
    await text(),
  )
  await name(1).click()
  await p.keyboard.type('Second')
  await inp.click()
  ok(
    'edit: leaving for the add box saves and leaves focus there',
    (await text())[1] === 'Second' && (await inp.evaluate(e => document.activeElement === e)),
  )
  await name(1).click()
  await p.keyboard.type('gone')
  await p.locator('.x').nth(1).click()
  ok('edit: removing the row being edited removes it', (await text()).length === 3 && !(await text()).includes('gone'), await text())
  await name(0).click()
  await p.keyboard.type('Dragged')
  {
    const [a, b0] = await grip(0),
      [, c] = await grip(2)
    await p.mouse.move(a, b0)
    await p.mouse.down()
    await p.mouse.move(a, c + 6, { steps: 4 })
    await settle()
    await p.mouse.up()
    await settle()
  }
  ok('edit: dragging the row being edited saves and moves it', (await text())[2] === 'Dragged', await text())
}
if (part === 'random') {
  // Whatever happens to a list, keeping rows must end on the page a full redraw gives, with the same elements.
  await p.goto(u + 'blank.html')
  const res = await p.evaluate(async () => {
    const { mount } = await import('/bridge.js')
    let seed = 7
    const pick = n => (seed = (seed * 48271) % 2147483647) % n
    const root = document.getElementById('v'),
      app = await mount(root, '/todo.wasm', { call: async () => ({ ok: null }) })
    const items = () => [...root.querySelectorAll('li')]
    // The page as text, fields with what is in them. A new field takes the focus, so that is left out.
    const page = () => {
      const copy = root.cloneNode(true),
        fields = root.querySelectorAll('input')
      copy.querySelectorAll('input').forEach((n, i) => n.setAttribute('value', fields[i].value))
      return copy.innerHTML
    }
    const wrong = [],
      seen = new Set()
    let steps = 0
    for (let round = 0; round < 60; round++) {
      app.send('Cancel')
      app.send({ Fill: { n: pick(12) } })
      for (let i = 0; i < 40; i++) {
        const rows = items(),
          any = () => (rows.length ? +rows[pick(rows.length)].dataset.vKey : 0)
        const id = any(),
          before = new Map(rows.map(r => [r.dataset.vKey, r]))
        const all = [
          ['Add', 'n' + i],
          [{ Toggle: { id } }],
          [{ Remove: { id } }],
          ['Reverse'],
          [{ Move: { id } }, String(any())],
          [{ Edit: { id } }],
          ['Retitle', 'e' + i],
          ['Cancel'],
          ['Bump'],
          ['Draft', 'd' + i],
          ['Hide'],
        ]
        const [msg, value] = all[pick(all.length)]
        seen.add(JSON.stringify(msg).replace(/\d+/, ''))
        app.send(msg, value)
        steps++
        const after = items(),
          kept = page()
        if (after.some(r => before.has(r.dataset.vKey) && before.get(r.dataset.vKey) !== r)) wrong.push(['element replaced', round, i, msg])
        if (kept.includes('<!--')) wrong.push(['note left in the page', round, i, msg])
      }
      // Emptying the page below would leave a title being edited, which changes the state.
      app.send('Cancel')
      const kept = page()
      // With its elements gone, the bridge has to ask for every row.
      root.replaceChildren()
      app.send('Draft', 'after' + round)
      const whole = page()
      const same = t => t.replace(/(name="draft"[^>]*value=")[^"]*/, '$1')
      if (same(kept) !== same(whole)) {
        const at = [...kept].findIndex((c, i) => c !== whole[i])
        wrong.push(['differs from a full redraw', round, kept.slice(at - 80, at + 80), whole.slice(at - 80, at + 80)])
      }
    }
    return { wrong: wrong.slice(0, 2), steps, messages: seen.size }
  })
  ok('random changes: same page as a full redraw, same elements', !res.wrong.length && res.steps === 2400 && res.messages === 11, res)
}
if (part === 'bench') {
  // timing
  await p.goto(u + 'blank.html')
  const res = await p.evaluate(async () => {
    const v = await (await import('/bridge.js')).mount(document.getElementById('v'), '/todo.wasm')
    const r = (await import('/react.js')).mountReact(document.getElementById('r'))
    const V = {
      fill: () => v.send({ Fill: { n: 1000 } }),
      bump: () => v.send('Bump'),
      draft: i => v.send('Draft', 'x' + i),
      rev: () => v.send('Reverse'),
    }
    const R = {
      fill: () => r.send(['Fill', 1000]),
      bump: () => r.send(['Bump']),
      draft: i => r.send(['Draft', 'x' + i]),
      rev: () => r.send(['Reverse']),
    }
    const med = a => a.sort((x, y) => x - y)[a.length >> 1],
      out = {}
    const lay = () => document.body.offsetHeight
    for (const op of ['fill', 'bump', 'draft', 'rev']) {
      const t = { v: [], r: [] }
      for (let i = 0; i < 40; i++)
        for (const k of i % 2 ? ['v', 'r'] : ['r', 'v']) {
          const A = k === 'v' ? V : R
          lay()
          const s = performance.now()
          A[op](i)
          lay()
          t[k].push(performance.now() - s)
        }
      out[op] = { vein: +med(t.v.slice(8)).toFixed(2), react: +med(t.r.slice(8)).toFixed(2) }
    }
    const f = e => [...e.querySelectorAll('li')].map(x => x.textContent.replace(/\s+/g, '')).join('|')
    out.same = f(document.getElementById('v')) === f(document.getElementById('r'))
    out.rows = document.querySelectorAll('#v li').length
    return out
  })
  console.log(JSON.stringify(res))
  ok('bench: both apps end on the same 1000 rows', res.same && res.rows === 1000, res)
}
ok('no page errors at the end', !errs.length, errs)
await b.close()
srv.stop(true)
console.log(bad ? bad + ' FAILED' : 'all passed')
process.exit(bad ? 1 : 0)

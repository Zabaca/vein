// Dev mode, on a copy of this repository so the edits it makes stay out of yours.
import { chromium } from 'playwright'
import { root, short } from '../tools/blood.mjs'
import { answers, as, out, port, serve } from './lib.mjs'
import { cpSync, rmSync, mkdirSync, readFileSync, writeFileSync } from 'fs'
const W = out + '/dev',
  PORT = await port(27812),
  u = `http://127.0.0.1:${PORT}/`
rmSync(W, { recursive: true, force: true })
mkdirSync(W, { recursive: true })
for (const d of ['pkg', 'examples', 'test/menubox', 'test/probe', 'web', 'tools', 'workspace.blood', 'package.lock'])
  cpSync(root + '/' + d, W + '/' + d, { recursive: true })
let bad = 0
const ok = (n, c, x = '') => {
  if (!c) bad++
  console.log(c ? 'ok  ' : 'FAIL', n, c ? '' : x)
}
const edit = (f, a, b) => {
    const p = W + '/' + f,
      s = readFileSync(p, 'utf8')
    if (s.split(a).length !== 2) throw Error('edit ' + a)
    writeFileSync(
      p,
      s.replace(a, () => b),
    )
    return performance.now()
  },
  T = 'examples/todo/todo.blood',
  V = 'examples/todoserver/server.blood',
  secs = t => ((performance.now() - t) / 1000).toFixed(1) + ' s',
  // A build after an edit takes longer where the halves take turns, and on GitHub's shared machines.
  wait = short || process.env.CI ? 60000 : 20000
const dev = serve(['bun', 'tools/vein.mjs', 'dev', 'todo', 'todoserver', 'examples/web', '--port', String(PORT)], {
  cwd: W,
  log: out + '/dev.log',
})
const b = await chromium.launch(),
  p = await b.newPage({ viewport: { width: 560, height: 760 } }),
  errs = []
p.setDefaultTimeout(wait)
p.on('pageerror', e => errs.push(e.message))
try {
  await answers(dev, u)
  await p.goto(u)
  const t0 = performance.now()
  // This one covers the first build of both halves, which takes minutes on a small machine.
  await p.waitForFunction('window.ready', null, { timeout: 600_000 })
  ok('opened while building, shows the app when built (' + secs(t0) + ')', (await p.locator('li').count()) === 4)
  const got = await Promise.all(['dev.db', 'dev.db-wal', 'workspace.blood'].map(f => fetch(u + '_vein/files/' + f).then(r => r.status)))
  ok('the database is not among the files it serves', got.join() === '404,404,404', got)
  const box = p.locator('#vein-dev-error'),
    h = p.locator('h1'),
    field = p.locator('form.add input')
  await field.fill('Half typed')
  await field.evaluate(e => e.setSelectionRange(4, 4))
  let t = edit(T, '<h1>Todo, written in Blood</h1>', '<h1>Changed once</h1>')
  await p.waitForSelector('text=Changed once')
  const page = secs(t)
  await p.waitForFunction('window.ready')
  ok(
    'page text: shown ' + page + ' after saving, half-typed text, focus and caret kept',
    (await field.inputValue()) === 'Half typed' && (await field.evaluate(e => document.activeElement === e && e.selectionStart === 4)),
    await field.inputValue(),
  )
  await p.keyboard.type('!')
  await p.keyboard.press('Enter')
  await p.waitForTimeout(200)
  ok(
    'that text is really in the app: Enter adds it',
    (await p.locator('.name span').allTextContents()).includes('Half! typed'),
    await p.locator('.name span').allTextContents(),
  )
  await p.evaluate(() => {
    window.same = 1
  })
  t = performance.now()
  writeFileSync(W + '/examples/web/app.css', readFileSync(W + '/examples/web/app.css', 'utf8') + '\nh1{letter-spacing:7px}')
  await p.waitForFunction(() => getComputedStyle(document.querySelector('h1')).letterSpacing === '7px')
  ok('styles: shown ' + secs(t) + ' after saving, without a reload', await p.evaluate(() => window.same === 1))
  t = edit(T, '<h1>Changed once</h1>', '<h1>${m.nope}</h1>')
  await box.waitFor()
  ok(
    'mistake: shown ' + secs(t) + ' after saving, once, with its place',
    /no `nope` field/.test(await box.textContent()) &&
      /todo\.blood:\d+/.test(await box.textContent()) &&
      (await box.textContent()).split('no `nope` field').length === 2,
    await box.textContent(),
  )
  await p.screenshot({ path: out + '/dev-error.png' })
  await p.locator('.check').first().click()
  await p.waitForTimeout(200)
  ok(
    'mistake: the last working version still runs and saves',
    (await (await fetch(u)).text()).includes('class="done"') && (await p.evaluate(() => window.same === 1)),
  )
  let failed = 0,
    asked = 0,
    stop = false
  const hammer = (async () => {
    while (!stop) {
      asked++
      try {
        const r = await fetch(u)
        if (r.status !== 200) failed++
        await r.text()
      } catch {
        failed++
      }
      await Bun.sleep(5)
    }
  })()
  t = edit(T, '<h1>${m.nope}</h1>', '<h1>Fixed</h1>')
  await p.waitForSelector('text=Fixed')
  ok('fixed: message gone, new version shown after ' + secs(t), (await box.count()) === 0)
  await p.waitForFunction('window.ready')
  t = edit(V, 'visit.redirect(path)', 'visit.redirect("/?server=new")')
  for (;;) {
    const r = await fetch(u + 'todo/1/', { redirect: 'manual' })
    if (r.headers.get('location') === '/?server=new') break
    if (performance.now() - t > wait) throw Error('server change never arrived')
    await Bun.sleep(20)
  }
  ok('server only: live ' + secs(t) + ' after saving', true)
  stop = true
  await hammer
  ok('no request failed while versions were swapped (' + asked + ' sent)', !failed, failed)
  await p.waitForTimeout(300)
  await p.waitForFunction('window.ready')
  await p.evaluate(() => {
    window.same = 1
  })
  // Once it is built: before that there is nothing to see, and the next edit's build would wait behind this one's.
  const builds = () => readFileSync(out + '/dev.log', 'utf8').split('ready in ').length,
    before = builds()
  t = edit(T, '/// Every page and its address.', '/// Every page and its address!')
  while (builds() === before) {
    if (performance.now() - t > wait) throw Error('the comment was never built')
    await Bun.sleep(100)
  }
  await Bun.sleep(500)
  ok('a comment changes nothing on the page', await p.evaluate(() => window.same === 1))
  edit(V, '            prepare()?\n', '            assert false\n            prepare()?\n')
  await box.waitFor()
  ok(
    'a server that fails to start: says so, old one stays',
    /did not start/.test(await box.textContent()) && (await fetch(u)).status === 200,
    await box.textContent(),
  )
  edit(V, '            assert false\n', '')
  await box.waitFor({ state: 'detached' })
  await p.locator('.open').first().click()
  await p.waitForSelector('textarea')
  edit(T, '‹ All todos', '‹ Every todo')
  await p.waitForSelector('text=Every todo')
  ok('stays on the page you were on', await p.evaluate(() => location.pathname.startsWith('/todo/')))
  // A mistake while the app runs ends it. Dev mode says where, and starts it again at the next change of a file.
  const running = () => Bun.spawnSync(['pgrep', '-f', W + '/dev-out/server']).stdout.toString().trim().split('\n').filter(Boolean).length,
    built = builds()
  t = edit(V, '        match at {\n            "GET /todos.csv"', '        if at == "GET /stop" { assert false }\n        match at {\n            "GET /todos.csv"')
  while (builds() === built) {
    if (performance.now() - t > wait) throw Error('the route was never built')
    await Bun.sleep(100)
  }
  // The one before is given a second to finish.
  await Bun.sleep(1500)
  await fetch(u + 'stop').catch(() => {})
  await box.waitFor()
  const said = await box.textContent()
  ok(
    'a mistake while it runs: says that the app stopped, with the file and line, and nothing is left of it',
    /The app stopped: blood trap: .*server\.blood:\d+/.test(said) && running() === 0,
    [said, running()],
  )
  ok('and answers meanwhile', (await fetch(u, { signal: AbortSignal.timeout(2000) })).status === 503)
  writeFileSync(W + '/examples/web/app.css', readFileSync(W + '/examples/web/app.css', 'utf8') + '\nh1{word-spacing:3px}')
  await box.waitFor({ state: 'detached' })
  await p.waitForFunction('window.ready')
  ok('the next change of a file starts it again', (await fetch(u)).status === 200 && running() === 1, running())
  ok('no page errors', !errs.length, errs)
} catch (e) {
  bad++
  console.log('FAIL', e.message)
}
{
  const q = await b.newPage()
  await q.goto(u)
  await q.waitForFunction('window.ready')
  await p.goto(u)
  await p.waitForFunction('window.ready')
  await p.locator('form.add input').fill('Seen on both')
  await p.keyboard.press('Enter')
  ok(
    'a change shows on another page here too',
    await q.waitForSelector('text=Seen on both').then(
      () => true,
      () => false,
    ),
  )
}
const names = [await as('evil.example', u), await as('evil.example', u + '_dev/events'), await as('localhost:' + PORT, u)]
if (names.join() === '421,421,200') console.log('ok   answers only to its own name')
else {
  bad++
  console.log('FAIL answers only to its own name', names)
}
await b.close()
dev.kill()
await dev.exited
await Bun.sleep(1200)
const left = Bun.spawnSync(['pgrep', '-f', W + '/dev-out/server']).stdout.toString()
if (left) {
  bad++
  console.log('FAIL servers left running', left)
}
console.log(bad ? bad + ' FAILED' : 'all passed')
process.exit(bad ? 1 : 0)

// An app of its own, outside this repository: made with `vein new`, built, opened, tested with `vein test`, changed
// under `vein dev`, and refused when it names another Vein. Vein is installed from a Git repository made of the files here, the way
// `bunx github:...` installs it, and everything is deleted afterwards. It builds what it needs itself. `vein test` is run
// only where it has something to build: which tests are picked and what is said of them are tried on the app already built.
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { dirname, join } from 'path'
import { chromium } from 'playwright'
import { command, root, short } from '../tools/blood.mjs'
import { runTests } from '../tools/tests.mjs'
import { answers, out, port, serve } from './lib.mjs'

const tmp = mkdtempSync(join(tmpdir(), 'vein-new-')),
  vein = join(tmp, 'vein'),
  home = join(tmp, 'empty'),
  app = join(home, 'my-app'),
  PORT = await port(27813),
  DEV = await port(27814),
  REFUSED = await port(27815),
  // The Blood packages of a repository on this disk are taken only when asked for.
  env = { ...process.env, VEIN_REPO: `file://${vein}`, BLOOD_PKG_ALLOW_LOCAL: '1' }
// The app's own tests look for their browser where this check does.
env.CHROMIUM ||= process.env.TR_CHROMIUM ?? ''
mkdirSync(out, { recursive: true })
mkdirSync(home, { recursive: true })

let bad = 0
const ok = (n, c, x = '') => {
  if (!c) bad++
  console.log(c ? 'ok  ' : 'FAIL', n, c ? '' : x)
}
async function run(args, cwd, more = {}) {
  const p = Bun.spawn(args, { cwd, env: { ...env, ...more }, stdout: 'pipe', stderr: 'pipe' })
  const text = (await new Response(p.stdout).text()) + (await new Response(p.stderr).text())
  return { code: await p.exited, text }
}
const must = async (args, cwd) => {
  const r = await run(args, cwd)
  if (r.code) throw Error(`${args.join(' ')}\n${r.text}`)
  return r.text
}
// The tests of the app as `vein test` last built it, without another build.
async function runBuilt({ only, ...more } = {}) {
  const built = join(app, 'test-out'),
    decoder = new TextDecoder()
  let text = ''
  const code = await runTests(app, {
    only,
    env: { ...env, VEIN_TEST_SERVER: join(built, 'server'), VEIN_TEST_FILES: join(built, 'files'), ...more },
    out: { write: d => (text += typeof d === 'string' ? d : decoder.decode(d, { stream: true })) },
  })
  return { code, text }
}
const started = []
let b
try {
  // Vein as it is here, committed or not.
  const listed = await must(['git', 'ls-files', '-co', '--exclude-standard'], root)
  for (const f of listed.split('\n').filter(f => f && existsSync(join(root, f)))) {
    mkdirSync(dirname(join(vein, f)), { recursive: true })
    cpSync(join(root, f), join(vein, f))
  }
  const git = (...args) => must(['git', '-c', 'user.name=check', '-c', 'user.email=check@localhost', ...args], vein)
  await git('init', '-q')
  await git('add', '-A')
  await git('commit', '-q', '-m', 'Vein')
  const commit = (await git('rev-parse', 'HEAD')).trim()

  // As `bunx github:...` does it: installed on its own, and run from an empty folder. (Bun's bunx takes a GitHub address
  // but not one on this disk.)
  const tool = join(tmp, 'tool')
  mkdirSync(tool)
  writeFileSync(join(tool, 'package.json'), '{"private":true}')
  await must(['bun', 'add', `git+file://${vein}#${commit}`], tool)
  await must([join(tool, 'node_modules/.bin/vein'), 'new', 'my-app'], home)
  ok(
    'vein new: the page, the server and Vein are named at one commit',
    readFileSync(join(app, 'package.json'), 'utf8').includes(`#${commit}`) &&
      ['app', 'server'].every(p => readFileSync(join(app, p, 'package.blood'), 'utf8').includes(`rev: "${commit}"`)),
  )
  await must(['bun', 'install'], app)

  const none = await run(['bun', 'run', 'build'], app, { BLOOD: join(tmp, 'no-blood'), BLOOD_CC: '/bin/false', WASI_SDK: '' })
  ok(
    'without its compilers it says what is missing and how to get it, and builds nothing',
    none.code !== 0 &&
      /No Blood compiler[^]*releases\/tag/.test(none.text) &&
      /No C compiler[^]*wasi-sdk/.test(none.text) &&
      !existsSync(join(app, 'dist')),
    none.text,
  )

  // A file of the app's own by the same name doesn't stand in for Vein's.
  writeFileSync(join(app, 'web/bridge.js'), 'throw Error("not Vein\'s")\n')
  await must(['bun', 'run', 'build'], app)
  ok(
    'vein build: Vein’s own browser file is in dist/',
    readFileSync(join(app, 'dist/files/bridge.js'), 'utf8') === readFileSync(join(root, 'web/bridge.js'), 'utf8'),
  )
  started.push(serve([...command(join(app, 'dist/server')), String(PORT), 'dist/app.db', 'dist/files'], { cwd: app }))
  await answers(started.at(-1), `http://127.0.0.1:${PORT}/`, 10_000)
  b = await chromium.launch()
  const p = await b.newPage({ viewport: { width: 640, height: 360 } }),
    errs = [],
    // The first build of both halves takes minutes on a small machine, one after an edit some seconds.
    wait = short || process.env.CI ? 120_000 : 40_000
  p.setDefaultTimeout(wait)
  p.on('pageerror', e => errs.push(e.message))
  await p.goto(`http://127.0.0.1:${PORT}/`)
  await p.waitForFunction('window.ready')
  await p.click('button')
  await p.click('button')
  ok(
    'the built app opens, and its button works in the browser',
    (await p.textContent('button')) === 'Pressed 2 times',
    await p.textContent('button'),
  )
  await p.screenshot({ path: join(out, 'new-built.png') })

  // What a first visit downloads, in bytes of body: asked for compressed, and not.
  const load = async accept => {
    const sizes = {}
    for (const path of ['', '_vein/files/app.css', '_vein/files/start.js', '_vein/files/bridge.js', '_vein/files/app.wasm']) {
      const r = await fetch(`http://127.0.0.1:${PORT}/${path}`, { headers: { 'accept-encoding': accept }, decompress: false })
      sizes[path || 'page'] = (await r.arrayBuffer()).byteLength
    }
    return { ...sizes, all: Object.values(sizes).reduce((a, n) => a + n) }
  }
  const plain = await load('identity'),
    br = await load('gzip, deflate, br'),
    gzip = await load('gzip')
  console.log('     first load, in bytes:', JSON.stringify({ plain, br, gzip }))
  ok('vein build: a first visit is sent compressed, less than a third of the size', br.all < plain.all / 3, br)

  const first = await run(['bun', 'run', 'test'], app)
  ok('vein test: the app’s own browser test passes as made', first.code === 0 && /\b1 pass\b/.test(first.text), first.text)
  const again = await runBuilt()
  ok('vein test: the app’s own browser test passes a second time', again.code === 0 && /\b1 pass\b/.test(again.text), again.text)
  // A second test, to be picked by name and by `test.only`. It would fail, so running it shows.
  const extra = join(app, 'test/extra.test.mjs'),
    written = only =>
      `import { expect, test } from 'vein/test'\n` +
      `test${only}('the heading waits to be seen', async ({ visit }) => {\n` +
      `  const page = await visit('/')\n  await expect(page.locator('h1')).toBeVisible()\n})\n`
  writeFileSync(extra, written(''))
  const named = await runBuilt({ only: 'heading waits' })
  ok(
    'vein test --only: runs the test with those words and says how many it left out',
    named.code === 0 && /\b1 pass\b/.test(named.text) && named.text.includes('left out 1 test '),
    named.text,
  )
  const nothing = await runBuilt({ only: 'no such words' })
  ok('vein test --only: none found is a failure', nothing.code !== 0 && nothing.text.includes('No test has "no such words"'), nothing.text)
  writeFileSync(extra, written('.only'))
  // Bun refuses `.only` where CI is set.
  const alone = await runBuilt({ CI: 'false' })
  ok(
    'vein test: test.only runs that one alone',
    alone.code === 0 && /\b1 pass\b/.test(alone.text) && !/\b2 pass\b/.test(alone.text),
    alone.text,
  )
  // Left in for the run below, which picks the other by name: the command has to pass `--only` on.
  writeFileSync(extra, written(''))

  const server = join(app, 'server/server.blood'),
    served = readFileSync(server, 'utf8')
  if (!served.includes('SET n = n + 1')) throw Error('the starter’s server has changed')
  writeFileSync(server, served.replace('SET n = n + 1', 'SET n = n'))
  const red = await run(['bun', 'run', 'test', '--only', 'second visitor'], app)
  ok('vein test --only: the command passes the words on', red.text.includes('left out 1 test '), red.text)
  ok('vein test: a server that doesn’t save the press turns it red', red.code !== 0 && red.text.includes('Pressed 1 times'), red.text)
  writeFileSync(server, served)
  rmSync(extra)
  const blind = await run(['bun', 'run', 'test'], app, { CHROMIUM: join(tmp, 'no-browser') })
  ok(
    'vein test: without a browser it says in one line what to install',
    blind.code !== 0 && blind.text.split('\n').some(l => l.startsWith('No browser') && l.includes('playwright install chromium')),
    blind.text,
  )

  started.push(serve(['bun', 'run', 'dev', '--port', String(DEV)], { cwd: app, env, log: join(out, 'new.log') }))
  await answers(started.at(-1), `http://127.0.0.1:${DEV}/`, 10_000)
  await p.goto(`http://127.0.0.1:${DEV}/`)
  await p.waitForFunction('window.ready', null, { timeout: 600_000 })
  const page = join(app, 'app/app.blood'),
    source = readFileSync(page, 'utf8')
  writeFileSync(page, source.replace('Hello from my-app', 'Changed while running'))
  await p.waitForSelector('text=Changed while running')
  await p.waitForFunction('window.ready')
  ok('vein dev: a saved change to the page shows', true)
  await p.screenshot({ path: join(out, 'new-changed.png') })
  writeFileSync(page, source.replace('Hello from my-app', '${m.nope}'))
  await p.locator('#vein-dev-error').waitFor()
  ok('a mistake is shown and the last working version stays', (await p.textContent('h1')) === 'Changed while running')
  await p.screenshot({ path: join(out, 'new-mistake.png') })
  const box = p.locator('#vein-dev-error'),
    says = async text => {
      await box.filter({ hasText: text }).waitFor()
      return box.textContent()
    },
    lineOf = (text, needle) => text.slice(0, text.indexOf(needle)).split('\n').length,
    misspelled = source.replace('@click=', '@dblclick=')
  writeFileSync(page, misspelled)
  const unknown = await says('no event `@dblclick`')
  ok(
    'vein dev: an event Vein hasn’t is shown at its line, and the last working version stays',
    unknown.includes(`app/app.blood:${lineOf(misspelled, '@dblclick')}:`) && (await p.textContent('h1')) === 'Changed while running',
    unknown,
  )
  await p.screenshot({ path: join(out, 'new-event.png') })
  const refused = await run(['bun', 'run', 'build'], app)
  ok('vein build: an event Vein hasn’t is refused', refused.code !== 0 && refused.text.includes('no event `@dblclick`'), refused.text)
  const wrongType = source.replace('Hello from my-app', '${m}')
  writeFileSync(page, wrongType)
  const typed = await says('vein.Hole')
  ok(
    'vein dev: a wrong type in a hole is given the hole’s own line too',
    typed.includes(`the hole of that type is at app/app.blood:${lineOf(wrongType, '${m}')}:`),
    typed,
  )
  writeFileSync(page, source)
  ok('no page errors', !errs.length, errs)

  const other = '0'.repeat(40),
    manifest = join(app, 'server/package.blood')
  writeFileSync(manifest, readFileSync(manifest, 'utf8').replaceAll(commit, other))
  for (const script of ['build', 'dev']) {
    const r = await run(['bun', 'run', script, ...(script === 'dev' ? ['--port', String(REFUSED)] : [])], app)
    ok(
      `vein ${script}: an app that names another Vein is refused`,
      r.code !== 0 && r.text.includes('Two versions of Vein') && r.text.includes(other.slice(0, 12)),
      r.text,
    )
  }
} catch (e) {
  bad++
  console.log('FAIL', e.message)
} finally {
  await b?.close()
  for (const p of started) p.kill()
  await Promise.all(started.map(p => p.exited))
  await Bun.sleep(1200)
  rmSync(tmp, { recursive: true, force: true })
}
console.log(bad ? bad + ' FAILED' : 'all passed')
process.exit(bad ? 1 : 0)

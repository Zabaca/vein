// What an app's browser tests are written with. `vein test` builds the app and runs the files in `test/`.
//
//     import { test } from 'vein/test'
//
//     test('a press shows to a second visitor', async ({ visit }) => {
//       const one = await visit('/'),
//         two = await visit('/')
//       await one.click('button')
//       await two.see('text=Pressed 1 times')
//     })
//
// Each test has a server of its own, on a free port, with a database that starts empty. `visit(path)` is a visitor of
// its own (another `visit` shares no cookies with it) on that page, once the page is alive: a Playwright page, with
// `see(selector)` to wait for something to appear. `visit` takes Playwright's options for the browser as a second
// argument, and `url` is where the server is, for `fetch`.
//
// `expect` is Bun's, and given a locator or a page it also has Playwright's waiting checks (`expect.mjs` has them).
import { test as bun } from 'bun:test'
import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { command } from './blood.mjs'
import { browser } from './browser.mjs'
import { expect, pending } from './expect.mjs'

export { expect }

const freePort = () => {
  const s = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Response() }),
    n = s.port
  s.stop(true)
  return n
}

async function start() {
  const server = process.env.VEIN_TEST_SERVER,
    files = process.env.VEIN_TEST_FILES
  if (!server) throw Error('Run these with `vein test` (`bun run test`), which builds the app first.')
  const data = mkdtempSync(join(tmpdir(), 'vein-test-')),
    port = freePort(),
    p = Bun.spawn([...command(server), String(port), 'test.db', files], { cwd: data, stdout: 'pipe', stderr: 'pipe' })
  let said = ''
  const keep = async stream => {
    const text = new TextDecoder()
    for await (const d of stream) said += text.decode(d, { stream: true })
  }
  const all = Promise.all([keep(p.stdout), keep(p.stderr)])
  const kill = () => p.kill()
  process.on('exit', kill)
  const app = {
    url: `http://127.0.0.1:${port}`,
    said: () => said.replace(/^listening on .*\n/gm, '').trim(),
    async stop() {
      process.off('exit', kill)
      p.kill()
      await p.exited
      await Promise.race([all, Bun.sleep(500)])
      rmSync(data, { recursive: true, force: true })
    },
  }
  for (const end = Date.now() + 10_000; Date.now() < end && p.exitCode === null && !p.signalCode; await Bun.sleep(25))
    try {
      await fetch(app.url + '/_vein/ready', { signal: AbortSignal.timeout(1000) })
      return app
    } catch {}
  await app.stop()
  throw Error(`The app's server did not start. It said:\n${said || '(nothing)'}`)
}

async function one(body) {
  const app = await start(),
    errors = []
  let b
  try {
    b = await browser()
    const visit = async (path = '/', options) => {
      const page = await (await b.newContext(options)).newPage()
      // Shorter than the test's own time, so that what was waited for is named.
      page.setDefaultTimeout(10_000)
      page.on('pageerror', e => errors.push(e.message))
      // One that stopped the app's program: the page goes on after it, and only says so.
      page.on('console', m => m.type() === 'error' && m.text().startsWith('Vein: a mistake stopped') && errors.push(m.text()))
      page.see = what => page.locator(what).first().waitFor()
      await page.goto(new URL(path, app.url).href)
      // A page with state has a script that takes it over, and is not alive before it has.
      if (await page.locator('#vein-kept').count()) await page.waitForFunction('window.veinAlive')
      return page
    }
    await body({ visit, url: app.url })
    // A check without `await` still has to hold.
    await Promise.all(pending)
    if (errors.length) throw Error(`A page had an error:\n${errors.join('\n')}`)
  } catch (e) {
    // Before the server is stopped, so that what it is still saying gets here.
    await Bun.sleep(100)
    const words = app.said()
    if (words) console.error(`The app's server said:\n${words}`)
    if (errors.length) console.error(`A page had an error:\n${errors.join('\n')}`)
    throw e
  } finally {
    // Those of a test that failed are not the next one's, also when they fail later.
    for (const check of pending) check.catch(() => {})
    pending.clear()
    await b?.close()
    await app.stop()
  }
}

/** A test of the app in a browser. `ms` is how long it may take. */
export const test = (name, body, ms = 60_000) => bun(name, () => one(body), ms)
test.only = (name, body, ms = 60_000) => bun.only(name, () => one(body), ms)
test.skip = (name, body) => bun.skip(name, () => one(body))

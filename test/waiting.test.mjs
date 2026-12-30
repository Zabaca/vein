// The waiting checks of `vein/test` on a page of their own, and how `vein test` picks which tests run. Needs a browser
// and no build: `bun test ./test/waiting.test.mjs`.
import { afterAll, beforeAll, describe, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { chromium } from 'playwright'
import { expect } from '../tools/test.mjs'
import { runTests } from '../tools/tests.mjs'
import './lib.mjs'

const HTML = `<title>Things to  do</title>
<h1>
  Hello   <b>you</b>
</h1>
<p id="gone" style="display:none">unseen</p>
<ul><li>one</li><li>two</li></ul>
<input id="name" value="Ada"><input id="other"><div id="box">box</div>`

// What a check that should fail says.
const failure = async check => {
  try {
    // A check that needn't wait throws at once, so it is called in here.
    await check()
  } catch (e) {
    return Bun.stripANSI(e.message)
  }
  throw Error('it passed')
}
const soon = { timeout: 100 }

describe('expect of vein/test', () => {
  let browser, page
  const at = s => page.locator(s)
  beforeAll(async () => {
    browser = await chromium.launch()
    page = await browser.newPage()
    await page.route('http://app.test/**', r => r.fulfill({ contentType: 'text/html', body: HTML }))
  })
  afterAll(() => browser?.close())
  const open = () => page.goto('http://app.test/list?n=1')

  test('each holds for what is there', async () => {
    await open()
    await at('#name').focus()
    await expect(at('h1')).toBeVisible()
    await expect(at('#gone')).toBeHidden()
    await expect(at('#never')).toBeHidden()
    await expect(at('#never')).not.toBeVisible()
    await expect(at('h1')).toHaveText('Hello you')
    await expect(at('h1')).not.toHaveText('Hello')
    await expect(at('h1')).toContainText('lo y')
    await expect(at('h1')).toHaveText(/Hello/)
    await expect(at('li')).toHaveText(['one', 'two'])
    await expect(at('li')).toContainText(['tw'])
    await expect(at('#name')).toHaveValue('Ada')
    await expect(at('#name')).not.toHaveValue('Bo')
    await expect(at('li')).toHaveCount(2)
    await expect(at('li')).not.toHaveCount(3)
    await expect(at('#name')).toBeFocused()
    await expect(at('#other')).not.toBeFocused()
    await expect(page).toHaveURL('/list?n=1')
    await expect(page).toHaveURL(/list/)
    await expect(page).not.toHaveURL('/')
    await expect(page).toHaveTitle('Things to do')
    await expect(page).not.toHaveTitle('Other')
  })

  test('each waits for the page to get there', async () => {
    await open()
    await page.evaluate(() =>
      setTimeout(() => {
        document.querySelector('h1').textContent = 'Later'
        document.querySelector('ul').append(document.createElement('li'))
        document.querySelector('#gone').style.display = ''
        document.querySelector('#name').value = 'Grace'
        document.querySelector('#other').focus()
        document.title = 'Done'
        history.pushState(null, '', '/done')
      }, 300),
    )
    await Promise.all([
      expect(at('h1')).toHaveText('Later'),
      expect(at('li')).toHaveCount(3),
      expect(at('#gone')).toBeVisible(),
      expect(at('#name')).toHaveValue('Grace'),
      expect(at('#other')).toBeFocused(),
      expect(page).toHaveTitle('Done'),
      expect(page).toHaveURL('/done'),
    ])
  })

  test('one that fails says what was there instead', async () => {
    await open()
    expect(await failure(() => expect(at('h1')).toHaveText('Bye', soon))).toBe(
      `expect(locator('h1')).toHaveText("Bye")\nAfter 100 ms the text was "Hello you".`,
    )
    const cases = [
      [() => expect(at('h1')).not.toBeVisible(soon), '.not.toBeVisible()', 'it was visible'],
      [() => expect(at('#gone')).toBeVisible(soon), 'toBeVisible()', 'it was there, but not visible'],
      [() => expect(at('h1')).toBeHidden(soon), 'toBeHidden()', 'it was visible'],
      [() => expect(at('#never')).toContainText('x', soon), 'toContainText("x")', 'there was no such element'],
      // With `.not` too: an element that isn't there has no text to differ.
      [() => expect(at('#never')).not.toHaveText('x', soon), '.not.toHaveText("x")', 'there was no such element'],
      [() => expect(at('li')).toHaveText('one', soon), 'toHaveText("one")', '2 elements matched'],
      [() => expect(at('li')).toHaveText(['one'], soon), 'toHaveText(["one"])', 'the texts were ["one","two"]'],
      [() => expect(at('#name')).toHaveValue('Bo', soon), 'toHaveValue("Bo")', 'the value was "Ada"'],
      [() => expect(at('#box')).toHaveValue('Bo', soon), 'toHaveValue("Bo")', 'it was a <div>, which has no value'],
      [() => expect(at('li')).toHaveCount(5, soon), 'toHaveCount(5)', 'there were 2'],
      [() => expect(at('#name')).toBeFocused(soon), 'toBeFocused()', 'the focus was on nothing'],
      [() => expect(page).toHaveURL('/other', soon), 'toHaveURL("/other")', 'the address was "http://app.test/list?n=1"'],
      [() => expect(page).toHaveTitle(/Other/, soon), 'toHaveTitle(/Other/)', 'the title was "Things to do"'],
    ]
    for (const [check, what, saw] of cases) {
      const said = await failure(check)
      expect(said).toContain(what)
      expect(said).toContain(saw)
    }
  })

  test('each answers at once when the page is right already', async () => {
    await open()
    await at('#name').focus()
    // The first look at a new page brings Playwright's own script into it, which is not the check's time.
    await at('h1').isVisible()
    const cases = {
      toBeVisible: () => expect(at('h1')).toBeVisible(),
      '.not.toBeVisible': () => expect(at('#gone')).not.toBeVisible(),
      toBeHidden: () => expect(at('#gone')).toBeHidden(),
      '.not.toBeHidden': () => expect(at('h1')).not.toBeHidden(),
      toHaveText: () => expect(at('h1')).toHaveText('Hello you'),
      '.not.toHaveText': () => expect(at('h1')).not.toHaveText('Bye'),
      toContainText: () => expect(at('h1')).toContainText('you'),
      '.not.toContainText': () => expect(at('h1')).not.toContainText('Bye'),
      toHaveValue: () => expect(at('#name')).toHaveValue('Ada'),
      '.not.toHaveValue': () => expect(at('#name')).not.toHaveValue('Bo'),
      toHaveCount: () => expect(at('li')).toHaveCount(2),
      '.not.toHaveCount': () => expect(at('li')).not.toHaveCount(3),
      toBeFocused: () => expect(at('#name')).toBeFocused(),
      '.not.toBeFocused': () => expect(at('#other')).not.toBeFocused(),
      toHaveURL: () => expect(page).toHaveURL('/list?n=1'),
      '.not.toHaveURL': () => expect(page).not.toHaveURL('/'),
      toHaveTitle: () => expect(page).toHaveTitle('Things to do'),
      '.not.toHaveTitle': () => expect(page).not.toHaveTitle('Other'),
    }
    for (const [name, check] of Object.entries(cases)) {
      // The best of three, so that a busy machine's one slow moment is not a failure.
      let best = Infinity
      for (let n = 0; n < 3 && best >= 50; n++) {
        const start = performance.now()
        await check()
        best = Math.min(best, performance.now() - start)
      }
      expect([name, best < 50 || best]).toEqual([name, true])
    }
  })

  test('one that fails is a failed test, which names its line', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'vein-line-'))
    mkdirSync(join(dir, 'test'))
    // What stands for a locator here needs no browser.
    writeFileSync(
      join(dir, 'test/a.test.mjs'),
      [
        `import { test } from 'bun:test'`,
        `import { expect } from ${JSON.stringify(join(import.meta.dir, '../tools/expect.mjs'))}`,
        `const h1 = { evaluateAll: async () => ['hi'], toString: () => 'h1' }`,
        `test('wrong', async () => {`,
        `  await expect(h1).toHaveText('bye', { timeout: 100 })`,
        `})`,
      ].join('\n'),
    )
    let said = ''
    const code = await runTests(dir, { out: { write: d => (said += new TextDecoder().decode(d)) }, env: process.env })
    rmSync(dir, { recursive: true, force: true })
    said = Bun.stripANSI(said)
    expect(code).not.toBe(0)
    expect(said).toContain('1 fail')
    expect(said).toContain('After 100 ms the text was "hi".')
    expect(said).toMatch(/a\.test\.mjs:5:\d+/)
  })

  test('Bun’s own checks of a locator, its count of them and `expect.extend` are as before', async () => {
    await open()
    expect.assertions(4)
    expect(at('h1')).toBeDefined()
    expect(at('h1')).not.toBeNull()
    await expect(at('h1')).toBeVisible()
    expect.extend({ toBeTheHeading: got => ({ pass: String(got) === "locator('h1')", message: () => 'no' }) })
    expect(at('h1')).toBeTheHeading()
  })

  test('a wrong use is told, and anything else is Bun’s', async () => {
    expect(await failure(() => expect(5).toBeVisible())).toContain('for a Playwright locator')
    expect(await failure(() => expect(at('h1')).toHaveURL('/'))).toContain('for a Playwright page')
    expect(await failure(() => expect(at('h1')).toBeVisible({ visible: false }))).toContain('no other option, not visible')
    expect([1, 2]).toContain(2)
    expect({ a: 1 }).toEqual({ a: 1 })
    await expect(Promise.resolve(1)).resolves.toBe(1)
  })
})

describe('which tests vein test runs', () => {
  const app = mkdtempSync(join(tmpdir(), 'vein-only-'))
  afterAll(() => rmSync(app, { recursive: true, force: true }))
  const file = (name, body) => writeFileSync(join(app, 'test', name), `import { test } from 'bun:test'\n${body}\n`)
  const run = async only => {
    let said = ''
    const out = { write: d => (said += typeof d === 'string' ? d : new TextDecoder().decode(d)) }
    const code = await runTests(app, { only, out, env: { ...process.env, CI: 'false' } })
    return { code, said: Bun.stripANSI(said) }
  }
  beforeAll(() => {
    mkdirSync(join(app, 'test'))
    // Mentions of the mark that are not the mark.
    file('a.test.mjs', `// test.only(\ntest('adds a (new) item', () => {})\ntest('test.only removes it', () => {})`)
    file('b.test.mjs', `test('renames an item', () => {})`)
  })

  test('all of them', async () => {
    const r = await run()
    expect(r.code).toBe(0)
    expect(r.said).toContain('3 pass')
  })

  test('--only: those with the words in their name, and how many were left out', async () => {
    const r = await run('a (new) item')
    expect(r.code).toBe(0)
    expect(r.said).toContain('1 pass')
    expect(r.said).toContain('--only "a (new) item": left out 2 tests without those words in the name.')
  })

  test('--only: none found is a failure', async () => {
    const r = await run('no such words')
    expect(r.code).not.toBe(0)
    expect(r.said).toContain('No test has "no such words" in its name, so none was run.')
  })

  test('test.only runs that one alone', async () => {
    file('b.test.mjs', `test.only('renames an item', () => {})`)
    const r = await run()
    expect(r.code).toBe(0)
    expect(r.said).toContain('1 pass')
    expect(r.said).not.toContain('3 pass')
  })
}, 30_000)

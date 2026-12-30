// The waiting checks of `vein/test`, named as in Playwright: `await expect(page.locator('h1')).toBeVisible()`. Each looks
// with Playwright's locator again and again until it holds (with `.not`, until it doesn't) or its time is up. Importing
// this adds them to Bun's `expect`, which is otherwise as it was.
import { expect } from 'bun:test'

const WAIT = 5000

// What was seen: whether it holds, and in words what was there. `is: null` is "couldn't tell", which passes neither way.
const no = saw => ({ is: null, saw })
const say = v => (v instanceof RegExp ? String(v) : JSON.stringify(v))
const tidy = s =>
  s
    .replace(/[\u200b\u00ad]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
const fits = (got, want) => {
  if (!(want instanceof RegExp)) return got === want
  want.lastIndex = 0
  return want.test(got)
}
const holds = (got, want, part) =>
  part && !(want instanceof RegExp) ? got.includes(tidy(want)) : fits(got, want instanceof RegExp ? want : tidy(want))

const many = n => no(`${n} elements matched, and this takes one (\`.first()\` picks one)`)
/** One look at the single element the locator means. `read` runs in the page. */
async function single(locator, read, judge) {
  const all = await locator.evaluateAll(read)
  if (!all.length) return no('there was no such element')
  return all.length > 1 ? many(all.length) : judge(all[0])
}

async function visibility(locator) {
  const n = await locator.count()
  if (n > 1) return many(n)
  const seen = n === 1 && (await locator.isVisible())
  return { is: seen, saw: seen ? 'it was visible' : n ? 'it was there, but not visible' : 'there was no such element' }
}

const texts = locator => locator.evaluateAll(all => all.map(e => e.textContent ?? ''))
async function text(locator, want, part) {
  const got = (await texts(locator)).map(tidy)
  if (Array.isArray(want)) {
    // Containing: each wanted one is in some element, in this order. Having: the elements are exactly these.
    let at = 0
    const is = part
      ? want.every(w => {
          while (at < got.length) if (holds(got[at++], w, true)) return true
          return false
        })
      : got.length === want.length && want.every((w, i) => holds(got[i], w))
    return { is, saw: `the texts were ${say(got)}` }
  }
  if (!got.length) return no('there was no such element')
  if (got.length > 1) return many(got.length)
  return { is: holds(got[0], want, part), saw: `the text was ${say(got[0])}` }
}

const value = (locator, want) =>
  single(
    locator,
    all => all.map(e => (/^(INPUT|TEXTAREA|SELECT)$/.test(e.tagName) ? { value: e.value } : { tag: e.tagName.toLowerCase() })),
    got =>
      got.tag ? no(`it was a <${got.tag}>, which has no value`) : { is: fits(got.value, want), saw: `the value was ${say(got.value)}` },
  )

const focused = locator =>
  single(
    locator,
    all =>
      all.map(e => {
        const on = e.getRootNode().activeElement
        if (on === e) return null
        if (!on || on === document.body) return 'nothing'
        return on.cloneNode(false).outerHTML.replace(/<\/[^>]*>$/, '')
      }),
    on => ({ is: on === null, saw: on === null ? 'it had the focus' : `the focus was on ${on}` }),
  )

const isText = v => typeof v === 'string' || v instanceof RegExp
const isTexts = v => isText(v) || (Array.isArray(v) && v.every(isText))

// `takes` says what the wanted value may be; without it the check takes none.
const checks = {
  toBeVisible: { look: visibility },
  toBeHidden: {
    look: async l => {
      const r = await visibility(l)
      return r.is === null ? r : { ...r, is: !r.is }
    },
  },
  toHaveText: { takes: isTexts, look: (l, want) => text(l, want, false) },
  toContainText: { takes: isTexts, look: (l, want) => text(l, want, true) },
  toHaveValue: { takes: isText, look: value },
  toHaveCount: {
    takes: n => Number.isInteger(n) && n >= 0,
    look: async (l, want) => {
      const n = await l.count()
      return { is: n === want, saw: `there were ${n}` }
    },
  },
  toBeFocused: { look: focused },
  toHaveURL: {
    page: true,
    takes: isText,
    // A string may be a path, as in `toHaveURL('/items')`.
    look: async (p, want) => {
      const at = p.url()
      return { is: fits(at, want instanceof RegExp ? want : new URL(want, at).href), saw: `the address was ${say(at)}` }
    },
  },
  toHaveTitle: {
    page: true,
    takes: isText,
    look: async (p, want) => {
      const got = tidy(await p.title())
      return { is: holds(got, want), saw: `the title was ${say(got)}` }
    },
  },
}

const matcher = (name, { page, takes, look }) =>
  async function (got, ...args) {
    const right = page ? typeof got?.goto === 'function' : typeof got?.evaluateAll === 'function'
    const not = this.isNot
    // Returned, not thrown: of an error thrown in here Bun says only that the check's promise was rejected.
    const wrong = words => ({ pass: not, message: () => words })
    if (!right)
      return wrong(`${name} is for a Playwright ${page ? 'page' : 'locator'}: expect(${page ? 'page' : "page.locator('h1')"}).${name}(…)`)
    const want = takes ? args.shift() : undefined
    if (takes && !takes(want)) return wrong(`${name} can't look for ${String(want)}`)
    const { timeout = WAIT, ...other } = args[0] ?? {}
    if (Object.keys(other).length)
      return wrong(`${name} of vein/test takes \`timeout\` and no other option, not ${Object.keys(other).join(', ')}`)

    const end = Date.now() + timeout
    let seen
    for (let pause = 20; ; pause = Math.min(pause * 2, 100)) {
      try {
        seen = await look(got, want)
      } catch (e) {
        // Such as a look while the page is going to another.
        seen = no(e.message.split('\n')[0])
      }
      if (seen.is === !not || Date.now() >= end) break
      await Bun.sleep(Math.min(pause, Math.max(0, end - Date.now())))
    }
    return {
      pass: seen.is ?? not,
      message: () =>
        `expect(${page ? 'page' : String(got)})${not ? '.not' : ''}.${name}(${takes ? (Array.isArray(want) ? `[${want.map(say).join(', ')}]` : say(want)) : ''})\n` +
        `After ${timeout} ms ${seen.saw}.`,
    }
  }

expect.extend(Object.fromEntries(Object.entries(checks).map(([name, check]) => [name, matcher(name, check)])))

export { expect }

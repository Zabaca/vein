// vein's browser half: load the app, patch the page to match the HTML it draws, send events back.
const enc = new TextEncoder(),
  dec = new TextDecoder()
// What the browser fires, and the name an app writes. focusout is blur that reaches the root.
// `@dismiss` is none of these: see `layers`.
const EVENTS = { click: 'click', input: 'input', change: 'change', submit: 'submit', keydown: 'keydown', focusout: 'blur' }

// What `vein.run` can be asked, and what it answers; `program.blood` has the same numbers.
const OPEN = 0,
  HTML = 1,
  CALLS = 2,
  READ = 3,
  SAVES = 4,
  SEND = 5,
  RESTORE = 6,
  VISIT = 7,
  FAILED = 8,
  REPLY = 9,
  TOOK = 10,
  AGREE = 11,
  BACK = 12,
  GOING = 13,
  MARK = 14,
  FILES = 15,
  SENDING = 16,
  PART = 17,
  PART_SEND = 18,
  KEEP = 19,
  ROWS = 20,
  PART_REPLY = 21,
  TO = 22,
  WHY = 23
const MISFIT = 1
// How long a call to a server function, or a save, is waited for.
const LIMIT = 30_000

// A mistake such as reading past the end of a list is a trap: it ends the program where it stands, and leaves its memory
// half changed. The page starts it again. The kinds, by the number the program leaves behind:
const TRAPS = {
  1: 'a number out of range, such as one below zero',
  2: 'a division by zero',
  3: 'a shift by too many bits',
  4: 'reading past the end of a list or text',
  5: 'a `requires` that did not hold',
  6: 'an `ensures` that did not hold',
  7: 'no memory left',
  9: 'a failed `assert`',
  10: 'a failed `assert`',
}
// Those that run the app's own code for something new: what a mistake takes back.
const MESSAGES = new Set([SEND, FAILED, REPLY, BACK, PART_SEND, PART_REPLY])
// Those that leave the program as it was, or only change what it has drawn: not done again after a mistake.
const PASSING = new Set([OPEN, HTML, READ, SAVES, ROWS, MARK, WHY])
// A variant's name, without what it carries.
const named_by = json => {
  try {
    const v = JSON.parse(json)
    return typeof v === 'string' ? v : Object.keys(v)[0]
  } catch {
    return '?'
  }
}

// With `{ kept, act, data, call, live }`, `root` already holds the page the server drew from `kept` (its saved
// state, a list of texts): the app starts from the same state, finds nothing to change, and just begins to listen.
// `upload` is where files go. `live` keeps a connection open on which the server says when to look for changes made elsewhere; leave it out for none.
// Without a server, `call` may be a function that answers the app's server functions in its place; its second
// argument finds the file behind an id.
// After three mistakes in ten seconds, or one that starting again doesn't mend, the page shows `stopped` with a button
// that says `again` and loads it anew.
export async function mount(root, wasm, { call, stopped: line_said, again: button_said, ...rest } = {}) {
  const server = rest.kept === undefined ? null : rest
  // What the server drew the page from has been read by now. Left in the document, it could still be read there after
  // the visitor has signed out. The element stays: `vein/test` waits for a page that has it.
  if (server) document.getElementById('vein-kept')?.replaceChildren()
  // The first is not made with `new`: browsers refuse that for a large program, which then could not open at all.
  const { module: program, instance: first } = await WebAssembly.instantiate(await (await fetch(wasm)).arrayBuffer(), {})
  const boot = (instance = new WebAssembly.Instance(program, {})) => {
    const { exports } = instance
    exports.__wasm_call_ctors?.()
    return exports
  }
  let e = boot(first)
  let rendering = false
  const tpl = document.createElement('template')

  const put = s => {
    const b = enc.encode(s)
    if (!b.length) return [0, 0]
    const p = e.blood_alloc(b.length, 16) >>> 0
    if (!p) throw Error('out of memory')
    new Uint8Array(e.memory.buffer, p, b.length).set(b)
    return [p, b.length]
  }
  const drop = ([p, n]) => {
    if (n) e.blood_free(p, n)
  }

  // What leads to the program as it is now: a copy of its memory, or none for a new one, and what it was asked since.
  // `recent` is what it was asked since the page was last drawn from it.
  let image = null,
    done = [],
    recent = [],
    weight = 0
  // `broken`: a mistake ended the program and it isn't started again yet. `stopped`: it won't be.
  let broken = false,
    stopped = false,
    recovering = false,
    started = false,
    mistakes = 0,
    times = [],
    server_kept = server ? JSON.stringify(server.kept) : null,
    typing_in = null // the field whose typing is being heard
  // `server_kept` follows what the server says from here on; the first would be held for as long as the page is open.
  delete server?.kept

  const ask_program = (op, a = '', b = '') => {
    const x = put(a),
      y = put(b),
      answer = e.vein(op, app, ...x, ...y, 0, 0)
    drop(x)
    drop(y)
    return op === OPEN ? answer : Number(answer)
  }
  // 0 when the program stopped over it, or has before.
  const run = (op, a = '', b = '') => {
    if (broken || stopped) return 0
    try {
      const answer = ask_program(op, a, b)
      if (!PASSING.has(op)) recent.push([op, a, b])
      if (op === RESTORE || op === VISIT) server_kept = a
      return answer
    } catch (err) {
      mistake(err, op, a, b)
      return 0
    }
  }
  // Runs an op that answers with a text.
  const text = op => read(run(op))
  const read = n => {
    if (!n || broken || stopped) return ''
    try {
      const p = e.blood_alloc(n, 16) >>> 0
      if (!p) throw Error('out of memory')
      e.vein(READ, app, 0, 0, 0, 0, p, n)
      const s = dec.decode(new Uint8Array(e.memory.buffer, p, n))
      e.blood_free(p, n)
      return s
    } catch (err) {
      mistake(err, READ)
      return ''
    }
  }
  let app = 0n

  // What the page was doing, for the console: never with what was typed.
  function doing(op, a, b) {
    if (!started) return 'while starting'
    if (op === SEND || op === FAILED) return `in the message ${named_by(a)}`
    if (op === PART_SEND) return `in the message ${named_by(named_by_first(b))} of the component "${a}"`
    if (op === REPLY || op === PART_REPLY) return 'in what the app does with the answer of a server function'
    if (op === RESTORE || op === VISIT) return 'taking what the server sent'
    if (op === BACK) return 'going back after a save that failed'
    const last = recent.findLast(([op]) => op === SEND || op === PART_SEND)
    return `while drawing${last ? ` after the message ${named_by(last[0] === SEND ? last[1] : named_by_first(last[2]))}` : ''}`
  }
  const named_by_first = json => {
    try {
      return JSON.parse(json)[0]
    } catch {
      return ''
    }
  }
  // Says what went wrong and where, as far as the program tells: its kind, and in a build that kept the names of its
  // functions (`vein dev`) the function, whose file and line the dev server knows.
  async function report(err, what, method) {
    let kind = err?.message ?? String(err)
    if (err instanceof WebAssembly.RuntimeError && e.__blood_last_trap_ptr) {
      const code = new Uint32Array(e.memory.buffer, e.__blood_last_trap_ptr() >>> 0, 1)[0]
      kind = TRAPS[code] ?? (code ? `trap ${code}` : kind)
    }
    const fn = String(err?.stack).match(/blood\$(?!vein_|std|html_)([^\s$@()]+)\$[0-9a-f]{32}/)?.[1]
    let where = ''
    if (fn) {
      const at = await window.veinWhere?.(fn, method).catch(() => '')
      const name = fn.slice(fn.indexOf('.') + 1).replace(/_[0-9a-f]{20,}$/, '')
      const impl = name.match(/_for_(\w+?)_[0-9a-f]+$/)?.[1]
      where = ` In ${impl ? `the code for ${impl}` : name}${at ? `, ${at}` : ''}.`
    }
    const words = `Vein: a mistake stopped the page's program: ${kind}, ${what}.${where}`
    console.error(words)
    dispatchEvent(new CustomEvent('vein-mistake', { detail: words }))
  }

  function mistake(err, op, a = '', b = '') {
    broken = true
    mistakes++
    const method = op === SEND ? 'on' : op === HTML || op === ROWS ? 'draw' : op === FAILED ? 'failed' : op === REPLY ? 'reply' : ''
    report(err, doing(op, a, b), method)
    const now = performance.now()
    times = [...times.filter(t => now - t < 10_000), now]
    if (recovering || times.length >= 3) stop()
    // One met while the page is being patched waits for that to end.
    else if (!rendering) recover(op)
    else failed_at = op
  }
  let failed_at = null

  // Starts the program again as it was before the message that failed, with what the server last sent. Where that
  // can't be had, from the page's own data. Then draws the whole page from it, which leaves the fields as they are.
  function recover(op) {
    failed_at = null
    broken = false
    recovering = true
    const fields = [...root.querySelectorAll('input, textarea')]
      .filter(el => !/^(checkbox|radio|file|button|submit|reset|hidden|image)$/.test(el.type))
      .map(el => [el, el.value, el.selectionStart, el.selectionEnd])
    // The message that failed is the one that was being run, or the last before a draw that failed.
    const cut = MESSAGES.has(op) ? -1 : recent.findLastIndex(([op]) => MESSAGES.has(op)),
      keep = cut < 0 ? recent : [...recent.slice(0, cut), ...recent.slice(cut).filter(([op]) => op === RESTORE || op === VISIT)]
    // The files picked for it are not the next message's.
    if (keep.at(-1)?.[0] === FILES) keep.pop()
    let afresh = !started
    const begin = copy => {
      e = boot()
      if (copy) {
        const more = copy.byteLength - e.memory.buffer.byteLength
        if (more > 0) e.memory.grow(more / 65536)
        new Uint8Array(e.memory.buffer).set(new Uint8Array(copy))
      } else app = ask_program(OPEN)
    }
    try {
      try {
        if (afresh) throw Error('nothing to go back to')
        begin(image)
        for (const [op, a, b] of [...done, ...keep]) ask_program(op, a, b)
        // What an op left waiting to be read would be read instead of the page.
        e.vein(READ, app, 0, 0, 0, 0, 0, 0)
        recent = keep
      } catch {
        afresh = true
        image = null
        done = []
        recent = []
        begin(null)
        if (server_kept !== null) run(RESTORE, server_kept)
      }
    } catch (err) {
      report(err, 'while starting again', '')
      return stop()
    }
    given = new WeakMap()
    render(undefined, true)
    recovering = false
    if (stopped) return
    // What was typed is kept, also where the program has not heard it, as with a message about typing that failed.
    for (const [el, value, from, to] of fields) {
      if (!el.isConnected || el.value === value || !(afresh || el === typing_in)) continue
      el.value = value
      if (from !== null) el.setSelectionRange(from, to)
      if (afresh) el.dispatchEvent(new Event('input', { bubbles: true }))
    }
  }
  // Once the page shows what the program has, a mistake later goes back to here.
  function commit() {
    if (broken || stopped) return
    started = true
    for (const [, a, b] of recent) weight += a.length + b.length
    done.push(...recent)
    recent = []
    // So that there is never much to do again.
    if (done.length < 100 && weight < 1 << 19) return
    image = e.memory.buffer.slice(0)
    done = []
    weight = 0
  }
  // No more: the page says so, once, and asks the server nothing further.
  let bar = null
  function stop() {
    stopped = true
    line?.close()
    clearTimeout(peeking)
    if (bar) return
    bar = document.createElement('div')
    bar.id = 'vein-stopped'
    bar.setAttribute('role', 'alert')
    bar.style.cssText =
      'position:fixed;inset:0 0 auto;z-index:2147483647;padding:12px 16px;background:#fff;color:#111;border-bottom:3px solid #c0262c;font:16px/1.5 system-ui,sans-serif;text-align:center'
    const button = document.createElement('button')
    button.type = 'button'
    button.textContent = button_said ?? 'Load again'
    // Saves under way go first, or they would be lost.
    button.onclick = async () => {
      await saved()
      location.reload()
    }
    bar.append(line_said ?? 'This page has stopped. Load it again.', ' ', button)
    document.body.append(bar)
  }

  // The shapes the app has told of, by their numbers, and reading its rows that are sent as values: see `page.blood`.
  const shapes = new Map()
  function take_rows() {
    const n = run(ROWS),
      f = n ? read(n).split('\0') : ['']
    drawn = []
    for (let i = 0; i < f.length - 1;) {
      const id = f[i++]
      if (id !== '+') {
        const shape = shapes.get(id)
        drawn.push({ shape, vals: f.slice(i, (i += shape.parts.length - 1)) })
        continue
      }
      const at = f[i++],
        parts = Number(f[i++]) + 1
      shapes.set(at, { parts: f.slice(i, (i += parts)) })
    }
  }
  // What a template left out of the page follows it in a comment (`template.blood`): said once, and taken out.
  const said = new Set()
  function say_left_out() {
    const notes = document.createTreeWalker(tpl.content, NodeFilter.SHOW_COMMENT),
      found = []
    while (notes.nextNode()) if (notes.currentNode.data.startsWith('vein-left-out ')) found.push(notes.currentNode)
    for (const note of found) {
      const line = note.data.slice('vein-left-out '.length)
      if (!said.has(line)) console.warn(line)
      said.add(line)
      note.remove()
    }
  }
  // Parses what the app drew. In a drawing, a formula or straight in a table, a row means something else to the parser
  // than by itself, so with a list there the rows are put back and parsed with the rest.
  const draft = html => {
    read_html(tpl, html)
    if (html.includes('<!--vein-left-out ')) say_left_out()
    if (!/<(svg|math|table)[\s>]/i.test(html)) return
    const notes = document.createTreeWalker(tpl.content, NodeFilter.SHOW_COMMENT)
    while (notes.nextNode()) {
      const up = notes.currentNode.parentElement
      if (notes.currentNode.data[4] !== '@' || !up || (up.namespaceURI === root.namespaceURI && up.nodeName !== 'TABLE')) continue
      read_html(
        tpl,
        html.replace(/<!--vein@(\d+)-->/g, (all, i) => (drawn[i] ? whole(drawn[i]) : all)),
      )
      say_left_out()
      return
    }
  }
  // The page as the app drew it just now; `n` is what `HTML` answered.
  // Answers whether there is something to patch from: not where the program stopped over it.
  function drawing(n) {
    if (!n) return false
    const html = read(n - 1)
    take_rows()
    if (broken || stopped) return false
    draft(html)
    return true
  }

  // What is on the page now, list by list: the rows a note from the app can stand for.
  const drawn_lists = new Map()
  // Components: each `vein-c` is patched apart from the page. `given` has what each was last drawn from.
  let given = new WeakMap()
  function parts() {
    const names = new Set()
    // Live, so that one a component puts inside itself comes up too.
    const all = root.getElementsByTagName('vein-c')
    for (let i = 0; i < all.length; i++) {
      const host = all[i],
        name = host.getAttribute('data-v-c'),
        from = JSON.stringify([host.getAttribute('data-v-k'), host.getAttribute('data-v-p')])
      if (names.has(name)) {
        console.error(`Vein: two components are named "${name}". Give each its own name in vein.put.`)
        host.textContent = `Vein: two components are named "${name}".`
        continue
      }
      names.add(name)
      // Content the server drew, or that came with the component just now.
      if (!held.has(host)) {
        const content = slot_of(host)
        if (content) held.set(host, content)
      }
      if (given.get(host) !== from) {
        given.set(host, from)
        const got = run(PART, name, from)
        if (got) fill_part(host, read(got))
      }
      put_content(host)
    }
    // One that has left the page, as in content that isn't shown, starts afresh if it comes back.
    for (const host of mounted) if (!root.contains(host)) given.delete(host)
    mounted = [...all]
    run(KEEP, JSON.stringify([...names]))
  }
  let mounted = []
  function fill_part(host, html) {
    draft(html)
    children(host, tpl.content)
  }
  // Moves the content a component holds to where it drew `vein.slot`, if it isn't there. The slot of a component inside
  // it is that one's.
  function put_content(host) {
    const content = held.get(host),
      gap = content && [...host.getElementsByTagName('vein-s')].find(s => !s.hasAttribute('data-v-s') && s.closest('vein-c') === host)
    if (!gap) return
    if (!root.contains(content)) fresh = content.querySelector('[autofocus]') ?? fresh
    content.setAttribute('style', gap.getAttribute('style'))
    gap.replaceWith(content)
  }

  // Answers whether a new `autofocus` element took the focus. With `part`, only that component is patched, not the page.
  function render(part, whole) {
    const n = part ? 1 : run(HTML, whole ? 'whole' : '')
    if (!n) return commit()
    const focused = document.activeElement,
      row = root.contains(focused) && focused.closest('[data-v-key]')
    const up = []
    for (let n = focused; n && n !== root && root.contains(n); n = n.parentElement) up.push(n.parentElement)
    const places = note_places()
    // What is drawn meanwhile leaves what is being typed for the next page.
    const typed = [...holds.keys()].map(el => [el, el.value, el.selectionStart, el.selectionEnd])
    fresh = null
    swapped = null
    lists = drawn_lists
    lost = false
    rendering = true
    try {
      if (part) fill_part(...part)
      else if (drawing(n)) {
        children(root, tpl.content)
        // A row the app left out isn't where it was, as when the element around its list was replaced.
        if (lost && drawing(run(HTML, 'whole'))) children(root, tpl.content)
      }
      parts()
      for (const [el, value, from, to] of typed)
        if (el.isConnected && el.value !== value) {
          el.value = value
          if (from !== null) el.setSelectionRange(from, to)
        }
      local_times()
      commit()
    } finally {
      rendering = false
      drawn = []
    }
    if (failed_at !== null) return recover(failed_at)
    // One in content that isn't shown can't have it.
    if (fresh?.checkVisibility?.() === false) fresh = null
    // The button that was clicked made way for a new one in its place.
    const instead = swapped && focused === clicked ? swapped.to : null,
      moved = swapped?.moved
    if (swapped && pressed === clicked) pressed = swapped.to
    keep_places(places)
    const { came, gone } = settle_layers(instead ?? focused)
    // A dialog that has just opened takes the focus, if nothing in it asked for it.
    const dialog = came.findLast(el => el.matches(MODAL))
    if (dialog && !dialog.contains(fresh) && !dialog.contains(document.activeElement)) fresh = first_in(dialog)
    // A new `autofocus` element takes the focus. When what was open has gone and the focus with it, it goes back to
    // what opened that. If the focused one was replaced, what replaced it in its row takes it.
    const back =
      !fresh && (!document.activeElement || document.activeElement === document.body)
        ? gone.flatMap(l => l.openers).find(o => o.isConnected && o !== document.body)
        : null
    // What had the focus has gone: the app may have said where it goes, with `data-v-focus`.
    const went = root !== focused && up.length > 0 && (!focused.isConnected || focused.checkVisibility?.() === false)
    let meant = null
    if (went && (!instead || moved))
      for (const n of up) {
        const to = n.isConnected && (n.matches('[data-v-focus]') ? n : n.querySelector('[data-v-focus]'))
        if (!to) continue
        meant = to.matches('input, textarea, select, button, a[href], [tabindex]') ? to : first_in(to)
        break
      }
    const next =
      fresh ??
      back ??
      (moved ? null : instead) ??
      meant ??
      instead ??
      (row?.isConnected && !focused.isConnected
        ? up.find(n => n.isConnected)?.querySelector('button, input, select, textarea, a[href]')
        : null)
    const asked = next !== null && next !== undefined && next === fresh
    fresh = null
    if (next) {
      next.focus({ preventScroll: true })
      if (next !== back && next !== instead) {
        if (next.nodeName === 'INPUT') next.select()
        if (next.nodeName === 'TEXTAREA') next.setSelectionRange(next.value.length, next.value.length)
      }
      return asked
    }
    // Moving an element drops its focus in browsers without moveBefore.
    if (focused !== document.activeElement && focused?.isConnected && root.contains(focused)) focused.focus({ preventScroll: true })
  }
  // A list with `data-v-scroll` keeps the row that is at its top where it is, though rows come above it; with
  // `data-v-scroll="bottom"`, one that is at its bottom stays there. It scrolls itself, or whatever around it does.
  // Rows from `page.each` are known, and the first in sight holds the place. Others can't be told from what stands around
  // them before new ones come: the first twenty from the top of what is in sight are noted, with what was above each.
  const scroller = el => {
    for (let n = el; n && n !== document.body && n !== document.documentElement; n = n.parentElement)
      if (/auto|scroll/.test(getComputedStyle(n).overflowY)) return n
    return document.scrollingElement
  }
  const topOf = s => (s === document.scrollingElement ? 0 : s.getBoundingClientRect().top + s.clientTop)
  let placed = new WeakSet()
  // One at its bottom stays there whatever its rows, so they are noted only where `all` are asked for.
  function note_places(all) {
    return [...root.querySelectorAll('[data-v-scroll]')].map(el => {
      const s = scroller(el),
        top = topOf(s),
        end = el.getAttribute('data-v-scroll') === 'bottom' && s.scrollHeight - s.scrollTop - s.clientHeight < 2,
        all_in = [...el.children],
        // Where rows have keys, what else is in the list is no row.
        keyed = el.querySelector(':scope > [data-v-key]'),
        known = new Set([...drawn_lists.values()].filter(l => l[0]?.parentNode === el).flat()),
        rows = []
      for (const [i, row] of end && !all ? [] : all_in.entries()) {
        if (known.size ? !known.has(row) : keyed && !row.hasAttribute('data-v-key')) continue
        const box = row.getBoundingClientRect()
        if (!box.height || box.bottom <= top) continue
        // One below what is in sight was not seen: its key says nothing about a list being the same.
        const key = box.top < top + s.clientHeight ? row.getAttribute('data-v-key') : null
        rows.push([row, box.top - top, row.previousElementSibling, key, 2 * i <= all_in.length])
        if (rows.length === 20) break
      }
      return { el, end, rows, known: known.size > 0, had: new WeakSet(all_in), atTop: s.scrollTop <= 0 }
    })
  }
  function keep_places(places) {
    for (const el of root.querySelectorAll('[data-v-scroll]')) {
      const s = scroller(el),
        was = places.find(p => p.el === el)
      // The browser has a way of its own to keep the place, and the two would add up.
      s.style.overflowAnchor = 'none'
      // A list to be kept at its bottom starts there.
      if (was?.end || (!placed.has(el) && el.getAttribute('data-v-scroll') === 'bottom')) s.scrollTop = s.scrollHeight
      else {
        const left = was?.rows.filter(([row]) => el.contains(row)) ?? []
        // Older rows come right above a row that stood in the list's upper half; what stands above them all gets nothing
        // new above it, and what stands below them is in the lower half. Where nothing new came, a row that has other
        // things above it than before will do, as when rows above it have gone, and else the first one in sight.
        const first = moved => left.find(([row, , before, , upper]) => upper && moved(row.previousElementSibling, before))
        const kept =
          (was?.known ? null : (first(above => above && !was.had.has(above)) ?? first((above, before) => above !== before))) ?? left[0]
        // At the very top, only what came above the row in the list moves it: what else comes is there to be seen.
        if (kept && (!was.atTop || kept[0].previousElementSibling !== kept[2]))
          s.scrollTop += kept[0].getBoundingClientRect().top - topOf(s) - kept[1]
      }
      placed.add(el)
    }
  }
  // Times as `vein.time` wrote them, in the visitor's own time zone and language.
  const clock = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })
  function local_times() {
    for (const el of root.getElementsByTagName('time')) {
      if (!el.hasAttribute('data-v-time')) continue
      const at = new Date(el.getAttribute('datetime'))
      if (Number.isNaN(at.getTime())) continue
      const said = clock.format(at)
      if (el.textContent !== said) el.textContent = said
    }
  }
  // What is open over the page, the newest last: elements with `@dismiss` or `aria-modal="true"`. Each has where the
  // focus was when it came, and behind that where it was for what had brought that, to go back to.
  let layers = [],
    pressed = null // the last thing clicked: some browsers don't give a button the focus
  function settle_layers(before) {
    const now = [...root.querySelectorAll(`[data-v-dismiss], ${MODAL}`)],
      gone = layers.filter(l => !now.includes(l.el)).reverse()
    layers = layers.filter(l => now.includes(l.el))
    const came = now.filter(el => !layers.some(l => l.el === el))
    if (came.length) {
      const opener = before && before !== document.body ? before : pressed,
        under = gone[0] ?? layers.findLast(l => l.el.contains(opener))
      const openers = [opener, ...(under?.openers ?? [])].filter(Boolean)
      for (const el of came) layers.push({ el, openers })
    }
    return { came, gone }
  }
  function dismiss(el) {
    const host = owner(el),
      msg = el.getAttribute('data-v-dismiss')
    if (host) tell(host, msg, '', [])
    else send(msg)
  }
  const dialog_open = () => layers.findLast(l => l.el.matches(MODAL))
  // The component an element is part of, or null for the page's own. Content in a slot is its giver's.
  function owner(el) {
    for (let n = el; n && n !== root; n = n.parentElement) {
      if (n.nodeName === 'VEIN-S') n = n.parentElement.closest('vein-c')
      else if (n.nodeName === 'VEIN-C') return n
    }
    return null
  }
  // A message for the component whose element is `host`.
  function tell(host, msg, value, picked) {
    if (picked.length) run(FILES, JSON.stringify(picked.map(name)))
    heard(host, run(PART_SEND, host.getAttribute('data-v-c'), JSON.stringify([msg, value])))
  }
  // What a component did: draws it, sends the page what it tells it, and asks the server what it asks.
  function heard(host, n) {
    const got = read(n)
    if (!got) return // it has gone
    const [html, id, calls, to, ...told] = JSON.parse(got)
    const before = mistakes
    render([host, html])
    // What failed is not asked of the server either.
    if (mistakes !== before) return
    for (const m of told) send(m)
    const part = { name: host.getAttribute('data-v-c'), id }
    for (const c of JSON.parse(calls)) {
      const has = files_of(c)
      if (has.length && server) upload(c, has, part)
      else ask(part, c)
    }
    if (to) go_to(to)
  }
  // Where the app's own code sends the visitor. Saves under way come first, as for a link.
  function go_to(to) {
    // With `typing_in`, it is typing in that field that goes there: it stays the visitor's to type in.
    if (server) visit(to, undefined, 0, typing_in)
    else location.assign(to)
  }
  // A component's call goes at once, so that it waits for no other, only for the saves that were made before it.
  async function ask(part, c, as = c, sent = [], from = here) {
    const save = waiting.findLast(w => !w.call)
    if (save) await new Promise(go => (save.after ??= []).push(go))
    const away = () => from !== here
    const d =
      typeof call === 'function'
        ? { answer: await call(as, id => files.get(id)?.blob) }
        : await hit(call, { path: from, call: as, files: sent }, away() ? '' : me, LIMIT)
    reply(c, d?.answer, part)
    // What it changed, the page may show.
    if (!server || !d) return
    if (away()) follow()
    else if (d.to) visit(d.to)
    else if (d.gone || (d.at && d.at !== text(MARK))) follow()
  }
  function send(msg, value = '', typing = false, picked = []) {
    if (picked.length) run(FILES, JSON.stringify(picked.map(name)))
    const before = mistakes
    if (run(SEND, msg, value) === MISFIT)
      console.error(`Vein: the page has no message ${msg}. A component must tell one of the page’s own.`)
    const to = text(TO)
    render()
    // A message that failed is not saved, and asks and goes nowhere.
    if (mistakes !== before || stopped) return
    if (server && run(SAVES, msg)) keep(msg, value, typing)
    for (const c of JSON.parse(text(CALLS) || '[]')) {
      const has = files_of(c)
      if (has.length && server) upload(c, has)
      else waiting.push({ call: c })
    }
    post()
    if (to) go_to(to)
  }

  // The files picked on this page, by the id that stands for each in the app.
  const files = new Map()
  let named = 0
  function name(blob) {
    const file = { id: `file-${++named}-${Math.random().toString(36).slice(2)}`, name: blob.name, kind: blob.type, size: blob.size }
    files.set(file.id, { file, blob })
    return file
  }
  const files_of = c => [...files.keys()].filter(id => c.args.some(a => a.includes(`"${id}"`)))
  // Sends a call's files, then the call, with each file under the id the server gave it. Saves go on meanwhile.
  const sending = new Set()
  function progress() {
    run(SENDING, JSON.stringify([...sending]))
    render()
  }
  async function upload(c, has, part) {
    const path = here,
      items = has.map(id => ({ ...files.get(id), to: null, now: { path: path.split('?')[0], file: files.get(id).file, sent: 0 } }))
    for (const i of items) sending.add(i.now)
    progress()
    for (const i of items) if (!(i.to = await transfer(i, path))) break
    for (const i of items) sending.delete(i.now)
    progress()
    if (items.some(i => !i.to)) {
      for (const i of items) if (i.to) giveUp(i.to)
      return reply(c, null, part)
    }
    const args = c.args.map(a => items.reduce((a, i) => a.replaceAll(`"${i.file.id}"`, `"${i.to}"`), a))
    if (part)
      return ask(
        part,
        c,
        { ...c, args },
        items.map(i => i.to),
        path,
      )
    waiting.push({ call: c, as: { ...c, args }, files: items.map(i => i.to), from: path })
    post()
  }
  // Has the server delete a file whose call won't come.
  const giveUp = id => fetch(`${server.upload}/${id}`, { method: 'DELETE' }).catch(() => {})
  // Sends one file in pieces, larger ones on a faster connection, and answers its id on the server, or null.
  async function transfer({ file, blob, now }, path) {
    const to = (await hit(server.upload, { path, file }))?.id,
      stop = () => (giveUp(to), null)
    for (let at = 0, size = 1 << 17; to && at < blob.size;) {
      const began = performance.now(),
        body = blob.slice(at, at + size)
      try {
        const headers = { 'content-type': 'application/octet-stream', 'x-vein-from': at }
        if (!(await fetch(`${server.upload}/${to}`, { method: 'POST', headers, body })).ok) return stop()
      } catch {
        return stop()
      }
      now.sent = at += body.size
      progress()
      if (performance.now() - began < 300) size = Math.min(size * 2, 1 << 20)
    }
    return to ?? null
  }
  // With `part`, the call was a component's, and its answer is that one's alone.
  function reply(c, answer, part) {
    const got = answer ? JSON.stringify(answer) : ''
    if (part) {
      const host = [...root.getElementsByTagName('vein-c')].find(h => h.getAttribute('data-v-c') === part.name)
      if (host) heard(host, run(PART_REPLY, part.name, JSON.stringify([part.id, JSON.stringify(c), got])))
      return
    }
    run(REPLY, JSON.stringify(c), got)
    render()
  }
  // Sends once. No answer means it may or may not have run, so whether to send it again is the app's choice. The
  // browser may send it again by itself when the server stops under it: by its id, a save then runs only once.
  // With `ms`, no answer in that time counts as none, or a call or save would hold up what is after it for ever.
  let tries = 0
  async function hit(url, body, by = me, ms) {
    const cut = new AbortController(),
      timer = ms && setTimeout(() => cut.abort(), ms)
    try {
      const r = await fetch(url, {
        method: 'POST',
        keepalive: true,
        headers: { 'content-type': 'application/json', 'x-vein-by': by, 'x-vein-try': `${me}.${++tries}` },
        body: JSON.stringify(body),
        signal: cut.signal,
      })
      return r.ok ? await r.json() : null
    } catch {
      return null
    } finally {
      clearTimeout(timer)
    }
  }
  function keep(msg, value, typing) {
    // Typing saves as it goes: only the newest text of a field still waiting matters.
    const last = waiting.at(-1)
    if (typing && last?.typing && last.msg === msg && !(posting && waiting.length === 1)) last.value = value
    else waiting.push({ msg, value, typing })
  }
  // Fills in the server's fields, for `render` to show. A state this app can't read comes from a newer server: load its page and app.
  function fill(op, { title, kept }) {
    const before = mistakes
    if (run(op, JSON.stringify(kept)) === MISFIT) {
      console.error(`Vein: ${text(WHY)}`)
      location.reload()
      return false
    }
    // The program still has the page before, and what is done there would be saved as this one's: the server draws it.
    if (op === VISIT && mistakes !== before) {
      if (!stopped) location.reload()
      return false
    }
    document.title = title
    shown = title
    return true
  }

  // The page changes at once; the server runs the same messages behind it, one at a time and in order. With all
  // of them answered, the server's state is the true one. Its last answer carries a mark of that state: the same
  // mark as the app's own means there is nothing to send. Otherwise, as when another device changed something, the
  // page's state is fetched. If a message failed, the page first goes back to what the server has, and the app hears
  // which message it was.
  const waiting = []
  let posting = false
  async function post() {
    if (posting) return
    posting = true
    turn++
    const failed = []
    let last = null,
      to = null,
      gone = false,
      stale = false
    do {
      while (waiting.length) {
        const entry = waiting[0],
          { call: c, as = c, files: sent = [], from: path = here, msg, value } = entry,
          // Its files took so long that another page is open. The server isn't told who asks, or it would take this for
          // the page the call came from; what it answers about that page is of no use here.
          away = path !== here
        const d = !c
          ? await hit(server.act, { path, msg, value }, me, LIMIT)
          : typeof call === 'function'
            ? { answer: await call(c, id => files.get(id)?.blob) }
            : await hit(call, { path, call: as, files: sent }, away ? '' : me, LIMIT)
        waiting.shift()
        for (const go of entry.after ?? []) go()
        if (away) {
          reply(c, d?.answer)
          behind = true
          continue
        }
        if (d?.at) {
          last = d
          // The save made the page that was missing: from now on this is a page like any other.
          if (problem) {
            problem = undefined
            listen()
          }
        }
        if (c) reply(c, d?.answer)
        else if (d) {
          run(TOOK, msg, value)
          gone = d.gone
        } else failed.push([msg, value])
        to = d?.to ?? to
      }
      if (failed.length) run(BACK)
      stale = last !== null && !to && !gone && !run(AGREE, last.at)
      if (stale) {
        const d = await load(here)
        if (waiting.length) continue // the page has moved on since: ask again after that
        if (d?.kept) fill(RESTORE, d)
        else if (!d) behind = true
        else {
          to = d.to ?? to
          gone = d.gone ?? gone
        }
      } else if (last?.title) document.title = shown = last.title
    } while (waiting.length)
    posting = false
    for (const [msg, value] of failed) run(FAILED, msg, value)
    if (failed.length || stale) render()
    // The app can't say it any more.
    if (stopped && failed.length) bar.append(' What you did last was not saved.')
    // One that seems to have failed may have run.
    if (failed.length && server?.live) behind = true
    for (const go of idle.splice(0)) go(!failed.length)
    // A link clicked meanwhile wins over what the save says about the page it leaves.
    if (leaving) return
    if (to) visit(to)
    else if (gone && !problem)
      location.reload() // removed on another device
    else if (behind) follow()
  }
  // The state of the page at `path`, or null when no answer came: the server can't be reached, or the app stopped.
  // With the mark `at` of what this page has, the answer leaves out a state that is the same.
  // One that never comes counts as none: a page that waited for it would show no changes any more.
  // With `away`, only the title is asked for. `refused`: the server is there and says no.
  async function load(path, at = '', away = false) {
    try {
      const signal = AbortSignal.timeout(20_000),
        headers = { 'x-vein-path': path, 'x-vein-at': at, 'x-vein-by': me, ...(away && { 'x-vein-away': '1' }) }
      // A proxy that asks the visitor to sign in is there too, whether it sends elsewhere or answers with a page.
      const r = await fetch(server.data, { signal, headers, redirect: 'manual' })
      if (r.ok && !r.headers.get('content-type')?.includes('json')) return { refused: true }
      if (r.ok) return await r.json()
      // What a proxy says while the app is away.
      return [502, 503, 504].includes(r.status) ? null : { refused: true }
    } catch {
      return null
    }
  }
  // Whether the server is there at all, asked in a way that runs none of the app.
  async function answers() {
    try {
      const r = await fetch(new URL('here', new URL(server.data, location)), { cache: 'no-store', signal: AbortSignal.timeout(5000) })
      return ![502, 503, 504].includes(r.status)
    } catch {
      return false
    }
  }
  const idle = [],
    saved = () => (posting ? new Promise(go => idle.push(go)) : true)

  // Changes made elsewhere. The server only says that there are some; the page then fetches its state if it differs
  // from its own, and gives way to anything the user does meanwhile.
  // The status of an error page, as the app's `problem` drew it: '404' for no such page, '500' for one that failed.
  // Loading it again would only give the same, so a missing one stays until there is a page at its address, and a
  // failed one asks for nothing: asking could make it fail again.
  let problem = server ? root.dataset.vProblem : undefined
  const me = Array.from(crypto.getRandomValues(new Uint32Array(4)), n => n.toString(36)).join('')
  let line = null,
    behind = false,
    following = false,
    again = () => {},
    leaving = false,
    off = false, // to an address that is no page of the app, which nothing here may get in the way of
    turn = 0 // counts saves and visits: what was fetched before one is out of date after it
  async function follow() {
    if (problem === '500' || stopped) return
    behind = true
    if (following) return again()
    following = true
    let pause = 2000
    // A save or a visit under way comes first, and starts this again when it is done.
    while (behind && !posting && !leaving && !stopped) {
      behind = false
      const mine = turn,
        d = await load(here, problem ? '' : text(MARK))
      if (mine !== turn || leaving) behind = true
      else if (d?.kept) {
        problem = undefined
        if (fill(RESTORE, d)) render()
      } else if (d?.gone && problem) {
        // Still no such page.
      } else if (d && off && (d.to || d.gone)) {
        behind = true
        break
      } else if (d?.to) visit(d.to)
      else if (d?.gone) location.reload()
      else if (!d || d.refused) {
        behind = true
        const next = Math.min(pause * 2, 30_000)
        // News means that the server is there, so it ends the wait.
        pause = await new Promise(go => {
          again = () => go(2000)
          setTimeout(go, pause, next)
        })
        again = () => {}
        if (document.visibilityState === 'hidden') break // it asks again when it is back in sight
      }
    }
    following = false
  }
  // Only a page in sight keeps its line: a browser allows few connections to one site, and a page that comes back
  // hears at once if it missed something.
  // How often in a row the line was refused by a server that was there: the page may be what stops the app, so it
  // then asks ever more rarely.
  let refusals = 0
  function listen(there) {
    line?.close()
    line = null
    if (!server?.live || stopped || problem === '500' || document.visibilityState === 'hidden') return
    const mine = (line = new EventSource(`${server.live}?${new URLSearchParams({ page: here, by: me, at: problem ? '' : text(MARK) })}`))
    mine.onmessage = follow
    let opened = false
    mine.onopen = () => {
      opened = true
      refusals = 0
    }
    // Opened anew rather than by the browser, which would tell the server what this page had at first and not what it
    // has now. Not all at once: every open page loses its line when a server restarts.
    mine.onerror = () => {
      mine.close()
      if (!opened && there === true) refusals++
      setTimeout(
        async () => {
          const up = await answers()
          if (line === mine) listen(up)
        },
        (1000 + Math.random() * 2000) * 2 ** Math.min(refusals, 4),
      )
    }
  }

  // A tab out of sight hears nothing. With `data-v-away` on its page, it asks for the title once a minute, so that the
  // title can show that something is new; the rest it catches up on when it is back.
  let shown = document.title,
    peeking = 0,
    peeked = false
  function peek() {
    clearTimeout(peeking)
    if (!server || stopped) return
    if (document.visibilityState !== 'hidden') {
      if (peeked) document.title = shown
      peeked = false
      return
    }
    peeking = setTimeout(async () => {
      if (root.querySelector('[data-v-away]')) {
        const path = here,
          d = await load(path, '', true)
        if (document.visibilityState !== 'hidden') return
        if (path === here && d?.title) {
          document.title = d.title
          peeked = true
        }
      }
      peek()
    }, 60_000)
  }

  function stay() {
    own = null
    give_focus_back()
    leaving = false
    give_back()
    going()
    if (behind) follow()
  }

  // What is typed while the next page is on its way is for that page. The field it is typed in is emptied for it and
  // shows it, with all that a browser does in a field, input methods too; the app of the page left hears none of it.
  // `carry` then writes it into the field that takes its place.
  const WRITTEN = [
    'textarea',
    'input:not([type])',
    ...['text', 'search', 'email', 'url', 'tel', 'number', 'password'].map(t => `input[type="${t}"]`),
  ].join()
  // One the app has locked, as by `page.going`, takes nothing, and nothing is taken for it.
  const writable = el => !!el?.matches?.(WRITTEN) && root.contains(el) && !el.readOnly && !el.matches(':disabled') && !el.closest('[inert]')
  let holds = new Map(), // by the field typed in: what it had, and what has been typed since
    latest = null, // the one typed in last
    own = null, // the field whose own typing asked for the page: it goes on as ever
    lent = null, // the field that had the focus when a link was pressed, or the browser's back button
    composing = null, // the field an input method is putting a word together in
    composed = []
  // What was typed for a page that turned out to have no field for it, by the address of the page it was typed on.
  const left = new Map()

  const words = label =>
    [...label.childNodes]
      .filter(n => !n.matches?.('input, textarea, select'))
      .map(n => n.textContent)
      .join('')
      .trim()
  const row_of = el => el.parentElement.closest('[data-v-key]')?.getAttribute('data-v-key') ?? null
  // What a field is told by: its key, its name, and what it is called.
  const marks = el => ({
    key: el.getAttribute('data-v-key'),
    name: el.getAttribute('name'),
    label:
      el.getAttribute('aria-label') ||
      [...(el.labels ?? [])].map(words).join(' ') ||
      el
        .getAttribute('aria-labelledby')
        ?.split(/\s+/)
        .map(id => document.getElementById(id)?.textContent ?? '')
        .join(' ') ||
      el.getAttribute('placeholder'),
  })
  const fields = (by, mark) =>
    [...root.querySelectorAll(WRITTEN)].filter(f => writable(f) && (f.checkVisibility?.() ?? true) && marks(f)[by] === mark)
  // Where a field stands, to find the one that stands there on another page.
  function spot(el) {
    const s = { el, ...marks(el), row: row_of(el), nth: {} }
    for (const by of ['key', 'name', 'label'])
      if (s[by]) {
        const all = fields(by, s[by])
        s.nth[by] = [all.indexOf(el), all.length]
      }
    return s
  }
  // The field in that place now: by its key, or else its name, or else its label. Of several, the one in the same row,
  // or else the one as far down, where there are as many as there were. None where that doesn't tell.
  function found(s) {
    for (const by of ['key', 'name', 'label']) {
      const all = s[by] ? fields(by, s[by]) : []
      if (!all.length) continue
      const in_row = all.filter(f => row_of(f) === s.row)
      if (in_row.length === 1 || all.length === 1) return in_row[0] ?? all[0]
      return all.length === s.nth[by][1] ? all[s.nth[by][0]] : null
    }
    // One that is told by nothing is the same only if it is the very element.
    return !s.key && !s.name && !s.label && writable(s.el) ? s.el : null
  }
  const caret_to = (el, at) => {
    // Some kinds of field, such as one for a number, have no cursor to set.
    if (el.selectionStart !== null) el.setSelectionRange(at, at)
  }
  const joined = (el, parts) => parts.filter(Boolean).join(el.nodeName === 'TEXTAREA' ? '\n' : ' ')
  // Tells the app what a field holds now, as typing there would.
  function tell_of(el) {
    el.dispatchEvent(new Event('input', { bubbles: true }))
    if (el.closest('[data-v-change]')) el.dispatchEvent(new Event('change', { bubbles: true }))
  }
  function write(el, text) {
    if (!text) return
    // A field of one line would drop the line breaks, and run the words together.
    el.value += el.nodeName === 'TEXTAREA' ? text : text.replaceAll('\n', ' ')
    caret_to(el, el.value.length)
    tell_of(el)
  }
  // The keys that are the link's and not the field's, until something is typed.
  const LINKS = ['Tab', 'Escape', 'Enter', ' ', 'PageUp', 'PageDown', 'Home', 'End', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']
  function give_focus_back() {
    const was = lent
    if (was?.link?.isConnected && document.activeElement === was.el) was.link.focus({ preventScroll: true })
    lent = null
  }
  // An event on a field while a page is on its way. Answers whether it is dealt with here.
  function for_next(ev, el) {
    const { type, key } = ev
    let h = holds.get(el)
    if (!h) {
      if (lent?.el === el) {
        if (type === 'keydown' && LINKS.includes(key)) {
          const { link } = lent
          give_focus_back()
          // The app hears it from the link, never from the field: Enter would send what stood there unsent.
          if (!link) return false
          ev.stopPropagation()
          if (!link.dispatchEvent(new KeyboardEvent('keydown', ev))) ev.preventDefault()
          return true
        }
        // It was blurred when the link was pressed, which the app has heard.
        if (type === 'focusout' && lent.link) {
          ev.stopPropagation()
          return true
        }
      }
      // It may be typed in: let it have the focus.
      if (type === 'pointerdown' || type === 'click') {
        ev.stopPropagation()
        return true
      }
      const letter =
        type === 'keydown'
          ? ev.keyCode === 229 || (key.length === 1 && (!(ev.ctrlKey || ev.metaKey) || ev.getModifierState('AltGraph')))
          : type === 'compositionstart' || (type === 'beforeinput' && /^insert(?!LineBreak|Paragraph)/.test(ev.inputType))
      if (!letter) return false
      h = { ...spot(el), draft: el.value, from: el.selectionStart ?? el.value.length, to: el.selectionEnd ?? el.value.length, sends: [], text: '' }
      holds.set(el, h)
      el.value = ''
      lent = null
    }
    latest = h
    if (type === 'keydown') {
      if (ev.isComposing || ev.keyCode === 229) ev.stopPropagation()
      else if (key === 'Escape') return false
      // Shortcuts, and the keys that move about, do what they did.
      else if (key !== 'Enter' && (ev.ctrlKey || ev.metaKey || ev.altKey || MOVES.includes(key))) return true
      else {
        // Enter is kept for the next page's field, which sends what this one holds now. Where Enter makes a new line,
        // it does.
        if (key === 'Enter' && !ev.shiftKey && (el.nodeName === 'INPUT' || el.closest('[data-v-keydown\\.enter]'))) {
          ev.preventDefault()
          // With Ctrl or the like it is no plain Enter, and what it means is not known here.
          if (!(ev.ctrlKey || ev.metaKey || ev.altKey) && el.value) {
            h.sends.push(el.value)
            el.value = h.text = ''
          }
        }
        ev.stopPropagation()
      }
      return true
    }
    if (type !== 'beforeinput') h.text = el.value
    ev.stopPropagation()
    return true
  }
  // Takes what is held, each with what its field has now.
  function take_holds() {
    const all = [...holds].map(([el, h]) => {
      if (el.isConnected) h = Object.assign(h, { text: el.value, caret: el.selectionStart })
      return h
    })
    holds = new Map()
    return all
  }
  // The page stays: what was typed for the next one stays in its field here, unsent.
  function give_back() {
    for (const h of take_holds()) {
      const { el, draft } = h,
        text = joined(el, [...h.sends, h.text])
      el.value = text ? draft.slice(0, h.from) + text + draft.slice(h.to) : draft
      caret_to(el, text ? h.from + text.length : h.from)
      if (el.value !== draft) tell_of(el)
    }
  }
  // Before the next page is drawn over this one: takes what is to be carried to it. The fields typed in are left empty,
  // so that they show what the next page draws in them.
  function leave() {
    const typed = take_holds()
    for (const { el } of typed) el.value = ''
    const stays = lent && writable(lent.el) ? spot(lent.el) : null
    give_focus_back()
    const el = own?.el,
      live = el && writable(el) ? { ...spot(el), asked: own.asked, value: el.value, caret: el.selectionStart, focused: el === document.activeElement } : null
    own = null
    return { typed, stays, live }
  }
  // Writes what was typed on the way into the page that has come, drawn from `from`. Answers whether a field has the
  // focus for it. `taken`: one with `autofocus` has it.
  function carry({ typed, stays, live }, from, taken) {
    let placed = false
    const keep = (address, s) => left.set(address, [...(left.get(address) ?? []), s])
    const waiting_here = left.get(here) ?? []
    left.delete(here)
    for (const s of waiting_here) {
      const el = found(s)
      if (el) write(el, s.text)
      else keep(here, s)
    }
    const typing = live && found(live)
    if (typing) {
      // The field is the visitor's: it keeps what they have typed, whatever the page was drawn with.
      if (typing.value !== live.value) typing.value = live.value
      if (live.focused) {
        typing.focus({ preventScroll: true })
        caret_to(typing, live.caret ?? typing.value.length)
        placed = true
      }
      // Typed since the page was asked for, and not asked for itself.
      if (live.value !== live.asked) tell_of(typing)
    }
    for (const h of typed) {
      let el = found(h)
      if (!el) {
        const text = joined(h.el, [...h.sends, h.text])
        if (text) keep(from, { ...h, text })
        continue
      }
      if (h === latest) {
        el.focus({ preventScroll: true })
        placed = true
      }
      // One that holds something already is not sent: the visitor has not seen what would go with it.
      const sends = el.value ? [] : [...h.sends]
      let rest = el.value ? joined(el, [...h.sends, h.text]) : h.text
      // Each Enter, as the field takes it.
      while (sends.length && !leaving) {
        const how = el.closest('[data-v-keydown\\.enter]') ? 'key' : el.form?.closest('[data-v-submit]') ? 'form' : null
        if (!how) break
        write(el, sends.shift())
        if (how === 'key') el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
        else el.form.requestSubmit()
        el = found(h) ?? el
        if (h === latest) el.focus({ preventScroll: true })
      }
      rest = joined(el, [...sends, rest])
      // One that went elsewhere on being sent: the rest waits for the visitor here.
      if (leaving) {
        if (rest) keep(here, { ...h, text: rest })
        continue
      }
      write(el, rest)
      if (rest === h.text && h.caret !== null && h.caret < rest.length) caret_to(el, el.value.length - rest.length + h.caret)
    }
    latest = null
    // In a field when the link was pressed, and nothing typed yet: still in that field, for what comes.
    const still = !placed && !taken && stays && found(stays)
    if (still) {
      still.focus({ preventScroll: true })
      caret_to(still, still.value.length)
      placed = true
    }
    return placed
  }

  // Goes to another page of the app: fetches only its data and draws it here. Anything unsaved is saved
  // first, or the new page would load without it; if that fails, a link stays here, where the app has said so.
  // The last page asked for wins.
  const address = () => location.pathname + location.search
  let here = address(),
    wanted = here, // the page asked for last
    asked = 0
  // Tells the app which page is on its way, or that none is.
  function going(path = '') {
    run(GOING, path)
    render()
  }
  // With `by`, typing in that field asked for it.
  async function visit(href, y, hops = 0, by = null) {
    // A page that has stopped can draw no other: the browser loads it.
    if (stopped || new URL(href, location.href).origin !== location.origin) return location.assign(href)
    const mine = ++asked
    const url = new URL(href, location.href),
      path = url.pathname + url.search
    let d = null
    // What was sent on the way to one page is not sent to another: it stays in its field, to be seen and sent.
    if (leaving && !hops && path !== wanted)
      for (const [el, h] of holds)
        if (h.sends.length) {
          el.value = h.text = [...h.sends, el.value].join(el.nodeName === 'TEXTAREA' ? '\n' : ' ')
          h.sends = []
        }
    wanted = path
    own = by && { el: by, asked: by.value }
    // A link pressed says which field the focus was in itself.
    if (!by && !lent && matchMedia('(hover: hover)').matches && writable(document.activeElement))
      lent = { el: document.activeElement, link: null }
    leaving = true
    off = false
    going(path)
    do {
      const ok = await saved()
      if (mine !== asked) return
      if (!ok && y === undefined) return stay()
      // While the server is away, this page stays and asks again: the browser's own error page would not come back.
      // A server that is there and twice gives nothing for this page is stopped by it: the browser shows that.
      for (let pause = 500, there = false, cut = 0; ; pause = Math.min(pause * 2, 5000)) {
        d = await load(path)
        if (mine !== asked) return
        if (d || (there && ++cut > 1)) break
        await new Promise(go => setTimeout(go, pause))
        there = await answers()
        if (mine !== asked) return
      }
      // A word an input method is putting together is finished first: drawing now would break it up.
      while (composing?.isConnected && (holds.has(composing) || composing === own?.el)) {
        await new Promise(go => composed.push(go))
        if (mine !== asked) return
      }
    } while (posting)
    if (d?.to && hops < 10) return visit(d.to, y, hops + 1, by)
    if (d?.kept == null) {
      // A page that didn't load, with something typed for it: this one stays, with the text.
      if (holds.size && (!d || d.refused || d.gone)) {
        if (y !== undefined) history.pushState(null, '', here)
        return stay()
      }
      // No such page, or no server: let the browser show it. This page stays when that turns out to be a download.
      location.assign(href)
      off = true
      setTimeout(() => mine === asked && ((off = false), behind && follow()), 30_000)
      return stay()
    }
    if (y === undefined) {
      history.replaceState({ y: scrollY }, '')
      history.pushState(null, '', href)
    }
    const from = here
    here = address()
    const carried = leave()
    leaving = false
    // As the reader has it now, before the next page is drawn.
    const before = y === undefined ? note_places(true) : []
    problem = undefined
    turn++
    files.clear()
    // Components start afresh on another page.
    run(KEEP, '[]')
    for (const host of root.querySelectorAll('vein-c')) host.replaceChildren()
    given = new WeakMap()
    held = new WeakMap()
    run(GOING)
    const taken = fill(VISIT, d) && render()
    // The page may draw as before, and then nothing has asked for its components again.
    parts()
    local_times()
    listen()
    scrollTo(0, y ?? 0)
    // On a page newly opened, a list kept at its bottom starts there, also one the window scrolls. One that stays,
    // with a row that was in sight, keeps its place, as when something opens beside it.
    if (y === undefined) {
      const stayed = before.filter(
        ({ el, rows }) =>
          el.getAttribute('data-v-scroll') === 'bottom' &&
          rows.some(([row, , , key]) => key !== null && el.contains(row) && row.getAttribute('data-v-key') === key),
      )
      placed = new WeakSet(stayed.map(p => p.el))
      keep_places(stayed)
    }
    const in_field = carry(carried, from, taken)
    // The title takes the focus, so that a screen reader says where this is, unless the page has a field for it. On a
    // touch screen that field would bring up the keyboard over a page nobody has read yet.
    const h = root.querySelector('h1')
    if (h && !in_field && !(taken && matchMedia('(hover: hover)').matches)) {
      h.tabIndex = -1
      h.focus({ preventScroll: true, focusVisible: false })
    }
  }
  // While the next page is on its way, this one takes no clicks: they would be lost with it. Links still work, as the
  // last page asked for wins. What is typed in a field is held for the next page: see `for_next`.
  const CONTROLS = 'input, textarea, select, button, label, summary, [contenteditable], [data-v-click], [data-v-reorder]'
  const MOVES = ['Tab', 'PageUp', 'PageDown', 'Home', 'End']
  root.addEventListener('compositionstart', ev => (composing = ev.target), true)
  root.addEventListener(
    'compositionend',
    () => {
      composing = null
      // A task later, once the word is in the field.
      for (const go of composed.splice(0)) setTimeout(go)
    },
    true,
  )
  for (const type of ['click', 'beforeinput', 'keydown', 'submit', 'pointerdown', 'input', 'change', 'focusout', 'compositionstart'])
    root.addEventListener(
      type,
      ev => {
        if (!leaving || ev.target.closest?.('a[href]')) return
        if (own && (ev.target === own.el || (type === 'submit' && ev.target.contains(own.el)))) return
        if (writable(ev.target) && for_next(ev, ev.target)) return
        if (type === 'input' || type === 'change' || type === 'focusout' || type === 'compositionstart') return
        const control = ev.target.closest?.(CONTROLS)
        if (type === 'keydown' && (ev.ctrlKey || ev.metaKey || ev.altKey || MOVES.includes(ev.key) || !control)) return
        if (type === 'pointerdown' && !control) return
        ev.preventDefault()
        ev.stopPropagation()
      },
      true,
    )
  let focused_before = null
  if (server) {
    addEventListener('popstate', ev => visit(location.href, ev.state?.y ?? 0))
    root.addEventListener('click', ev => {
      const a = ev.target.closest?.('a[href]')
      if (stopped || !a || ev.defaultPrevented || ev.button || ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey) return
      if (a.target || a.hasAttribute('download') || a.origin !== location.origin || a.hash) return
      ev.preventDefault()
      // A link pressed with the mouse or a finger takes the focus out of the field it was in.
      const field = ev.detail ? focused_before : null
      lent = null
      visit(a.href)
      if (!leaving || !field || !writable(field) || !matchMedia('(hover: hover)').matches) return
      // Back into it, for what is typed at once: an input method works only where there is a field.
      lent = { el: field, link: a }
      field.focus({ preventScroll: true })
    })
    document.addEventListener('pointerdown', () => (focused_before = document.activeElement), true)
  }

  for (const type in EVENTS)
    root.addEventListener(type, ev => {
      if (rendering) return // our own patch took the focus away, not the user
      const names = [`data-v-${EVENTS[type]}`]
      let key = null
      // Enter that confirms an input method's word isn't a keypress for the app.
      if (type === 'keydown') {
        if (ev.isComposing || ev.keyCode === 229) return // Safari says it only by the 229
        if (!ev.shiftKey && !ev.ctrlKey && !ev.altKey && !ev.metaKey) names.unshift((key = `data-v-keydown.${ev.key.toLowerCase()}`))
      }
      for (let el = ev.target; el && el !== root; el = el.parentElement) {
        const name = names.find(n => el.hasAttribute(n))
        if (!name) continue
        // A key the app names does what the app says instead of what it does by itself.
        if (type === 'submit' || name === key) ev.preventDefault()
        const from = type === 'submit' ? [...ev.target.elements] : [ev.target],
          picked = type === 'submit' || type === 'change' ? from.flatMap(f => [...(f.files ?? [])]) : []
        const msg = el.getAttribute(name),
          value = type === 'keydown' && name !== key ? ev.key : (from[0]?.value ?? ''),
          host = owner(el)
        if (type === 'click' && el.matches(PRESSED)) clicked = el
        if (type === 'input') typing_in = ev.target
        if (host) tell(host, msg, value, picked)
        else send(msg, value, type === 'input', picked)
        clicked = typing_in = null
        // So that picking the same file again is a change too. One in a form stays for the form to send.
        if (type === 'change' && picked.length && !ev.target.form?.closest('[data-v-submit]')) ev.target.value = ''
        return
      }
    })
  // A click outside what is open dismisses it, after the click has done what it does. The newest goes first, and with it
  // those under it that are beside it, not around it: one dialog at a time. Where the click went down counts too: a
  // selection that is dragged out of a box is no click outside it.
  let down = [],
    outside = []
  const dismissable = el => el?.isConnected && el.hasAttribute('data-v-dismiss')
  document.addEventListener('pointerdown', ev => (down = ev.composedPath()), true)
  document.addEventListener(
    'click',
    ev => {
      pressed = ev.target.closest?.('button, a[href], input, select, textarea, summary, [tabindex]') ?? pressed
      outside = []
      for (const { el } of layers.toReversed()) {
        const inside = ev.composedPath().includes(el) || (ev.detail && down.includes(el))
        if (inside || !dismissable(el) || outside.some(o => el.contains(o))) break
        outside.push(el)
        if (el.matches(MODAL)) break
      }
    },
    true,
  )
  document.addEventListener('click', () => {
    for (const el of outside.splice(0)) if (dismissable(el)) dismiss(el)
  })
  // Escape dismisses the one the focus is in, or else the newest. A dialog waits for what has opened over it.
  // Which one is settled as the key goes down: the app's own handler may close something before we hear of it.
  let escaped = null
  document.addEventListener(
    'keydown',
    () => {
      const within = layers.findLast(l => l.el.contains(document.activeElement))?.el
      escaped = within && !within.matches(MODAL) && dismissable(within) ? within : layers.at(-1)?.el
    },
    true,
  )
  document.addEventListener('keydown', ev => {
    // One that the app has a use for, as with `@keydown.escape`, is left to it.
    if (ev.defaultPrevented || ev.isComposing) return
    if (ev.key === 'Escape' && dismissable(escaped)) {
      ev.preventDefault()
      dismiss(escaped)
    }
    const dialog = ev.key === 'Tab' && dialog_open()?.el
    if (!dialog) return
    const all = tabbable(dialog),
      at = all.indexOf(document.activeElement),
      end = ev.shiftKey ? 0 : all.length - 1
    // Only at the ends: between them the browser knows the way.
    if (at >= 0 && at !== end) return
    ev.preventDefault()
    ;(all.at(ev.shiftKey ? -1 : 0) ?? dialog).focus()
  })
  // A dialog keeps the focus, but for what has opened over it since.
  document.addEventListener('focusin', ev => {
    const dialog = !rendering && dialog_open()
    if (dialog && !layers.slice(layers.indexOf(dialog)).some(l => l.el.contains(ev.target))) first_in(dialog.el).focus()
  })
  reorder(root, (el, key) => {
    const host = owner(el)
    if (host) tell(host, el.getAttribute('data-v-reorder'), key, [])
    else send(el.getAttribute('data-v-reorder'), key)
  })
  // Only now, with all that a mistake in starting it would call on in place.
  app = run(OPEN)
  // What was typed into the server's page before the app was here to hear it.
  const early = []
  if (server) {
    // Before the program: should it stop over its state, the page is drawn anew at once.
    // The server has left no layout in its page, so all the white space there is stays, as in a `pre`.
    strip(root, true)
    if (run(RESTORE, server_kept) === MISFIT) throw Error(text(WHY))
    for (const el of root.querySelectorAll('input, textarea'))
      if (el.type === 'file' ? el.files.length : el.value !== el.defaultValue)
        early.push([
          el,
          el.value,
          el === document.activeElement && el.selectionStart !== null ? [el.selectionStart, el.selectionEnd] : null,
        ])
  }
  render()
  // What was clicked, sent and typed before now is played a task from now: after what the app's script does right
  // after `mount`, such as sending the app a value those need. What the visitor does before then plays it first, so
  // that the order holds.
  const sent = (server && window.veinHeld?.()) || []
  const FIRST = ['pointerdown', 'keydown', 'beforeinput', 'click']
  let due = true
  const play = ev => {
    if (!due || (ev && !ev.isTrusted)) return
    due = false
    for (const type of FIRST) removeEventListener(type, play, true)
    // What was clicked and sent before now, in order, each with what had been typed by then.
    const typed = new Map()
    const retype = (el, value) => {
      if (!el.isConnected || typed.get(el) === value) return false
      typed.set(el, value)
      el.value = value
      el.dispatchEvent(new Event('input', { bubbles: true }))
      return true
    }
    for (const { el, how, by, typed: fields } of sent) {
      for (const field of fields) retype(...field)
      if (!el.isConnected) continue
      // It was ticked at once: from how it was before, the click ends on what the visitor saw.
      if (how === 'tick') el.checked = !by
      if (how === 'click' || how === 'tick') el.click()
      else if (how === 'submit') el.requestSubmit(by?.isConnected ? by : undefined)
      else el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    }
    for (const [el, value, caret] of early)
      if (el.isConnected && el.type === 'file') el.dispatchEvent(new Event('change', { bubbles: true }))
      else {
        retype(el, value)
        if (caret && el.isConnected && el.value === value) el.setSelectionRange(...caret)
      }
    // The page is the app's now: `vein/test` waits for this.
    window.veinAlive = true
  }
  for (const type of FIRST) addEventListener(type, play, true)
  setTimeout(() => play())
  listen()
  peek()
  document.addEventListener('visibilitychange', listen)
  document.addEventListener('visibilitychange', peek)
  addEventListener('pagehide', () => line?.close())
  // One the browser kept whole and shows again, as on going back, may show what is no longer so, or no longer the
  // visitor's to see: it asks at once.
  addEventListener('pageshow', ev => {
    if (!ev.persisted || !server) return
    listen()
    follow()
  })
  return { send: (msg, value) => send(JSON.stringify(msg), value) }
}

// `@reorder` on a handle inside a keyed row. Dragging it by mouse or finger, or pressing up and down on it,
// reports the key of the row whose place this one takes. The app reorders its own list; this only asks.
function reorder(root, ask) {
  const rowsOf = list => [...list.children].filter(r => r.hasAttribute('data-v-key'))
  root.addEventListener('keydown', ev => {
    const el = ev.target.closest?.('[data-v-reorder]'),
      row = el?.closest('[data-v-key]')
    if (!row || (ev.key !== 'ArrowUp' && ev.key !== 'ArrowDown')) return
    ev.preventDefault()
    const rows = rowsOf(row.parentNode),
      to = rows[rows.indexOf(row) + (ev.key === 'ArrowUp' ? -1 : 1)]
    if (to) {
      ask(el, keyOf(to))
      row.scrollIntoView({ block: 'nearest' })
    }
  })
  root.addEventListener('pointerdown', ev => {
    const el = ev.target.closest?.('[data-v-reorder]'),
      row = el?.closest('[data-v-key]')
    if (!row || ev.button || !ev.isPrimary) return
    ev.preventDefault()
    el.focus({ preventScroll: true, focusVisible: false })
    const list = row.parentNode,
      id = ev.pointerId,
      still = matchMedia('(prefers-reduced-motion: reduce)').matches
    // offsetTop ignores transforms, so rows still sliding into place are measured where they will land.
    const topOf = r => r.offsetTop - (r.offsetParent === list ? 0 : list.offsetTop + list.clientTop)
    const inList = y => y - list.getBoundingClientRect().top - list.clientTop + list.scrollTop
    const grab = inList(ev.clientY) - topOf(row)
    let y = ev.clientY,
      frame
    const follow = () => {
      row.setAttribute('data-v-dragging', '')
      // Kept inside the list: a row carried past the end would stretch what the list can scroll.
      const last = rowsOf(list).at(-1),
        floor = topOf(last) + last.offsetHeight - row.offsetHeight
      row.style.transform = `translateY(${Math.max(0, Math.min(floor, inList(y) - grab)) - topOf(row)}px)`
    }
    const step = () => {
      if (!row.isConnected) return end()
      const box = list.getBoundingClientRect()
      if (y < box.top + 32) list.scrollTop -= 6
      else if (y > box.bottom - 32) list.scrollTop += 6
      const rows = rowsOf(list),
        at = rows.indexOf(row),
        mid = inList(y) - grab + row.offsetHeight / 2
      const middle = r => topOf(r) + r.offsetHeight / 2
      let to = rows.findIndex((r, i) => i < at && mid < middle(r))
      if (to < 0) to = rows.findLastIndex((r, i) => i > at && mid > middle(r))
      if (to >= 0) {
        const before = new Map(rows.map(r => [r, topOf(r)]))
        ask(el, keyOf(rows[to]))
        if (!still)
          for (const [r, was] of before) {
            const by = was - topOf(r)
            if (r !== row && by && r.isConnected)
              r.animate([{ transform: `translateY(${by}px)` }, { transform: 'none' }], { duration: 160, easing: 'cubic-bezier(.2,0,0,1)' })
          }
      }
      follow()
      frame = requestAnimationFrame(step)
    }
    const move = e => {
      if (e.pointerId === id) y = e.clientY
    }
    const end = e => {
      if (e && e.pointerId !== id) return
      cancelAnimationFrame(frame)
      for (const t of ['pointermove', 'pointerup', 'pointercancel']) removeEventListener(t, t === 'pointermove' ? move : end)
      row.removeAttribute('data-v-dragging')
      row.style.transform = ''
      if (!row.getAttribute('style')) row.removeAttribute('style')
    }
    // On the window, not the handle: moving the row in the page would drop a capture on it.
    addEventListener('pointermove', move)
    addEventListener('pointerup', end)
    addEventListener('pointercancel', end)
    frame = requestAnimationFrame(step)
  })
}

const MODAL = '[aria-modal="true"]'
const tabbable = el =>
  [...el.querySelectorAll('a[href], button, input, select, textarea, summary, iframe, [contenteditable], [tabindex]')].filter(
    e => !e.disabled && e.tabIndex >= 0 && (e.checkVisibility?.({ visibilityProperty: true }) ?? true),
  )
// What takes the focus in `el`: what asks for it, the first that can have it, or else `el` itself.
function first_in(el) {
  const first = el.querySelector('[autofocus]') ?? tabbable(el)[0]
  if (!first && !el.hasAttribute('tabindex')) el.tabIndex = -1
  return first ?? el
}

// The content each component holds, by its element: a `vein-s`, which the page's draws patch. It is on the page where the
// component drew `vein.slot`, and kept aside while it draws none.
let held = new WeakMap()
// The content that came with a component's element, as the app drew it.
const slot_of = host => [...host.getElementsByTagName('vein-s')].find(s => s.getAttribute('data-v-s') === host.getAttribute('data-v-c'))

// A component is told from its neighbours by its name, and the content it holds from what is around it.
const keyOf = n =>
  n.nodeType !== 1
    ? null
    : (n.getAttribute('data-v-key') ??
      (n.nodeName === 'VEIN-C' ? `\0${n.getAttribute('data-v-c')}` : n.nodeName === 'VEIN-S' ? '\x01' : null))
// JSX's rule: whitespace that spans a line break is layout of the source, not content. White space as HTML has it, so
// not a no-break space. The server's page is written by the same rule: see `laid_out` in `server.blood`.
const layout = s => s.includes('\n') && !/[^\t\n\f\r ]/.test(s)
const blank = n => n.nodeType === 3 && layout(n.data) && !kept_space.has(n)
// White space from a hole starts with a reference of its own (`template.blood`), and is no layout. Once parsed it looks
// like any other, so the texts that hold some are noted.
const kept_space = new WeakSet()
const REFERENCE = /&#x00(?:0A|20|09|0C);/g,
  MARKED = '\uE002\uE003'
function read_html(t, html) {
  const marked = html.replace(REFERENCE, `${MARKED}$&`)
  t.innerHTML = marked
  if (marked === html) return
  const texts = document.createTreeWalker(t.content, NodeFilter.SHOW_TEXT)
  while (texts.nextNode()) {
    const n = texts.currentNode
    if (!n.data.includes(MARKED)) continue
    n.data = n.data.replaceAll(MARKED, '')
    kept_space.add(n)
  }
}

// Of the render under way: the last `autofocus` element added, the app's lists, whether a row was missing, and the rows
// the app sent as values.
let fresh = null,
  lists = null,
  lost = false,
  drawn = []
// The element whose click is being answered, and the new one that has taken its place, if one had to.
let clicked = null,
  swapped = null
// A button is told by what it does. The one that was clicked is never made into another: the click isn't over, and the
// browser would go on to do what the other one does.
const PRESSED = 'button, a, [role="button"], input[type="button"], input[type="submit"], input[type="reset"]'
const another = (have, want) =>
  have.nodeName !== want.nodeName || ['data-v-click', 'type'].some(a => have.getAttribute?.(a) !== want.getAttribute?.(a))

// A row sent as its values is one of a shape: the fixed text of its HTML, with a value between each two parts. The
// browser parses a shape once, and after that a row is a copy of it, or the element it already is, with its texts and
// attributes set where they differ. No value is parsed as HTML, so none can become markup.
const rowsOn = new WeakMap() // by element: what was last set on it
// Elements where a change of text or attribute means more than the change, or where the parser treats text its own way.
const APART = new Set(['SCRIPT', 'STYLE', 'TEMPLATE', 'TEXTAREA', 'PRE', 'SELECT', 'DETAILS', 'DIALOG', 'IFRAME', 'NOSCRIPT'])
// Where the parser moves text elsewhere unless it is blank.
const TIGHT = new Set(['TABLE', 'THEAD', 'TBODY', 'TFOOT', 'TR', 'COLGROUP'])
// Stands for the n-th value while the browser parses a shape.
const HOLE = /\uE000(\d+)\uE001/

// A row's HTML, to the byte as the app drew it.
const ESCAPED = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }
const whole = ({ shape: { parts }, vals }) =>
  vals.reduce((html, v, i) => html + v.replace(/[&<>"']/g, c => ESCAPED[c]) + parts[i + 1], parts[0])

// A text or attribute of a row: its fixed pieces with the values between.
function compose({ pieces, ix }, vals) {
  let s = pieces[0]
  for (let i = 0; i < ix.length; i++) s += vals[ix[i]] + pieces[i + 1]
  return s
}

// Asks the browser's parser where each value of a shape ends up. Anything but a text or attribute of an element in one
// element with a key, with no keys or lists inside it, is left to be parsed row by row: null.
function compile({ parts }, vals) {
  // A `&` or a carriage return just before a value could make one thing of the two.
  if (parts.some((p, i) => /[\uE000\uE001]/.test(p) || (i < vals.length && /\r$|&#?[a-z0-9]*$/i.test(p)))) return null
  const t = document.createElement('template')
  read_html(
    t,
    parts.reduce((html, part, i) => `${html}\uE000${i - 1}\uE001${part}`),
  )
  const top = [...t.content.childNodes].filter(n => !blank(n)),
    proto = top[0]
  if (top.length !== 1 || proto.nodeType !== 1) return null
  const els = [],
    slots = []
  let found = 0
  // Whether `s` has values in it; if so, `to` is where they go.
  const slot = (s, to) => {
    const split = s.split(HOLE)
    if (split.length < 2) return false
    const ix = split.filter((_, i) => i % 2).map(Number)
    found += ix.length
    slots.push({ ...to, pieces: split.filter((_, i) => !(i % 2)), ix })
    return true
  }
  // `up` is the parent's number, and `at` which of its elements this is.
  const walk = (e, up, at) => {
    const tag = e.nodeName.toUpperCase()
    if (APART.has(tag) || tag.includes('-') || e.hasAttribute('contenteditable') || (up >= 0 && e.hasAttribute('data-v-key'))) return false
    const el = els.length,
      plain = [],
      fixed = new Map(), // texts by the number of elements before them
      holes = new Set() // and where a text has values
    // Where its element is found from: the one before it in the same parent, or else the parent.
    const before = at ? els.findLastIndex(x => x.up === up) : -1
    els.push({ tag: e.nodeName, up, at, before, plain, fixed, holes, count: e.attributes.length, kids: e.children.length })
    for (const { name, value } of [...e.attributes]) {
      if (name.includes('\uE000')) return false
      if (!slot(value, { el, name })) plain.push([name, value])
    }
    let k = 0
    for (const c of [...e.childNodes]) {
      if (c.nodeType === 1) {
        if (!walk(c, el, k++)) return false
      } else if (c.nodeType !== 3) return false
      else if (slot(c.data, { el, k })) {
        if (TIGHT.has(tag)) return false
        holes.add(k)
      } else if (blank(c)) c.remove()
      else fixed.set(k, c.data)
    }
    return true
  }
  // A value that ended up anywhere else, as in a comment or a tag's name, isn't found.
  if (!walk(proto, -1, 0) || found !== vals.length) return null
  const key = slots.find(s => s.el === 0 && s.name === 'data-v-key')
  if (!key) return null
  const shape = {
    // A copy made in the page's own document is filled faster, but there a picture would start to load.
    proto: proto.querySelector('img, video, audio, source, track, object, embed, image, input[type=image]')
      ? proto
      : document.importNode(proto, true),
    els,
    slots,
    key,
    vals,
    focus: elements(els, proto).findIndex(e => e.hasAttribute('autofocus')),
    inputs: els.flatMap((e, i) => (e.tag === 'INPUT' ? [i] : [])),
  }
  put(shape, elements(els, shape.proto), vals, null)
  return shape
}
// The compiled form of a row's shape, or null.
const compiled = ({ shape, vals }) => (shape.made === undefined ? (shape.made = compile(shape, vals)) : shape.made)

// The elements of a row, in the shape's order.
function elements(els, row) {
  const found = [row]
  for (let i = 1; i < els.length; i++) {
    const { up, before } = els[i]
    found.push(before < 0 ? found[up].firstElementChild : found[before].nextElementSibling)
  }
  return found
}

// The same, for an element that may not be of this shape, as one of the server's or one patched from HTML: null if not.
function fitting({ els, slots }, row) {
  const found = []
  for (const [i, { tag, up, at, plain, fixed, holes, count, kids }] of els.entries()) {
    const e = i ? found[up].children[at] : row
    if (e.nodeName !== tag || e.attributes.length !== count || e.children.length !== kids) return null
    if (plain.some(([name, value]) => e.getAttribute(name) !== value)) return null
    let k = 0,
      same = 0
    for (let c = e.firstChild, text = false; c; text = c.nodeType === 3, c = c.nextSibling) {
      if (c.nodeType === 1) k++
      else if (c.nodeType !== 3 || text) return null
      else if (holes.has(k)) continue
      else if (fixed.get(k) !== c.data) return null
      else same++
    }
    if (same !== fixed.size) return null
    found.push(e)
  }
  return slots.every(s => !s.name || found[s.el].hasAttribute(s.name)) ? found : null
}

// Sets the texts and attributes that differ from `was`, or with none from what the elements have.
function put({ slots }, found, vals, was) {
  for (const slot of slots) {
    if (was && slot.ix.every(i => was[i] === vals[i])) continue
    const { el, name, k } = slot,
      e = found[el],
      value = compose(slot, vals)
    if (name) {
      // What differs from last time differs on the element too.
      if (was || e.getAttribute(name) !== value) e.setAttribute(name, value)
      continue
    }
    const next = k ? e.children[k - 1].nextSibling : e.firstChild,
      have = next?.nodeType === 3 ? next : null
    // As `strip` leaves a new element: no text where there would be only layout.
    if (!value || layout(value)) have?.remove()
    else if (!have) e.insertBefore(e.ownerDocument.createTextNode(value), next)
    else if (have.data !== value) have.data = value
  }
}

// A new element for a row whose shape is compiled.
function make({ shape: { made }, vals }) {
  const row = made.proto.cloneNode(true),
    found = elements(made.els, row)
  put(made, found, vals, made.vals)
  rowsOn.set(row, { made, vals, found })
  // A slider holds its value within the limits it has at the time, and those were set one by one.
  for (const i of made.inputs) sync(found[i], found[i])
  if (made.focus >= 0) fresh = found[made.focus]
  return row
}

// Brings the element of a row up to date, and answers whether it could without the row's HTML.
function update(row, { shape: { made }, vals }) {
  let on = rowsOn.get(row)
  if (on?.made === made) put(made, on.found, vals, on.vals)
  else {
    const found = fitting(made, row)
    if (!found) return false
    put(made, found, vals, null)
    rowsOn.set(row, (on = { made, vals, found }))
  }
  on.vals = vals
  for (const i of made.inputs) sync(on.found[i], on.found[i])
  return true
}

const parse = html => {
  const t = document.createElement('template')
  read_html(t, html)
  return [...t.content.childNodes].filter(n => !blank(n))
}

// The app's notes on its lists, as `page.blood` writes them: `vein:2` starts list 2, and `vein=5,3` stands for three
// of its rows, from the sixth as they are on the page. `vein@4` is the fifth row the app sent as values.
const note = n => n.nodeType === 8 && /^vein[:=@]/.test(n.data)
const numbers = n => n.data.slice(5).split(',').map(Number)

// moveBefore keeps focus and running animations; older browsers get insertBefore.
const place = (from, n, at) => (from.moveBefore && n.parentNode === from ? from.moveBefore(n, at) : from.insertBefore(n, at))

// Puts `n` at `at` and answers what comes after it.
function settle(from, n, at) {
  if (n !== at) {
    // One node in the way: send it to the back, so a swap costs two moves and not a thousand.
    if (at && at.nextSibling === n && keyOf(at) !== null) place(from, at, null)
    else place(from, n, at)
  }
  return n.nextSibling
}

// In a `pre`, all white space is content.
function children(from, to, pre = !!from.closest?.('pre')) {
  let at = from.firstChild,
    keyed = null,
    list, // the one being patched
    was = null, // its rows as they were
    now = null // and as they are
  const take = k => {
    if (!keyed) {
      keyed = new Map()
      for (let n = at; n; n = n.nextSibling) if (keyOf(n) !== null) keyed.set(keyOf(n), n)
    }
    const n = keyed.get(k) ?? null
    keyed.delete(k)
    return n
  }
  // A new element goes in here.
  const add = (el, k) => {
    from.insertBefore(el, at)
    if (k !== null) now?.push(el)
  }
  // One node of the HTML: what is on the page for it is patched, or else it goes in itself.
  const one = want => {
    const k = keyOf(want)
    let have = null
    if (k !== null) have = take(k)
    else {
      have = at
      while (have && keyOf(have) !== null) have = have.nextSibling
      if (have && have === clicked && another(have, want)) {
        if (at === have) at = have.nextSibling
        have.remove()
        have = at
        while (have && keyOf(have) !== null) have = have.nextSibling
        // What followed it, moved up; anything else is new here.
        if (have && another(have, want)) have = null
        if (want.nodeType === 1 && want.matches(PRESSED)) swapped = { to: have ?? want, moved: !!have }
      }
    }
    if (!have || have.nodeName !== want.nodeName) {
      strip(want, pre || want.nodeName === 'PRE')
      if (want.nodeType === 1) fresh = (want.hasAttribute('autofocus') ? want : want.querySelector('[autofocus]')) ?? fresh
      return add(want, k)
    }
    at = settle(from, have, at)
    if (k !== null) now?.push(have)
    node(have, want, pre)
  }
  // A row the app sent as values.
  const row = r => {
    // A shape leaves out layout, so in a `pre` a row is parsed by itself.
    const made = !pre && compiled(r)
    if (!made) return parse(whole(r)).forEach(one)
    const k = compose(made.key, r.vals)
    // Most often the row is where it is wanted, and the rest needn't be looked through.
    let have = at && keyOf(at) === k ? at : null
    if (have) keyed?.delete(k)
    else have = take(k)
    if (!have || have.nodeName !== made.proto.nodeName) return add(make(r), k)
    at = settle(from, have, at)
    now?.push(have)
    if (!update(have, r)) node(have, parse(whole(r))[0], pre)
  }
  for (let want = to.firstChild, next; want; want = next) {
    next = want.nextSibling
    if (!pre && blank(want)) continue
    if (!note(want)) one(want)
    else if (want.data[4] === '@') {
      // Only raw HTML that looks like a note names a row there isn't.
      const r = drawn[want.data.slice(5)]
      if (r) row(r)
    } else {
      const [first, count] = numbers(want)
      if (count === undefined) {
        list = first
        was = lists.get(list) ?? []
        lists.set(list, (now = []))
      } else if (!now.length && count === was.length && was[0] === at && was[count - 1].parentNode === from) {
        // All of it, where it was. New rows may follow.
        at = was[count - 1].nextSibling
        lists.set(list, (now = was))
      } else if (count && was[first] === at && was[first + count - 1]?.parentNode === from) {
        // A run of them, where it is wanted: only its ends need looking at.
        for (let i = first; i < first + count; i++) now.push(was[i])
        at = was[first + count - 1].nextSibling
      } else {
        if (first + count > was.length) lost = true
        for (const n of was.slice(first, first + count)) {
          if (n.parentNode !== from) lost = true
          else at = settle(from, n, at)
          now.push(n)
        }
      }
    }
  }
  while (at) {
    const n = at.nextSibling
    at.remove()
    at = n
  }
}

// Patches the content a component holds to what `want`, its element as drawn anew, brings.
function give(host, want) {
  const next = slot_of(want)
  let content = held.get(host) ?? slot_of(host)
  if (!next) {
    content?.replaceChildren()
    return held.delete(host)
  }
  // The component may have placed it in a `pre` of its own.
  const pre = [host, content].some(n => n?.closest('pre'))
  if (content) children(content, next, pre)
  else strip((content = next), pre)
  held.set(host, content)
}

// Readies new elements: takes out layout and notes, makes the rows sent as values, and records the lists in them.
function strip(n, pre = n.nodeName === 'PRE') {
  if (n.nodeName === 'TEXTAREA') return // here a line break is content, and in all of a `pre`
  let now = null
  for (let c = n.firstChild, next; c; c = next) {
    next = c.nextSibling
    if (note(c)) {
      if (c.data[4] === '@') {
        const r = drawn[c.data.slice(5)]
        if (r && !pre && compiled(r)) {
          const el = make(r)
          c.replaceWith(el)
          now?.push(el)
          continue
        }
        const nodes = r ? parse(whole(r)) : []
        c.replaceWith(...nodes)
        next = nodes[0] ?? next
        continue
      }
      const [list, count] = numbers(c)
      if (count === undefined) lists.set(list, (now = []))
      else lost = true
      c.remove()
    } else if (!pre && blank(c)) c.remove()
    else {
      if (keyOf(c) !== null) now?.push(c)
      if (c.firstChild) strip(c, pre || c.nodeName === 'PRE')
    }
  }
}

// A field shows what is drawn, whatever was typed or clicked in it since.
function sync(have, want) {
  const v = want.getAttribute('value')
  if (v !== null && have.value !== v) have.value = v
  have.checked = want.hasAttribute('checked')
}

function node(have, want, pre) {
  if (have.nodeType !== 1) {
    if (have.data !== want.data) have.data = want.data
    return
  }
  // A slot as a component drew it: what is in the one on the page is the giver's.
  if (have.nodeName === 'VEIN-S') return have.setAttribute('style', want.getAttribute('style'))
  for (const { name, value, namespaceURI } of want.attributes)
    if (have.getAttribute(name) !== value)
      // As a drawing's `xlink:href`, which by its name alone would be another attribute.
      if (namespaceURI) have.setAttributeNS(namespaceURI, name, value)
      else have.setAttribute(name, value)
  if (have.attributes.length !== want.attributes.length)
    for (const { name } of [...have.attributes]) if (!want.hasAttribute(name)) have.removeAttribute(name)
  // Patched from HTML, so what was set on it as a row no longer says what it has.
  rowsOn.delete(have)
  // Its inside is the component's own, but for the content it was given.
  if (have.nodeName === 'VEIN-C') return give(have, want)
  if (have.nodeName === 'INPUT') sync(have, want)
  if (have.nodeName === 'TEXTAREA') {
    if (have.value !== want.value) have.value = want.value
    return
  }
  if (have.nodeName === 'SELECT') return choose(have, () => children(have, want, pre))
  children(have, want, pre || have.nodeName === 'PRE')
}

// Patches a `select`. What was chosen stays chosen, by its value, though its choices change, and moving them would
// lose it. The app has its say when it marks another one `selected` than before.
function choose(select, patch) {
  const marked = () => JSON.stringify([...select.options].filter(o => o.defaultSelected).map(o => o.value))
  const before = marked(),
    chosen = [...select.selectedOptions].map(o => [o, o.value])
  patch()
  const all = [...select.options],
    after = marked()
  // Nothing was chosen, as when there were no choices: the browser has picked.
  if (after === before && !chosen.length) return
  const kept = chosen.map(([o, v]) => (all.includes(o) && o.value === v ? o : all.find(x => x.value === v)))
  // Where the app has marked anew, or nothing chosen is left, it is as on a first visit.
  const again = (after !== before && after !== '[]') || (chosen.length > 0 && !kept.some(Boolean))
  for (const o of all) {
    const on = again ? o.defaultSelected : kept.includes(o)
    // In a list of one choice, taking the mark off one would pick another in between.
    if (select.multiple || on) o.selected = on
  }
  // None of its own to go back to: the first, as the browser would have it.
  if (!select.multiple && again && after === '[]') select.selectedIndex = all.findIndex(o => !o.matches(':disabled'))
}

// vein's browser half: load the app, patch the page to match the HTML it draws, send events back.
const enc = new TextEncoder(),
  dec = new TextDecoder()
// What the browser fires, and the name an app writes. focusout is blur that reaches the root.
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
  SENDING = 16
const MISFIT = 1

// With `{ kept, act, data, call, live }`, `root` already holds the page the server drew from `kept` (its saved
// state, a list of texts): the app starts from the same state, finds nothing to change, and just begins to listen.
// `upload` is where files go. `live` keeps a connection open on which the server says when to look for changes made elsewhere; leave it out for none.
// Without a server, `call` may be a function that answers the app's server functions in its place; its second
// argument finds the file behind an id.
export async function mount(root, wasm, { call, ...rest } = {}) {
  const server = rest.kept === undefined ? null : rest
  const {
    instance: { exports: e },
  } = await WebAssembly.instantiate(await (await fetch(wasm)).arrayBuffer(), {})
  e.__wasm_call_ctors?.()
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

  const run = (op, a = '', b = '') => {
    const x = put(a),
      y = put(b),
      answer = e.vein(op, app, ...x, ...y, 0, 0)
    drop(x)
    drop(y)
    return op === OPEN ? answer : Number(answer)
  }
  // Runs an op that answers with a text.
  const text = op => read(run(op))
  const read = n => {
    if (!n) return ''
    const p = e.blood_alloc(n, 16) >>> 0
    if (!p) throw Error('out of memory')
    e.vein(READ, app, 0, 0, 0, 0, p, n)
    const s = dec.decode(new Uint8Array(e.memory.buffer, p, n))
    e.blood_free(p, n)
    return s
  }
  let app = 0n
  app = run(OPEN)

  // What is on the page now, list by list: the rows a note from the app can stand for.
  const rows = new Map()
  // Answers whether a new `autofocus` element took the focus.
  function render() {
    const n = run(HTML)
    if (!n) return
    const focused = document.activeElement,
      row = root.contains(focused) && focused.closest('[data-v-key]')
    const up = []
    for (let n = focused; row && n !== row; n = n.parentElement) up.push(n.parentElement)
    fresh = null
    lists = rows
    lost = false
    rendering = true
    try {
      tpl.innerHTML = read(n - 1)
      children(root, tpl.content)
      // A row the app left out isn't where it was, as when the element around its list was replaced.
      if (lost) {
        tpl.innerHTML = read(run(HTML, 'whole') - 1)
        children(root, tpl.content)
      }
    } finally {
      rendering = false
    }
    // A new `autofocus` element takes the focus. If the focused one was replaced, what replaced it in its row does.
    const next =
      fresh ??
      (row?.isConnected && !focused.isConnected
        ? up.find(n => n.isConnected)?.querySelector('button, input, select, textarea, a[href]')
        : null)
    const asked = next !== null && next === fresh
    fresh = null
    if (next) {
      next.focus({ preventScroll: true })
      if (next.nodeName === 'INPUT') next.select()
      if (next.nodeName === 'TEXTAREA') next.setSelectionRange(next.value.length, next.value.length)
      return asked
    }
    // Moving an element drops its focus in browsers without moveBefore.
    if (focused !== document.activeElement && focused?.isConnected && root.contains(focused)) focused.focus({ preventScroll: true })
  }
  function send(msg, value = '', typing = false, picked = []) {
    if (picked.length) run(FILES, JSON.stringify(picked.map(name)))
    run(SEND, msg, value)
    render()
    if (server && run(SAVES, msg)) keep(msg, value, typing)
    for (const c of JSON.parse(text(CALLS) || '[]')) {
      const has = [...files.keys()].filter(id => c.args.some(a => a.includes(`"${id}"`)))
      if (has.length && server) upload(c, has)
      else waiting.push({ call: c })
    }
    post()
  }

  // The files picked on this page, by the id that stands for each in the app.
  const files = new Map()
  let named = 0
  function name(blob) {
    const file = { id: `file-${++named}-${Math.random().toString(36).slice(2)}`, name: blob.name, kind: blob.type, size: blob.size }
    files.set(file.id, { file, blob })
    return file
  }
  // Sends a call's files, then the call, with each file under the id the server gave it. Saves go on meanwhile.
  const sending = new Set()
  function progress() {
    run(SENDING, JSON.stringify([...sending]))
    render()
  }
  async function upload(c, has) {
    const path = here,
      items = has.map(id => ({ ...files.get(id), to: null, now: { path: path.split('?')[0], file: files.get(id).file, sent: 0 } }))
    for (const i of items) sending.add(i.now)
    progress()
    for (const i of items) if (!(i.to = await transfer(i, path))) break
    for (const i of items) sending.delete(i.now)
    progress()
    if (items.some(i => !i.to)) {
      for (const i of items) if (i.to) giveUp(i.to)
      return reply(c, null)
    }
    const args = c.args.map(a => items.reduce((a, i) => a.replaceAll(`"${i.file.id}"`, `"${i.to}"`), a))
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
  function reply(c, answer) {
    run(REPLY, JSON.stringify(c), answer ? JSON.stringify(answer) : '')
    render()
  }
  // Sends once. No answer means it may or may not have run, so whether to send it again is the app's choice.
  async function hit(url, body, by = me) {
    try {
      const r = await fetch(url, {
        method: 'POST',
        keepalive: true,
        headers: { 'content-type': 'application/json', 'x-vein-by': by },
        body: JSON.stringify(body),
      })
      return r.ok ? await r.json() : null
    } catch {
      return null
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
    if (run(op, JSON.stringify(kept)) === MISFIT) {
      location.reload()
      return false
    }
    document.title = title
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
        const { call: c, as = c, files: sent = [], from: path = here, msg, value } = waiting[0],
          // Its files took so long that another page is open. The server isn't told who asks, or it would take this for
          // the page the call came from; what it answers about that page is of no use here.
          away = path !== here
        const d = !c
          ? await hit(server.act, { path, msg, value })
          : typeof call === 'function'
            ? { answer: await call(c, id => files.get(id)?.blob) }
            : await hit(call, { path, call: as, files: sent }, away ? '' : me)
        waiting.shift()
        if (away) {
          reply(c, d?.answer)
          behind = true
          continue
        }
        if (d?.at) last = d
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
        else if (d?.broke) behind = true
        else {
          to = d?.to ?? to
          gone = d?.gone ?? gone
        }
      } else if (last) document.title = last.title || document.title
    } while (waiting.length)
    posting = false
    for (const [msg, value] of failed) run(FAILED, msg, value)
    if (failed.length || stale) render()
    // One that seems to have failed may have run.
    if (failed.length && server?.live) behind = true
    for (const go of idle.splice(0)) go(!failed.length)
    // A link clicked meanwhile wins over what the save says about the page it leaves.
    if (leaving) return
    if (to) visit(to)
    else if (gone)
      location.reload() // removed on another device
    else if (behind) follow()
  }
  // The state of the page at `path`, or null when the server can't be reached. `broke`: the app stopped while loading it.
  // With the mark `at` of what this page has, the answer leaves out a state that is the same.
  // One that never comes counts as none: a page that waited for it would show no changes any more.
  async function load(path, at = '') {
    try {
      const signal = AbortSignal.timeout(20_000)
      const r = await fetch(server.data, { signal, headers: { 'x-vein-path': path, 'x-vein-at': at, 'x-vein-by': me } })
      if (r.headers.get('x-vein-broke')) return { broke: true }
      return r.ok ? await r.json() : null
    } catch {
      return null
    }
  }
  const idle = [],
    saved = () => (posting ? new Promise(go => idle.push(go)) : true)

  // Changes made elsewhere. The server only says that there are some; the page then fetches its state if it differs
  // from its own, and gives way to anything the user does meanwhile.
  const me = Array.from(crypto.getRandomValues(new Uint32Array(4)), n => n.toString(36)).join('')
  let line = null,
    behind = false,
    following = false,
    again = () => {},
    leaving = false,
    off = false, // to an address that is no page of the app, which nothing here may get in the way of
    turn = 0 // counts saves and visits: what was fetched before one is out of date after it
  async function follow() {
    behind = true
    if (following) return again()
    following = true
    let pause = 2000
    // A save or a visit under way comes first, and starts this again when it is done.
    while (behind && !posting && !leaving) {
      behind = false
      const mine = turn,
        d = await load(here, text(MARK))
      if (mine !== turn || leaving) behind = true
      else if (d?.kept) {
        if (fill(RESTORE, d)) render()
      } else if (d && off && (d.to || d.gone)) {
        behind = true
        break
      } else if (d?.to) visit(d.to)
      // Asking again would stop the app again. Loaded whole, it shows what the app says of that.
      else if (d?.gone || d?.broke) location.reload()
      else if (!d) {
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
  function listen() {
    line?.close()
    line = null
    if (!server?.live || document.visibilityState === 'hidden') return
    const mine = (line = new EventSource(`${server.live}?${new URLSearchParams({ page: here, by: me, at: text(MARK) })}`))
    mine.onmessage = follow
    // Opened anew rather than by the browser, which would tell the server what this page had at first and not what it
    // has now. Not all at once: every open page loses its line when a server restarts.
    mine.onerror = () => {
      mine.close()
      setTimeout(() => line === mine && listen(), 1000 + Math.random() * 2000)
    }
  }

  function stay() {
    leaving = false
    going()
    if (behind) follow()
  }

  // Goes to another page of the app: fetches only its data and draws it here. Anything unsaved is saved
  // first, or the new page would load without it; if that fails, a link stays here, where the app has said so.
  // The last page asked for wins.
  const address = () => location.pathname + location.search
  let here = address(),
    asked = 0
  // Tells the app which page is on its way, or that none is.
  function going(path = '') {
    run(GOING, path)
    render()
  }
  async function visit(href, y, hops = 0) {
    const mine = ++asked
    const url = new URL(href, location.href),
      path = url.pathname + url.search
    let d = null
    leaving = true
    off = false
    going(path)
    do {
      const ok = await saved()
      if (mine !== asked) return
      if (!ok && y === undefined) return stay()
      d = await load(path)
      if (mine !== asked) return
    } while (posting)
    if (d?.to && hops < 10) return visit(d.to, y, hops + 1)
    if (d?.kept == null) {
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
    here = address()
    turn++
    leaving = false
    files.clear()
    run(GOING)
    const taken = fill(VISIT, d) && render()
    listen()
    scrollTo(0, y ?? 0)
    // The title takes the focus, so that a screen reader says where this is, unless the page has a field for it. On a
    // touch screen that field would bring up the keyboard over a page nobody has read yet.
    const h = root.querySelector('h1')
    if (h && !(taken && matchMedia('(hover: hover)').matches)) {
      h.tabIndex = -1
      h.focus({ preventScroll: true, focusVisible: false })
    }
  }
  if (server) {
    addEventListener('popstate', ev => visit(location.href, ev.state?.y ?? 0))
    root.addEventListener('click', ev => {
      const a = ev.target.closest?.('a[href]')
      if (!a || ev.defaultPrevented || ev.button || ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey) return
      if (a.target || a.hasAttribute('download') || a.origin !== location.origin || a.hash) return
      ev.preventDefault()
      visit(a.href)
    })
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
        send(el.getAttribute(name), type === 'keydown' && name !== key ? ev.key : (from[0]?.value ?? ''), type === 'input', picked)
        // So that picking the same file again is a change too. One in a form stays for the form to send.
        if (type === 'change' && picked.length && !ev.target.form?.closest('[data-v-submit]')) ev.target.value = ''
        return
      }
    })
  reorder(root, (el, key) => send(el.getAttribute('data-v-reorder'), key))
  // What was typed into the server's page before the app was here to hear it.
  const early = []
  if (server) {
    if (run(RESTORE, JSON.stringify(server.kept)) === MISFIT) throw Error('the page and the app are different versions')
    strip(root)
    for (const el of root.querySelectorAll('input, textarea'))
      if (el.type === 'file' ? el.files.length : el.value !== el.defaultValue)
        early.push([
          el,
          el.value,
          el === document.activeElement && el.selectionStart !== null ? [el.selectionStart, el.selectionEnd] : null,
        ])
  }
  render()
  for (const [el, value, caret] of early)
    if (el.isConnected && el.type === 'file') el.dispatchEvent(new Event('change', { bubbles: true }))
    else if (el.isConnected) {
      el.value = value
      el.dispatchEvent(new Event('input', { bubbles: true }))
      if (caret) el.setSelectionRange(...caret)
    }
  listen()
  document.addEventListener('visibilitychange', listen)
  addEventListener('pagehide', () => line?.close())
  addEventListener('pageshow', ev => ev.persisted && listen())
  return { send: (msg, value) => send(JSON.stringify(msg), value) }
}

// `@reorder` on a handle inside a keyed row. Dragging it by mouse or finger, or pressing up and down on it,
// reports the key of the row whose place this one takes. The app reorders its own list; this only asks.
function reorder(root, ask) {
  const rowsOf = list => [...list.children].filter(r => keyOf(r) !== null)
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

const keyOf = n => (n.nodeType === 1 ? n.getAttribute('data-v-key') : null)
// JSX's rule: whitespace that spans a line break is layout of the source, not content.
const blank = n => n.nodeType === 3 && n.data.includes('\n') && !n.data.trim()

// Of the render under way: the last `autofocus` element added, the app's lists, and whether a row was missing.
let fresh = null,
  lists = null,
  lost = false

// The app's notes on its lists, as `page.blood` writes them: `vein:2` starts list 2, and `vein=5,3` stands for three
// of its rows, from the sixth as they are on the page.
const note = n => n.nodeType === 8 && /^vein[:=]/.test(n.data)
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

function children(from, to) {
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
  for (let want = to.firstChild, next; want; want = next) {
    next = want.nextSibling
    if (blank(want)) continue
    if (note(want)) {
      const [first, count] = numbers(want)
      if (count === undefined) {
        list = first
        was = lists.get(list) ?? []
        lists.set(list, (now = []))
      } else if (!now.length && count === was.length && was[0] === at && was[count - 1].parentNode === from) {
        // All of it, where it was. New rows may follow.
        at = was[count - 1].nextSibling
        lists.set(list, (now = was))
      } else {
        if (first + count > was.length) lost = true
        for (const n of was.slice(first, first + count)) {
          if (n.parentNode !== from) lost = true
          else at = settle(from, n, at)
          now.push(n)
        }
      }
      continue
    }
    const k = keyOf(want)
    let have = null
    if (k !== null) have = take(k)
    else {
      have = at
      while (have && keyOf(have) !== null) have = have.nextSibling
    }
    if (!have || have.nodeName !== want.nodeName) {
      strip(want)
      if (want.nodeType === 1) fresh = (want.hasAttribute('autofocus') ? want : want.querySelector('[autofocus]')) ?? fresh
      from.insertBefore(want, at)
      if (k !== null) now?.push(want)
      continue
    }
    at = settle(from, have, at)
    if (k !== null) now?.push(have)
    node(have, want)
  }
  while (at) {
    const n = at.nextSibling
    at.remove()
    at = n
  }
}

// Readies new elements: takes out layout and notes, and records the lists in them.
function strip(n) {
  if (n.nodeName === 'TEXTAREA' || n.nodeName === 'PRE') return // here a line break is content
  let now = null
  for (let c = n.firstChild, next; c; c = next) {
    next = c.nextSibling
    if (note(c)) {
      const [list, count] = numbers(c)
      if (count === undefined) lists.set(list, (now = []))
      else lost = true
      c.remove()
    } else if (blank(c)) c.remove()
    else {
      if (keyOf(c) !== null) now?.push(c)
      if (c.firstChild) strip(c)
    }
  }
}

function node(have, want) {
  if (have.nodeType !== 1) {
    if (have.data !== want.data) have.data = want.data
    return
  }
  for (const { name, value } of want.attributes) if (have.getAttribute(name) !== value) have.setAttribute(name, value)
  if (have.attributes.length !== want.attributes.length)
    for (const { name } of [...have.attributes]) if (!want.hasAttribute(name)) have.removeAttribute(name)
  if (have.nodeName === 'INPUT') {
    const v = want.getAttribute('value')
    if (v !== null && have.value !== v) have.value = v
    have.checked = want.hasAttribute('checked')
  }
  if (have.nodeName === 'TEXTAREA') {
    if (have.value !== want.value) have.value = want.value
    return
  }
  children(have, want)
}

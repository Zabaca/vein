// `vein dev`: save a file and the browser shows it.
// It stands in front of the app's server on its port. After a save it builds both halves, starts the new server next to
// the old one, and switches over once that answers, so a mistake leaves the last working version up.
import { watch, mkdirSync, rmSync, copyFileSync, readdirSync } from 'fs'
import { basename, dirname, join } from 'path'
import { members, packages, samePin, Stop } from './app.mjs'
import { command, halves, native, root, wasm as browser } from './blood.mjs'
import { refusal, whichHole } from './templates.mjs'
import { where } from './where.mjs'

// `app` is the app's folder, `web` its folder of browser files, `page` and `server` the names of its two packages.
export function dev({ app, page, server, web, port, database }) {
  const out = join(app, 'dev-out'),
    dbDir = dirname(database),
    own = join(root, 'web')
  rmSync(out, { recursive: true, force: true })
  mkdirSync(out)
  // The server's own folder of browser files. It stays empty, since they are answered here, and is not where the database is.
  const none = join(out, 'none')
  mkdirSync(none)

  const session = Date.now().toString(36)
  let build = 0,
    css = 0,
    error = null,
    current = null,
    wasm = null,
    marks = ''
  const pages = new Set(),
    servers = new Set(),
    said = new TextEncoder()
  const state = () => said.encode(`data: ${JSON.stringify({ build: session + build, css, error })}\n\n`)
  const tell = () => {
    for (const p of pages)
      try {
        p.enqueue(state())
      } catch {
        pages.delete(p)
      }
  }

  const digest = async f => Bun.hash(await Bun.file(f).arrayBuffer()).toString(36)
  const freePort = () => {
    const s = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Response() }),
      n = s.port
    s.stop(true)
    return n
  }

  async function start(file) {
    const n = freePort()
    const p = Bun.spawn([...command(file), String(n), basename(database), none], { cwd: dbDir, stdout: 'ignore', stderr: 'pipe' })
    servers.add(p)
    p.exited.then(() => servers.delete(p))
    let text = ''
    const heard = (async () => {
      for await (const c of p.stderr) {
        const more = new TextDecoder().decode(c)
        text = (text + more).slice(-4000)
        // What the app's server says, such as why a SQL statement failed. Its own port is nobody's business.
        process.stderr.write(more.replace(/^listening on .*\n/gm, ''))
      }
    })()
    for (let i = 0; i < 200 && p.exitCode === null && !p.signalCode; i++) {
      try {
        await fetch(`http://127.0.0.1:${n}/_vein/ready`)
        // All it said, once it has stopped. Something it started may hold the pipe open, so not for long.
        const words = () => Promise.race([heard, Bun.sleep(500)]).then(() => text)
        return { p, words, url: `http://127.0.0.1:${n}` }
      } catch {
        await Bun.sleep(25)
      }
    }
    p.kill()
    await Bun.sleep(20)
    throw Error('The new server did not start.\n' + text)
  }

  // The app's server ended by itself, as a trap in the app ends it. The next change of a file starts it again.
  let stopped = false
  async function lost(server) {
    await server.p.exited
    // One that a newer version has taken over from.
    if (current !== server) return
    current = null
    marks = ''
    stopped = true
    const trap = (await server.words()).match(/^blood trap: .*$/gm)?.at(-1)
    error = `The app stopped: ${trap ?? `exit ${server.p.signalCode ?? server.p.exitCode}`}\nIt starts again at the next change of a file.`
    console.log(`\n${error}\n`)
    tell()
  }

  async function make() {
    const from = performance.now(),
      flags = ['--dev']
    // A change to a package.blood can change what is needed, and which Vein is named.
    samePin(app)
    await packages(app)
    const refused = refusal(app)
    if (refused) {
      error = refused
      console.log(`\n${error}\n`)
      return tell()
    }
    const [w, s] = await halves(
      // With the names of its functions, so that a mistake that stops the page can say which it was in.
      () => browser(page, join(out, 'app.wasm'), { cwd: app, flags: [...flags, '--symbols'] }),
      () => native(server, join(out, 'server'), { cwd: app, flags }),
    )
    const built = performance.now(),
      took = () => ((performance.now() - from) / 1000).toFixed(1) + ' s'
    if (w.code || s.code) {
      // A mistake in shared code breaks both the same way.
      const said = [...new Set([w.code && w.text, s.code && s.text].filter(Boolean))].join('\n\n')
      error = whichHole(said, app) || 'The build failed without saying why.'
      console.log(`\n${error}\n`)
      return tell()
    }
    const now = (await digest(join(out, 'app.wasm'))) + (await digest(join(out, 'server')))
    if (now !== marks) {
      // A name of its own: macOS refuses to run a program whose file was overwritten while it ran.
      const name = `server-${build + 1}`
      rmSync(join(out, name), { force: true })
      copyFileSync(join(out, 'server'), join(out, name))
      let next
      try {
        next = await start(join(out, name))
      } catch (e) {
        error = e.message
        console.log(`\n${error}\n`)
        return tell()
      }
      const old = current
      wasm = await Bun.file(join(out, 'app.wasm')).arrayBuffer()
      current = next
      marks = now
      stopped = false
      build++
      lost(next)
      // Requests the old one is still answering get to finish.
      if (old) setTimeout(() => old.p.kill(), 1000)
      for (const f of readdirSync(out)) if (/^server-/.test(f) && Number(f.slice(7)) < build - 1) rmSync(join(out, f))
    }
    error = null
    console.log(`ready in ${took()} (${((built - from) / 1000).toFixed(1)} s of it building)`)
    tell()
  }
  let making = false,
    again = false
  async function remake() {
    if (making) {
      again = true
      return
    }
    making = true
    do {
      again = false
      try {
        await make()
      } catch (e) {
        error = e instanceof Stop ? e.message : String(e?.stack ?? e)
        console.log(error)
        tell()
      }
    } while (again)
    making = false
  }
  const soon = (ms, go) => {
    let t
    return () => {
      clearTimeout(t)
      t = setTimeout(go, ms)
    }
  }

  // In the page: says what went wrong, or shows the new version, with half-typed text put back.
  const client = `{
const mine = document.currentScript.dataset, key = 'vein-dev', fields = () => [...document.querySelectorAll('input, textarea')]
const id = f => f.name || f.getAttribute('aria-label') || f.placeholder
try {
  const was = JSON.parse(sessionStorage.getItem(key) ?? 'null'); sessionStorage.removeItem(key)
  if (was?.at === location.href) for (const f of fields()) for (const w of was.fields) if (w.id === id(f) && w.tag === f.tagName) {
    if (w.value !== undefined && w.value !== f.value) f.value = w.value
    if (w.on) { f.focus({ preventScroll: true }); f.setSelectionRange(...w.on) }
  }
} catch {}
const box = document.createElement('pre')
box.id = 'vein-dev-error'; box.setAttribute('role', 'alert')
box.style.cssText = 'position:fixed;inset:auto 0 0;z-index:99999;margin:0;max-height:60vh;overflow:auto;padding:16px;background:#1d1b1a;color:#ffb4b8;font:13px/1.5 ui-monospace,monospace;white-space:pre-wrap;border-top:3px solid #ff6b72'
let built = null, mistake = null
const show = () => {
  box.textContent = built ?? mistake ?? ''
  if (box.textContent) document.body.append(box); else box.remove()
}
window.veinWhere = (fn, method) => fetch('/_dev/where?' + new URLSearchParams({ fn, method })).then(r => r.text())
addEventListener('vein-mistake', e => { mistake = e.detail; show() })
new EventSource('/_dev/events').onmessage = e => {
  const s = JSON.parse(e.data)
  if (s.build !== mine.build && !s.error) {
    const save = fields().filter(f => f.type !== 'password' && f.type !== 'file').map(f => ({ id: id(f), tag: f.tagName, value: f.name && /^(text|search|email|url|tel|number|textarea)$/.test(f.type) ? f.value : undefined, on: f === document.activeElement ? [f.selectionStart, f.selectionEnd] : undefined }))
    try { sessionStorage.setItem(key, JSON.stringify({ at: location.href, fields: save })) } catch {}
    return location.reload()
  }
  if (String(s.css) !== mine.css) { mine.css = s.css; for (const l of document.querySelectorAll('link[rel=stylesheet]')) l.href = l.href.split('?')[0] + '?' + s.css }
  built = s.error
  show()
}}`
  const tag = () => `<script src="/_dev/client.js" data-build="${session + build}" data-css="${css}"></script>`
  const plain = { 'cache-control': 'no-store' }

  Bun.serve({
    port,
    hostname: '127.0.0.1',
    idleTimeout: 0,
    // A program's socket goes on to the server. When a new version takes over, both ends close and the program connects again.
    websocket: {
      idleTimeout: 0,
      open(ws) {
        const { up, early } = ws.data
        up.onmessage = e => ws.send(e.data)
        up.onclose = e => ws.close(e.code === 1006 ? 1012 : e.code, e.reason)
        for (const text of early) ws.send(text)
        if (up.readyState > 1) ws.close(1012)
      },
      message: (ws, text) => ws.data.up.send(text),
      close: ws => ws.data.up.close(),
    },
    async fetch(req, self) {
      // Another site can point its own name at this machine, and would then count as this one.
      if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(req.headers.get('host') ?? '')) return new Response(null, { status: 421 })
      const url = new URL(req.url)
      if (url.pathname === '/_dev/client.js') return new Response(client, { headers: { ...plain, 'content-type': 'text/javascript' } })
      if (url.pathname === '/_dev/where')
        return new Response(where(app, url.searchParams.get('fn') ?? '', url.searchParams.get('method') ?? ''), { headers: plain })
      if (url.pathname === '/_dev/events') {
        let mine
        return new Response(
          new ReadableStream({
            start(c) {
              mine = c
              pages.add(c)
              c.enqueue(state())
            },
            cancel() {
              pages.delete(mine)
            },
          }),
          { headers: { ...plain, 'content-type': 'text/event-stream' } },
        )
      }
      const file = url.pathname.match(/^\/_vein\/files\/([\w.-]+)$/)?.[1]
      if (file === `${page}.wasm` && wasm) return new Response(wasm, { headers: { ...plain, 'content-type': 'application/wasm' } })
      if (file)
        // Vein's own copy comes first, so an app's file of the same name doesn't stand in for it.
        for (const f of [join(own, file), ...(web ? [join(web, file)] : [])])
          if (await Bun.file(f).exists()) return new Response(Bun.file(f), { headers: plain })
      const wait = () =>
        new Response(
          `<!doctype html><meta charset="utf-8"><title>${stopped ? 'Stopped' : 'Building'}</title><body style="font:16px system-ui;padding:48px">${stopped ? 'The app stopped.' : 'Building the first version…'}${tag()}`,
          { status: 503, headers: { ...plain, 'content-type': 'text/html' } },
        )
      if (!current) return wait()
      if (req.headers.get('upgrade')?.toLowerCase() === 'websocket') {
        const headers = {}
        for (const h of ['host', 'origin', 'cookie', 'authorization']) if (req.headers.has(h)) headers[h] = req.headers.get(h)
        const up = new WebSocket(current.url.replace('http', 'ws') + url.pathname + url.search, { headers }),
          early = []
        up.onmessage = e => early.push(e.data)
        const open = await new Promise(done => {
          up.onopen = () => done(true)
          up.onerror = up.onclose = () => done(false)
        })
        if (!open || req.signal.aborted) up.close()
        if (!open) return new Response('The app refused this socket.', { status: 401 })
        if (self.upgrade(req, { data: { up, early } })) return undefined
        up.close()
        return new Response(null, { status: 400 })
      }
      const body = req.body ? await req.arrayBuffer() : undefined
      let r
      try {
        r = await fetch(current.url + url.pathname + url.search, {
          method: req.method,
          headers: req.headers,
          body,
          redirect: 'manual',
          signal: req.signal,
        })
      } catch {
        return new Response("The app's server stopped answering.", { status: 502 })
      }
      if (!r.headers.get('content-type')?.startsWith('text/html')) return new Response(r.body, { status: r.status, headers: r.headers })
      const headers = new Headers(r.headers)
      headers.delete('content-length')
      return new Response(
        (await r.text()).replace('</body>', () => tag() + '</body>'),
        { status: r.status, headers },
      )
    },
  })
  const code = soon(50, remake),
    look = soon(30, () => {
      css++
      tell()
      if (stopped) code()
    }),
    scripts = soon(30, () => {
      build++
      tell()
      if (stopped) code()
    })
  const source = (_, f) => {
    if (/\.blood$/.test(f ?? '')) code()
  }
  for (const d of members(app)) watch(d, { recursive: true }, source)
  // workspace.blood, when no package is there.
  if (!members(app).includes(app)) watch(app, source)
  for (const d of web ? [web, own] : [own])
    watch(d, (_, f) => {
      if (/\.css$/.test(f ?? '')) look()
      else if (/\.js$/.test(f ?? '')) scripts()
    })
  for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => process.exit(0))
  process.on('exit', () => {
    for (const p of servers) p.kill()
  })
  console.log(`http://127.0.0.1:${port}/`)
  remake()
}

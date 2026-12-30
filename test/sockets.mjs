// Programs connected over a WebSocket, to the test app (test/probe), also when the other end breaks the rules.
import { connect } from 'net'
import { command } from '../tools/blood.mjs'
import { answers, out, port, serve } from './lib.mjs'

const cwd = out + '/probe',
  PORT = await port(27861),
  OFF = await port(27862),
  u = `http://127.0.0.1:${PORT}/`
let bad = 0
const ok = (n, c, x = '') => {
  if (!c) bad++
  console.log(c ? 'ok  ' : 'FAIL', n, c ? '' : x)
}
const until = async (f, ms = 5000) => {
  for (const end = Date.now() + ms; Date.now() < end; await Bun.sleep(5)) if (await f()) return true
  return false
}
const start = async (port, ...more) => {
  const srv = serve([...command('./probeserver'), String(port), 'none.db', 'files', ...more], { cwd })
  await answers(srv, `http://127.0.0.1:${port}/`)
  return srv
}
const srv = await start(PORT),
  off = await start(OFF, 'no-sockets')

const post = (path, body) => fetch(u + path, { method: 'POST', body })
// A connected program, and all that it has heard.
const listen = async (name, watch) => {
  const ws = new WebSocket(u.replace('http', 'ws') + 'socket' + (watch ? '?watch=' + watch : ''), {
    headers: { authorization: 'Bearer ' + name },
  })
  const a = { ws, heard: [], closed: null }
  ws.onmessage = e => a.heard.push(e.data)
  ws.onclose = e => (a.closed = e.code)
  a.hears = text => until(() => a.heard.includes(text))
  await until(() => a.heard.length || a.closed)
  return a
}
const handshake = (headers, port = PORT) =>
  'GET /socket HTTP/1.1\r\n' +
  Object.entries({
    host: `127.0.0.1:${port}`,
    connection: 'Upgrade',
    upgrade: 'websocket',
    'sec-websocket-version': 13,
    'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==',
    ...headers,
  })
    .map(([k, v]) => `${k}: ${v}\r\n`)
    .join('') +
  '\r\n'
// The status a handshake is answered with.
const status = (headers, port = PORT) =>
  new Promise(done => {
    const s = connect(port, '127.0.0.1', () => s.write(handshake(headers, port)))
    s.on('data', d => (done(Number(String(d).split(' ')[1])), s.destroy()))
    s.on('error', () => done(0))
    s.setTimeout(3000, () => (done(0), s.destroy()))
  })
const auth = { authorization: 'Bearer ann' }

ok(
  'no socket without a key, or from another website',
  (await status({})) === 401 &&
    (await status({ ...auth, origin: 'https://evil.test' })) === 403 &&
    (await status({ ...auth, 'sec-websocket-key': 'x' })) === 400 &&
    (await status({ ...auth, 'sec-websocket-version': 8 })) === 426 &&
    (await status(auth)) === 101 &&
    (await status({ ...auth, origin: `http://127.0.0.1:${PORT}` })) === 101,
)
ok('and none at all unless the server has sockets on', (await status(auth, OFF)) === 404, await status(auth, OFF))
ok(
  'a strange key is refused, and the server goes on',
  (await status({ authorization: Buffer.from('Beareré').toString('latin1') })) === 401 && (await fetch(u)).ok,
)

// connect, news and heard
const ann = await listen('ann'),
  bob = await listen('bob'),
  other = await listen('cy', 'y')
ok('a program is let in, and sent what is new', ann.heard.join() === 'hello ann' && other.heard.join() === 'hello cy', ann.heard)
ann.ws.send('echo this')
ok('what it says is answered', await ann.hears('echo this'), ann.heard)
ann.ws.send('hi')
ok('and those that watch what it changed hear of it', (await bob.hears('said ann: hi')) && (await ann.hears('said ann: hi')), bob.heard)
await post('say', 'from a route')
await bob.hears('said from a route')
await Bun.sleep(200)
ok(
  'one that does not watch x hears nothing of it',
  bob.heard.join() === 'hello bob,said ann: hi,said from a route' && other.heard.join() === 'hello cy',
  other.heard,
)

// hanging up
bob.ws.send('go')
await until(() => bob.closed)
ok('one whose message is answered with none is hung up on', bob.closed === 1008 && ann.closed === null, [bob.closed, ann.closed])
const out1 = await listen('out')
await post('ban', 'out')
await until(() => out1.closed)
ok('and so is one that `news` answers none', out1.closed === 1008 && ann.closed === null, [out1.closed, ann.closed])

// Raw bytes after a good handshake, and the code the server hangs up with.
const raw = bytes =>
  new Promise(done => {
    let all = Buffer.alloc(0)
    const s = connect(PORT, '127.0.0.1', () => s.write(handshake(auth)))
    let open = false
    s.on('data', d => {
      all = Buffer.concat([all, d])
      if (!open && all.includes('\r\n\r\n')) {
        open = true
        for (const x of bytes) s.write(x)
      }
    })
    const end = () => {
      const at = all.lastIndexOf(Buffer.from([0x88, 2]))
      done(at < 0 ? 'none' : all.readUInt16BE(at + 2))
    }
    s.on('close', end)
    s.on('error', end)
    setTimeout(() => s.destroy(), 3000)
  })
const frame = (first, payload) => {
  const mask = Buffer.from([1, 2, 3, 4]),
    b = Buffer.from(payload)
  return Buffer.concat([Buffer.from([first, 0x80 | b.length]), mask, b.map((x, i) => x ^ mask[i % 4])])
}
const codes = await Promise.all([
  raw([Buffer.from([0x81, 2, 104, 105])]), // not masked
  raw([Buffer.from([0xff, 0xff, 0xff, 0xff])]), // nonsense
  raw([Buffer.from([0x81, 0xff, 0, 0, 0, 1, 0, 0, 0, 0, 1, 2, 3, 4])]), // says that 4 GB will follow
  raw([frame(0x82, 'binary')]),
  raw([frame(0x01, 'the first half')]),
  raw([frame(0x88, Buffer.from([3, 232]))]),
])
ok('one that breaks the protocol is let go, with the reason', codes.join() === '1002,1002,1009,1003,1003,1000', codes)

const slow = frame(0x81, 'a byte at a time')
const s = connect(PORT, '127.0.0.1', async () => {
  s.setNoDelay(true)
  s.write(handshake(auth))
  await Bun.sleep(100)
  for (const x of slow) (s.write(Buffer.from([x])), await Bun.sleep(3))
})
s.on('data', () => {})
ok('one that sends slowly is understood', await ann.hears('said ann: a byte at a time'), ann.heard)
s.destroy()

// What it said and its hanging up arrive together: in one write, and the line is closed behind it.
for (const i of [1, 2, 3, 4, 5]) {
  const gone = connect(PORT, '127.0.0.1', () => gone.write(handshake(auth)))
  gone.once('data', () => gone.end(frame(0x81, 'and gone ' + i)))
  gone.on('error', () => {})
}
const last = () => ann.heard.filter(t => t.startsWith('said ann: and gone')).length
ok('one that says something and hangs up is heard', await until(() => last() === 5), last())

// many
ann.ws.terminate()
other.ws.terminate()
await Bun.sleep(200)
const names = Array.from({ length: 20 }, (_, i) => `bot${i + 1}`)
const all = await Promise.all(Array.from({ length: 200 }, (_, i) => listen(names[i % 20])))
const from = performance.now()
await post('say', 'to all of you')
const heard = await Promise.all(all.map(a => a.hears('said to all of you')))
ok(`200 connections hear a message (${(performance.now() - from).toFixed(0)} ms)`, heard.every(Boolean), heard.filter(x => !x).length)
const full = [await status({ authorization: 'Bearer bot1' }), await status({ authorization: 'Bearer another' })]
ok('and one name holds ten of them at most', full.join() === '503,101', full)
all[0].ws.close()
// The handshake that gets through holds the place itself for a moment, so it is not asked twice.
ok('until one of them goes', await until(async () => (await status({ authorization: 'Bearer bot1' })) === 101))
for (const a of all) a.ws.terminate()

srv.kill()
off.kill()
console.log(bad ? `${bad} failed` : 'all passed')
process.exit(bad ? 1 : 0)

// Dev mode stands in front of the app's server, and passes a program's socket on to it. On a copy of this repository, so
// that nothing it builds stays in yours.
import { cpSync, mkdirSync, readFileSync, rmSync } from 'fs'
import { root } from '../tools/blood.mjs'
import { answers, out, port, serve } from './lib.mjs'

const W = out + '/devsockets',
  PORT = await port(27864),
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
const until = async (f, ms = 5000) => {
  for (const end = Date.now() + ms; Date.now() < end; await Bun.sleep(20)) if (await f()) return true
  return false
}
const log = out + '/devsockets.log'
rmSync(log, { force: true }) // one from the last run would say it is built already
const dev = serve(['bun', 'tools/vein.mjs', 'dev', 'probe', 'probeserver', 'test/probe/web', '--port', String(PORT)], { cwd: W, log })

const listen = async headers => {
  const ws = new WebSocket(u.replace('http', 'ws') + 'socket', { headers })
  const a = { ws, heard: [], opened: false, closed: null }
  ws.onopen = () => (a.opened = true)
  ws.onmessage = e => a.heard.push(e.data)
  ws.onclose = e => (a.closed = e.code)
  a.hears = text => until(() => a.heard.includes(text))
  await until(() => a.heard.length || a.closed)
  return a
}

try {
  await answers(dev, u)
  // The first build of both halves takes minutes on a small machine.
  if (!(await until(() => readFileSync(log, 'utf8').includes('ready in '), 600_000))) throw Error('never built:\n' + (await dev.words()))
  const a = await listen({ authorization: 'Bearer ann' })
  ok('a program connects through dev mode, and is sent what is new', a.heard.join() === 'hello ann', [a.heard, a.closed])
  a.ws.send('echo through')
  ok('what it says reaches the app, and the answer comes back', await a.hears('echo through'), a.heard)
  await fetch(u + 'say', { method: 'POST', body: 'later' })
  ok('and so does what happens later', await a.hears('said later'), a.heard)
  const none = await listen({})
  ok('one the app refuses is refused here too', !none.opened && none.closed !== null, [none.opened, none.closed])
  a.ws.send('go')
  await until(() => a.closed)
  ok('and the app’s reason for hanging up comes through', a.closed === 1008, a.closed)
} catch (e) {
  bad++
  console.log('FAIL', e.message)
}
dev.kill()
await dev.exited
console.log(bad ? bad + ' FAILED' : 'all passed')
process.exit(bad ? 1 : 0)

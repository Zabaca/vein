// Where the server listens and which names it answers to, as an app sets them.
import { rmSync } from 'fs'
import { connect } from 'net'
import { networkInterfaces } from 'os'
import { command } from '../tools/blood.mjs'
import { as, out } from './lib.mjs'

const cwd = out + '/server',
  PORT = 47854,
  u = `http://127.0.0.1:${PORT}/`
let bad = 0
const ok = (n, c, x = '') => {
  if (!c) bad++
  console.log(c ? 'ok  ' : 'FAIL', n, c ? '' : x)
}
const stop = async () => {
  Bun.spawnSync(['pkill', '-f', `todoserver .*${PORT}`])
  await Bun.sleep(200)
}
const start = async (listen, ...sites) => {
  await stop()
  for (const x of ['', '-wal', '-shm']) rmSync(`${cwd}/access.db${x}`, { force: true })
  const p = Bun.spawn([...command('./todoserver'), listen, 'access.db', 'files', ...sites], { cwd, stderr: 'pipe' })
  for (let i = 0; i < 100 && p.exitCode === null; i++) {
    try {
      await fetch(u)
      return p
    } catch {
      await Bun.sleep(50)
    }
  }
  return p
}
const me = Object.values(networkInterfaces())
  .flat()
  .find(i => i.family === 'IPv4' && !i.internal)?.address
const hide = {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: '{"path":"/","call":{"op":"hide_done","args":["true"]}}',
}
const cookie = async host => (await fetch(u + '_vein/call', { ...hide, headers: { ...hide.headers, host } })).headers.get('set-cookie')
// The status from `host`, 0 when nothing answers there. A bare socket: Bun's `fetch` would go through a proxy where one is set.
const reach = host =>
  new Promise(done => {
    const c = connect({ host, port: PORT, timeout: 2000 }, () => c.write(`GET / HTTP/1.1\r\nHost: ${host}:${PORT}\r\n\r\n`))
    c.on('data', d => (c.destroy(), done(Number(String(d).split(' ')[1]))))
    c.on('error', () => done(0))
    c.on('timeout', () => (c.destroy(), done(0)))
  })

await start(String(PORT), 'https://todo.example.com')
ok('a named site is served', (await as('todo.example.com', u)) === 200 && (await as('TODO.example.com:443', u)) === 200)
ok('any other name is still refused', (await as('example.com', u)) === 421 && (await as('todo.example.com:80', u)) === 421)
ok('cookies are secure on an https site', /; Secure/.test(await cookie('todo.example.com')), await cookie('todo.example.com'))
ok('and plain on this machine', !/; Secure/.test(await cookie('localhost')), await cookie('localhost'))
const head = await fetch(u, { method: 'HEAD' })
ok('HEAD answers like GET, without the page', head.status === 200 && (await head.text()) === '', head.status)
if (me) ok('a port alone is for this machine only', (await reach(me)) === 0, await reach(me))

if (me) {
  await start(`0.0.0.0:${PORT}`, `http://${me}:${PORT}`)
  ok('0.0.0.0 lets the network in, by the name given', (await reach(me)) === 200, await reach(me))
  await start(`0.0.0.0:${PORT}`)
  ok('and refuses it without one', (await reach(me)) === 421, await reach(me))
}
for (const [listen, site, says] of [
  ['x', 'https://a.b', "can't listen on `x`"],
  [String(PORT), 'a.b', '`a.b` is no address of a site'],
]) {
  const p = await start(listen, site)
  const text = await new Response(p.stderr).text()
  ok(`says what is wrong with ${listen === 'x' ? 'the port' : 'a site'}`, (await p.exited) === 2 && text.includes(says), text)
}
await stop()
console.log(bad ? bad + ' FAILED' : 'all passed')
process.exit(bad ? 1 : 0)

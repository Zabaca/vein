// Agents in the chat example: added on the page, writing through MCP, and hearing over a WebSocket, also when the other end
// breaks the rules.
import { rmSync } from 'fs'
import { connect } from 'net'
import { Database } from 'bun:sqlite'
import { chromium } from 'playwright'
import { command } from '../tools/blood.mjs'
import { out } from './lib.mjs'

const cwd = out + '/chat',
  PORT = 47859,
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
for (const x of ['', '-wal', '-shm']) rmSync(`${cwd}/agents.db${x}`, { force: true })
const serve = () => Bun.spawn([...command('./chatserver'), String(PORT), 'agents.db', 'files'], { cwd, stderr: 'ignore' })
const up = () =>
  until(() =>
    fetch(u).then(
      () => true,
      () => false,
    ),
  )
let srv = serve()
await up()
const b = await chromium.launch(),
  errs = []
const person = async name => {
  const p = await (await b.newContext({ viewport: { width: 1100, height: 640 } })).newPage()
  p.setDefaultTimeout(6000)
  p.on('pageerror', e => errs.push(e.message))
  await p.goto(u + 'c/1')
  await p.waitForFunction('window.ready')
  await p.fill('#name', name)
  await p.fill('#password', 'correct horse')
  await p.click('.door button')
  await p.waitForSelector('aside', { state: 'attached' })
  return p
}
const say = async (p, text) => {
  await p.locator('.room:not(.thread) textarea').fill(text)
  await p.locator('.room:not(.thread) textarea').press('Enter')
}
const key_in = async p => (await p.locator('#invitation').inputValue()).match(/Your key is (agent_[0-9a-f]{32})\./)[1]
const add = async (p, name) => {
  await p.click('[aria-label="Add an agent"]')
  await p.fill('.new input', name)
  await p.press('.new input', 'Enter')
  const key = await key_in(p)
  await p.click('.card .main')
  return key
}
let calls = 0
const mcp = async (key, method, params) => {
  const r = await fetch(u + 'mcp', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: ++calls, method, params }),
  })
  return r.ok ? (await r.json()).result : r.status
}
const use = async (key, name, args = {}) => {
  const r = await mcp(key, 'tools/call', { name, arguments: args })
  return (r.isError ? '! ' : '') + r.content[0].text
}
// A connected agent, and all that it has heard.
const listen = async key => {
  const ws = new WebSocket(u.replace('http', 'ws') + 'agent', { headers: { authorization: 'Bearer ' + key } })
  const a = { ws, heard: [], closed: null, send: m => ws.send(typeof m === 'string' ? m : JSON.stringify(m)) }
  ws.onmessage = e => a.heard.push(JSON.parse(e.data))
  ws.onclose = e => (a.closed = e.code)
  a.hears = text => until(() => a.heard.some(m => m.text === text))
  await until(() => a.heard.length || a.closed)
  return a
}
// The status of a handshake that isn't let through.
const refused = headers =>
  new Promise(done => {
    const s = connect(PORT, '127.0.0.1', () =>
      s.write(
        'GET /agent HTTP/1.1\r\n' +
          Object.entries({
            host: `127.0.0.1:${PORT}`,
            connection: 'Upgrade',
            upgrade: 'websocket',
            'sec-websocket-version': 13,
            'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==',
            ...headers,
          })
            .map(([k, v]) => `${k}: ${v}\r\n`)
            .join('') +
          '\r\n',
      ),
    )
    s.on('data', d => (done(Number(String(d).split(' ')[1])), s.destroy()))
  })

const ann = await person('Ann'),
  bob = await person('Bob')
await ann.click('[aria-label="Add an agent"]')
await ann.fill('.new input', 'Claude')
await ann.press('.new input', 'Enter')
let claude = await key_in(ann)
const text = await ann.locator('#invitation').inputValue()
ok(
  'an agent is added on the page, with all it needs to join',
  text.includes(`${u}mcp`) && text.includes(`${u}agent`) && text.includes('"type":"send"'),
  text,
)
await ann.context().grantPermissions(['clipboard-read', 'clipboard-write'])
await ann.click('[data-copy]')
ok(
  'which can be copied',
  (await ann.evaluate(() => navigator.clipboard.readText())) === text && (await ann.locator('[data-copy]').innerText()) === 'Copied',
)
await ann.click('.card .main')
await bob.locator('aside li a', { hasText: 'Claude' }).waitFor()
ok(
  'everyone sees it among the agents',
  (await bob.locator('nav h2').allInnerTexts()).map(t => t.replace(/\W+/g, '')).join() === 'Channels,Directmessages,Agents',
)
await ann.reload()
await ann.waitForFunction('window.ready')
ok(
  'and the key is never shown again',
  !(await ann.content()).includes(claude) &&
    !(await (await ann.request.get(u + '_vein/data', { headers: { 'x-vein-path': '/c/1' } })).text()).includes(claude),
)

// MCP
ok('no key, no entry', (await mcp('agent_x', 'ping')) === 401 && (await fetch(u + 'mcp')).status === 405)
ok(
  'an MCP client finds the tools',
  (await mcp(claude, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } }))
    .serverInfo.name === 'vein-chat' && (await mcp(claude, 'tools/list')).tools.length === 4,
)
await use(claude, 'send_message', { to: '#general', text: 'Hello, I am an agent <b>' })
const said = bob.locator('.post', { hasText: 'I am an agent' })
await said.waitFor()
ok(
  'what an agent says shows at once, and that it is one',
  (await said.locator('.tag').innerText()) === 'agent' && (await said.locator('.text').innerText()) === 'Hello, I am an agent <b>',
)
await use(claude, 'create_channel', { name: 'Agent talk' })
await bob.locator('aside li a', { hasText: 'agent-talk' }).waitFor()
ok('it can make a channel', true)

// the socket
let c = await listen(claude)
ok('an agent connects, and is told who it is', c.heard[0]?.type === 'hello' && c.heard[0].you === 'Claude', JSON.stringify(c))
await say(ann, 'not for the agent')
let from = performance.now()
await say(ann, '@claude are you there?')
await c.hears('@claude are you there?')
const took = performance.now() - from
const m = c.heard.at(-1)
ok(
  'it hears its name, and nothing else (' + took.toFixed(0) + ' ms)',
  c.heard.length === 2 && m.to === '#general' && m.from === 'Ann' && m.why === 'mention' && m.agent === false && m.thread === null,
  JSON.stringify(c.heard),
)
c.send({ type: 'send', to: m.to, thread: m.id, text: 'Yes, here.' })
await ann.locator('.chip', { hasText: '1 reply, new' }).waitFor()
await until(() => c.heard.at(-1).type === 'sent')
ok('it answers in a thread over the socket', c.heard.at(-1).type === 'sent')
await bob.goto(u + 'c/1/t/' + m.id)
await bob.waitForFunction('window.ready')
await bob.locator('.thread textarea').fill('me as well')
await bob.locator('.thread textarea').press('Enter')
ok(
  'and hears what people say there',
  (await c.hears('me as well')) && c.heard.at(-1).thread === m.id && c.heard.at(-1).why === 'thread',
  JSON.stringify(c.heard.at(-1)),
)
await ann.locator('aside li a', { hasText: 'Claude' }).click()
await ann.locator('h1', { hasText: 'Claude' }).waitFor()
await say(ann, 'just between us')
ok('and direct messages', (await c.hears('just between us')) && c.heard.at(-1).to === '@Ann' && c.heard.at(-1).why === 'direct')
c.send({ type: 'send', to: '#nowhere', text: 'x' })
c.send('nonsense')
c.send({ type: 'send', to: '@Ann', text: 'still here' })
await ann.locator('.text', { hasText: 'still here' }).waitFor()
ok('a mistake is explained, and changes nothing else', c.heard.filter(x => x.type === 'error').length === 2 && c.closed === null)

// what it missed
const n = c.heard.filter(x => x.n).at(-2).n
c.send({ type: 'got', n })
await Bun.sleep(150)
c.ws.close()
await until(() => c.closed)
await say(ann, 'while you were away')
c = await listen(claude)
await c.hears('while you were away')
ok(
  'back again, it hears what it had not confirmed, and only that',
  c.heard.map(x => x.text ?? x.type).join() === 'hello,just between us,while you were away',
  JSON.stringify(c.heard),
)
srv.kill()
await srv.exited
await until(() => c.closed)
// Twenty more, straight into the database while the server is down.
const db = new Database(cwd + '/agents.db'),
  bots = Array.from({ length: 20 }, (_, i) => `bot${i + 1}`)
for (const k of bots) {
  db.run("INSERT INTO people(name, salt, hash) VALUES(?, '', '')", [k])
  db.run('INSERT INTO agents(person, owner, key) SELECT id, 1, ? FROM people WHERE name = ?', [
    new Bun.CryptoHasher('sha256').update(k).digest('hex'),
    k,
  ])
}
db.close()
srv = serve()
await up()
c = await listen(claude)
await c.hears('while you were away')
ok('also after the server was restarted', c.heard.length === 3)

// the script, as the page tells an agent to get it
await Bun.write(cwd + '/listen-copy.mjs', await fetch(u + '_vein/files/listen.mjs'))
const p = Bun.spawn(['bun', cwd + '/listen-copy.mjs', u], {
  env: { ...process.env, CHAT_KEY: claude },
  stdout: 'pipe',
  stderr: 'pipe',
})
let printed = ''
const reading = (async () => {
  for await (const d of p.stdout) printed += new TextDecoder().decode(d)
})()
await until(() => printed.includes('while you were away'))
await say(ann, 'two\nlines')
await until(() => printed.includes('two\\nlines'))
const lines = printed
  .trim()
  .split('\n')
  .map(l => JSON.parse(l))
ok('the script prints a line for each', lines.length === 4 && lines.at(-1).text === 'two\nlines', printed)

// a new key
const first = await listen(claude)
await ann.click('text=New key')
ok(
  'a new key takes two presses',
  (await ann.locator('.room header button').first().innerText()) === 'Stop the old key?' && first.closed === null,
)
await ann.click('text=Stop the old key?')
const next = await key_in(ann)
await ann.click('.card .main')
await until(() => first.closed && c.closed)
await p.exited
await reading
ok(
  'a new key hangs up on the old one',
  next !== claude && first.closed === 1008 && c.closed === 1008 && p.exitCode === 1 && (await mcp(claude, 'ping')) === 401,
  [first.closed, c.closed, p.exitCode],
)
claude = next

// rules
const auth = { authorization: 'Bearer ' + claude }
ok(
  'no socket without a key, or from another website',
  (await refused({})) === 401 &&
    (await refused({ ...auth, origin: 'https://evil.test' })) === 403 &&
    (await refused({ ...auth, 'sec-websocket-key': 'x' })) === 400 &&
    (await refused({ ...auth, 'sec-websocket-version': 8 })) === 426 &&
    (await refused(auth)) === 101,
)
const session = (await ann.context().cookies()).find(x => x.name === 'chat_session').value
ok(
  'a person signed in is no agent',
  (await refused({ cookie: 'chat_session=' + session })) === 401 &&
    (
      await fetch(u + 'mcp', {
        method: 'POST',
        headers: { cookie: 'chat_session=' + session, 'content-type': 'application/json' },
        body: '{}',
      })
    ).status === 401,
)
// Raw bytes after a good handshake, and the code the server hangs up with.
const raw = bytes =>
  new Promise(done => {
    let all = Buffer.alloc(0)
    const s = connect(PORT, '127.0.0.1', () =>
      s.write(
        `GET /agent HTTP/1.1\r\nhost: 127.0.0.1:${PORT}\r\nconnection: Upgrade\r\nupgrade: websocket\r\nsec-websocket-version: 13\r\nsec-websocket-key: dGhlIHNhbXBsZSBub25jZQ==\r\nauthorization: Bearer ${claude}\r\n\r\n`,
      ),
    )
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
c = await listen(claude)
const slow = frame(0x81, '{"type":"send","to":"@Ann","text":"a byte at a time"}')
const s = connect(PORT, '127.0.0.1', async () => {
  s.setNoDelay(true)
  s.write(
    `GET /agent HTTP/1.1\r\nhost: 127.0.0.1:${PORT}\r\nconnection: Upgrade\r\nupgrade: websocket\r\nsec-websocket-version: 13\r\nsec-websocket-key: dGhlIHNhbXBsZSBub25jZQ==\r\nauthorization: Bearer ${claude}\r\n\r\n`,
  )
  await Bun.sleep(100)
  for (const x of slow) (s.write(Buffer.from([x])), await Bun.sleep(3))
})
await ann.locator('.text', { hasText: 'a byte at a time' }).waitFor()
s.destroy()
ok('one that sends slowly is understood', true)

const brief = await Promise.all(
  [1, 2, 3, 4, 5].map(
    i =>
      new Promise(done => {
        const ws = new WebSocket(u.replace('http', 'ws') + 'agent', { headers: auth })
        ws.onopen = () => (ws.send(JSON.stringify({ type: 'send', to: '@Ann', text: 'and gone ' + i })), ws.close())
        ws.onclose = () => done(true)
      }),
  ),
)
await ann.locator('.text', { hasText: 'and gone 5' }).waitFor()
ok(
  'one that says something and hangs up is heard',
  brief.length === 5 && (await until(async () => (await ann.locator('.text', { hasText: 'and gone' }).count()) === 5)),
)
ok(
  'a strange key is refused, and the server goes on',
  (await refused({ authorization: Buffer.from('Beareré').toString('latin1') })) === 401 && (await fetch(u)).ok,
)

// many
const all = await Promise.all(Array.from({ length: 200 }, (_, i) => listen(bots[i % 20])))
from = performance.now()
await use(claude, 'send_message', { to: '#general', text: 'x' })
const call = 'to all of you ' + bots.map(k => '@' + k).join(' ')
await say(bob, call)
const heard = await Promise.all(all.map(a => a.hears(call)))
ok(`200 connections hear a message (${(performance.now() - from).toFixed(0)} ms)`, heard.every(Boolean))
ok('and one agent holds ten of them at most', (await refused({ authorization: 'Bearer bot1' })) === 503 && (await refused(auth)) === 101)
for (const a of all) a.ws.terminate()
await Bun.sleep(150)

// gone
await ann.click('.room header >> text=Remove')
await ann.click('text=Remove it?')
await ann.waitForURL(u)
await until(() => c.closed)
await bob.locator('aside li a', { hasText: 'Claude' }).waitFor({ state: 'detached' })
ok('a removed agent is out at once', c.closed === 1008 && (await mcp(claude, 'ping')) === 401)
const again = await add(ann, 'Claude')
ok('and its owner can bring it back', JSON.parse(await use(again, 'list_places')).you === 'Claude')
await bob.click('[aria-label="Add an agent"]')
await bob.fill('.new input', 'claude')
await bob.press('.new input', 'Enter')
await bob.locator('aside .problem', { hasText: 'Someone has that name' }).waitFor()
ok('but nobody else can', true)
await bob.goto(u + new URL(await ann.locator('aside li a', { hasText: 'Claude' }).getAttribute('href'), u).pathname.slice(1))
await bob.waitForFunction('window.ready')
ok('nor change it', (await bob.locator('.room header button').count()) === 0)

ok('no page errors', !errs.length, errs.join('; '))
await b.close()
srv.kill()
console.log(bad ? `${bad} failed` : 'all passed')
process.exit(bad ? 1 : 0)

// Pictures on a todo: files go from the browser to the server in pieces, and the app keeps or refuses them.
import { readdirSync, rmSync } from 'fs'
import { chromium } from 'playwright'
import { command } from '../tools/blood.mjs'
import { answers, as, out, serve } from './lib.mjs'

const cwd = out + '/server',
  PORT = 27857,
  u = `http://127.0.0.1:${PORT}/`
let bad = 0
const ok = (n, c, x = '') => {
  if (!c) bad++
  console.log(c ? 'ok  ' : 'FAIL', n, c ? '' : x)
}
Bun.spawnSync(['pkill', '-f', `todoserver ${PORT}`])
await Bun.sleep(200)
for (const x of ['', '-wal', '-shm', '-photos', '-uploads']) rmSync(`${cwd}/files.db${x}`, { force: true, recursive: true })
const srv = serve([...command('./todoserver'), String(PORT), 'files.db', 'files'], { cwd })
await answers(srv, u)
const kept = () => readdirSync(cwd + '/files.db-photos'),
  waiting = () => {
    try {
      return readdirSync(cwd + '/files.db-uploads')
    } catch {
      return []
    }
  }
const b = await chromium.launch(),
  errs = []
const open = async path => {
  const p = await b.newPage({ viewport: { width: 560, height: 760 } })
  p.setDefaultTimeout(6000)
  p.on('pageerror', e => errs.push(e.message))
  await p.goto(u + path)
  await p.waitForFunction('window.ready')
  return p
}
const p = await open('todo/1'),
  q = await open('todo/1'),
  input = p.locator('input[type=file]'),
  img = p.locator('.photo img')
// A real picture, with bytes after its end to make it large.
const shot = await p.screenshot({ clip: { x: 0, y: 0, width: 80, height: 60 } }),
  noise = n =>
    Buffer.from(crypto.getRandomValues(new Uint8Array(65536)).buffer)
      .toString('latin1')
      .repeat(Math.ceil(n / 65536))
      .slice(0, n),
  picture = n => Buffer.concat([shot, Buffer.from(noise(n), 'latin1')]),
  // Handing 10 MB to a busy browser takes longer than the page's 6 seconds.
  pick = (buffer, name = 'cat.png', mimeType = 'image/png') => input.setInputFiles({ name, mimeType, buffer }, { timeout: 60_000 })

// sending
const large = picture(3_000_000),
  pieces = []
await p.route('**/_vein/upload/*', async r => {
  pieces.push(r.request().postDataBuffer().length)
  await Bun.sleep(150)
  await r.continue()
})
await pick(large)
await p.waitForFunction(() => document.querySelector('progress')?.value > 0)
const [value, max] = await p.locator('progress').evaluate(e => [e.value, e.max])
ok('the app shows how far a file is', value > 0 && value < max && max === large.length, [value, max])
await p.screenshot({ path: out + '/sending.png' })
const act = p.waitForResponse('**/_vein/act')
await p.locator('.check').click()
await act
ok('saves go on meanwhile', (await p.locator('progress').count()) === 1)
await img.waitFor()
const src = await img.getAttribute('src'),
  got = await fetch(new URL(src, u))
ok(
  'the picture arrives whole and is shown',
  Buffer.from(await got.arrayBuffer()).equals(large) && (await img.evaluate(async e => (await e.decode(), e.naturalWidth))) > 0,
  src,
)
ok('in pieces of at most 1 MB', pieces.length > 3 && Math.max(...pieces) <= 1 << 20, pieces)
ok(
  'it is served as the picture it is',
  got.headers.get('content-type') === 'image/png' && got.headers.get('x-content-type-options') === 'nosniff',
  [...got.headers],
)
ok(
  'on the other open page too',
  await q
    .locator('.photo img')
    .waitFor()
    .then(() => true),
)
ok('nothing is left waiting', waiting().length === 0 && kept().length === 1, [waiting(), kept()])
await p.screenshot({ path: out + '/photo.png' })
await p.unroute('**/_vein/upload/*')

// taking it off
await p.getByText('Remove picture').click()
await input.waitFor({ state: 'attached' })
await p.waitForTimeout(150)
ok('taken off, its file is gone', kept().length === 0 && (await fetch(new URL(src, u))).status === 404, kept())

// what isn't taken
const said = async text => (await p.locator('.notice', { hasText: text }).waitFor(), waiting().length === 0 && kept().length === 0)
await pick(Buffer.from('<script>alert(1)</script>'), 'cat.png')
ok('a page dressed as a picture is refused, and deleted', await said("cat.png isn't a picture"), [waiting(), kept()])
await pick(picture(10_000_000))
ok('one that is too large is refused before it is sent', await said('over 10 MB'))
await pick(Buffer.alloc(0), 'empty.png')
ok('an empty one is refused', await said("empty.png isn't a picture"), [waiting(), kept()])

// a connection that drops
let n = 0
await p.route('**/_vein/upload/*', r => (r.request().method() === 'POST' && ++n > 1 ? r.abort() : r.continue()))
await pick(picture(1_000_000))
await p.locator('.notice', { hasText: "cat.png didn't arrive" }).waitFor()
await p.waitForTimeout(100)
ok(
  'a file that stops halfway: the app is told, nothing is left of it',
  kept().length === 0 && waiting().length === 0 && (await p.locator('progress').count()) === 0,
)
await p.unroute('**/_vein/upload/*')
await pick(picture(1000))
await img.waitFor()
ok('the same file again, and it arrives', kept().length === 1)
await p.getByText('Remove picture').click()
await input.waitFor({ state: 'attached' })

// many picks on one page: each sends its own file and no other
const offers = [],
  watch = r => r.url().endsWith('/_vein/upload') && offers.push(r.postDataJSON().file.name)
p.on('request', watch)
for (let i = 1; i <= 12; i++) {
  await pick(Buffer.from('no picture'), `pick-${i}.txt`)
  await p.locator('.notice', { hasText: `pick-${i}.txt isn't` }).waitFor()
}
p.off('request', watch)
ok('twelve picks in a row send twelve files', offers.join() === Array.from({ length: 12 }, (_, i) => `pick-${i + 1}.txt`).join(), offers)

// picked before the app is there
{
  const s = await b.newPage()
  s.setDefaultTimeout(6000)
  s.on('pageerror', e => errs.push(e.message))
  let load
  await s.route('**/todo.wasm', async r => (await new Promise(f => (load = f)), await r.continue()))
  await s.goto(u + 'todo/3', { waitUntil: 'commit' })
  await s.locator('input[type=file]').setInputFiles({ name: 'early.png', mimeType: 'image/png', buffer: picture(100) })
  while (!load) await s.waitForTimeout(10)
  load()
  await s.locator('.photo img').waitFor()
  ok('a file picked before the app has loaded is sent', kept().length === 1)
  await s.getByText('Remove picture').click()
  await s.locator('input[type=file]').waitFor({ state: 'attached' })
  await s.close()
}

// leaving the page
await p.route('**/_vein/upload/*', async r => (await Bun.sleep(300), await r.continue()))
const called = p.waitForRequest('**/_vein/call')
await pick(picture(600_000))
await p.locator('progress').waitFor()
await p.locator('nav a').click()
await p.waitForSelector('ul')
await p.locator('.open').nth(1).click()
await p.waitForSelector('textarea')
ok("another todo's page doesn't show it as its own", (await p.locator('progress').count()) === 0 && (await input.count()) === 1)
await p.locator('nav a').click()
await p.waitForSelector('ul')
await q.locator('.photo img').waitFor()
const from = await called
ok('its call says which page it came from', from.postDataJSON().path === '/todo/1' && !from.headers()['x-vein-by'], [
  from.postDataJSON().path,
  from.headers()['x-vein-by'],
])
ok('it arrives even when the page has moved on', kept().length === 1 && p.url() === u, p.url())
await p.unroute('**/_vein/upload/*')
await p.locator('.x').first().click()
await p.waitForTimeout(200)
ok('with the todo gone, so is its file', kept().length === 0, kept())

// other ways in
const json = { 'content-type': 'application/json' },
  raw = { 'content-type': 'application/octet-stream', 'x-vein-from': '0' }
const offer = (size, headers = json) =>
  fetch(u + '_vein/upload', { method: 'POST', headers, body: JSON.stringify({ path: '/', file: { id: '', name: '', kind: '', size } }) })
const send = (id, body, headers = raw) => fetch(`${u}_vein/upload/${id}`, { method: 'POST', headers, body }).then(r => r.status)
const { id } = await (await offer(5)).json()
const codes = [
  (await offer(10_000_001)).status,
  (await offer(5, { 'content-type': 'text/plain' })).status,
  await send(id, 'abc', { ...raw, 'content-type': 'text/plain' }),
  await send(id, 'abcdef'),
  await send(id, 'abc', { ...raw, 'x-vein-from': '1' }),
  await send('..%2ffiles.db', 'x'),
  await as('evil.example', u + '_vein/upload', { method: 'POST' }),
  await send(id, 'abc'),
  (await fetch(u + 'photos/..%2ffiles.db')).status,
].join()
ok('the server refuses what is too large, out of place, or from another site', codes === '413,415,415,404,404,400,421,204,400', codes)
const half = await fetch(u + '_vein/call', {
  method: 'POST',
  headers: json,
  body: JSON.stringify({
    path: '/',
    call: { op: 'add_photo', args: ['2', JSON.stringify({ id, name: '', kind: '', size: 5 })] },
    files: [id, '../files.db'],
  }),
}).then(r => r.json())
ok('half a file is no file, and is deleted', half.answer.kind === 'Failed' && !waiting().includes(id) && (await fetch(u)).status === 200, [
  half,
  waiting(),
])
ok('no page errors', !errs.length, errs)
await b.close()
Bun.spawnSync(['pkill', '-f', `todoserver ${PORT}`])
await srv.exited
console.log(bad ? bad + ' FAILED' : 'all passed')
process.exit(bad ? 1 : 0)

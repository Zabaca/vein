// The app's files as a browser gets them: compressed for one that takes it, as they are for one that doesn't, and
// not at all for one that has them already. Asked of the todo app's server, with its files and one of every other kind
// the build compresses, in a folder of its own that is built over halfway through.
import { cpSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import { brotliDecompressSync, gunzipSync } from 'zlib'
import { command } from '../tools/blood.mjs'
import { compress } from '../tools/compress.mjs'
import { answers, out, port, serve } from './lib.mjs'

const cwd = out + '/server',
  files = join(cwd, 'compressed'),
  PORT = await port(27890)
let bad = 0
const ok = (n, c, x = '') => {
  if (!c) bad++
  console.log(c ? 'ok  ' : 'FAIL', n, c ? '' : x)
}

rmSync(files, { recursive: true, force: true })
cpSync(join(cwd, 'files'), files, { recursive: true })
for (const kind of ['css', 'csv', 'html', 'js', 'json', 'mjs', 'otf', 'svg', 'ttf', 'txt', 'wasm', 'xml'])
  writeFileSync(join(files, `more.${kind}`), `a line of a ${kind} file\n`.repeat(40))
// One that is compressed already, and one that only grows.
writeFileSync(join(files, 'noise.png'), crypto.getRandomValues(new Uint8Array(2000)))
writeFileSync(join(files, 'tiny.txt'), 'x')
await compress(files)
const names = readdirSync(files, { withFileTypes: true })
  .filter(f => f.isFile())
  .map(f => f.name)
const packed = names.filter(n => n !== 'noise.png' && n !== 'tiny.txt')

for (const x of ['', '-wal', '-shm']) rmSync(`${cwd}/compressed.db${x}`, { force: true })
const srv = serve([...command('./todoserver'), String(PORT), 'compressed.db', 'compressed'], { cwd })
await answers(srv, `http://127.0.0.1:${PORT}/`)

// Asks with these headers and no others: `fetch` adds an Accept-Encoding of its own, and unpacks what comes.
async function get(path, headers = {}, method = 'GET') {
  const got = []
  await new Promise((done, failed) =>
    Bun.connect({
      hostname: '127.0.0.1',
      port: PORT,
      socket: {
        open: s => {
          const lines = Object.entries(headers).map(([k, v]) => `${k}: ${v}\r\n`)
          s.write(`${method} ${path} HTTP/1.1\r\nhost: localhost\r\nconnection: close\r\n${lines.join('')}\r\n`)
        },
        data: (_, d) => void got.push(Buffer.from(d)),
        close: () => done(),
        error: (_, e) => failed(e),
      },
    }).catch(failed),
  )
  const all = Buffer.concat(got),
    end = all.indexOf('\r\n\r\n'),
    [first, ...rest] = all.subarray(0, end).toString('latin1').split('\r\n')
  return {
    status: Number(first.split(' ')[1]),
    headers: Object.fromEntries(rest.map(l => [l.slice(0, l.indexOf(':')).toLowerCase(), l.slice(l.indexOf(':') + 1).trim()])),
    body: all.subarray(end + 4),
  }
}

const unpack = { br: brotliDecompressSync, gzip: gunzipSync }
const wrong = [],
  again = []
for (const name of names) {
  const path = `/_vein/files/${name}`,
    file = readFileSync(join(files, name)),
    plain = await get(path)
  for (const [accept, kind] of [
    [undefined],
    ['gzip, deflate, br, zstd', 'br'],
    ['br', 'br'],
    ['gzip, deflate', 'gzip'],
    ['br;q=0, GZIP;q=0.5', 'gzip'],
    ['*', 'br'],
    ['zstd'],
    ['identity, br;q=0, gzip;q=0.000'],
  ]) {
    const ask = accept === undefined ? {} : { 'accept-encoding': accept },
      r = await get(path, ask),
      want = packed.includes(name) ? kind : undefined,
      got = r.headers['content-encoding']
    if (
      r.status !== 200 ||
      got !== want ||
      r.headers.vary !== 'accept-encoding' ||
      r.headers['cache-control'] !== 'no-cache' ||
      r.headers['content-type'] !== plain.headers['content-type'] ||
      Number(r.headers['content-length']) !== r.body.length ||
      !(got ? unpack[got](r.body) : r.body).equals(file) ||
      (want && r.body.length >= file.length)
    )
      wrong.push({ name, accept, status: r.status, headers: r.headers })
    const second = await get(path, { ...ask, 'if-none-match': r.headers.etag })
    if (second.status !== 304 || second.body.length || second.headers.vary !== 'accept-encoding' || second.headers['content-encoding'])
      again.push({ name, accept, status: second.status, headers: second.headers })
  }
}
ok(`each of ${names.length} files comes compressed as asked, and unpacks to the file itself`, names.length > 15 && !wrong.length, wrong)
ok('a second ask for a file gets no body', !again.length, again)

const wasm = '/_vein/files/todo.wasm',
  br = { 'accept-encoding': 'br' }
const head = await get(wasm, br, 'HEAD')
ok('HEAD says the same and sends nothing', head.status === 200 && head.headers['content-encoding'] === 'br' && !head.body.length, head)
const missing = await get('/_vein/files/none.js', br)
ok('a file that isn’t there is a plain 404', missing.status === 404 && !missing.headers['content-encoding'], missing)

// A new build, which changes a file and leaves the server running.
const old = await get(wasm, br),
  changed = Buffer.concat([readFileSync(join(files, 'todo.wasm')), Buffer.from('new')])
writeFileSync(join(files, 'todo.wasm'), changed)
await compress(files)
const now = await get(wasm, { ...br, 'if-none-match': old.headers.etag })
ok(
  'after a new build the old copy is not taken for the new one',
  now.status === 200 && brotliDecompressSync(now.body).equals(changed),
  now.status,
)
// A file that no longer shrinks loses its copy, so the old one is not sent for it.
const noise = crypto.getRandomValues(new Uint8Array(2000))
writeFileSync(join(files, 'more.js'), noise)
await compress(files)
const js = await get('/_vein/files/more.js', br)
ok('a copy of an earlier build is not left behind', js.status === 200 && !js.headers['content-encoding'] && js.body.equals(noise), js.headers)

const page = await get('/', br)
ok('a page drawn by the server is not compressed', page.status === 200 && !page.headers['content-encoding'], page.headers)
srv.kill()
await srv.exited
console.log(bad ? bad + ' FAILED' : 'all passed')
process.exit(bad ? 1 : 0)

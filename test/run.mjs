// Every browser check. Builds everything it tests first, so no check can run on an old build.
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { availableParallelism } from 'os'
import { join } from 'path'
import { halves, native, root, wasm } from '../tools/blood.mjs'
import { out } from './lib.mjs'

rmSync(out, { recursive: true, force: true })
const page = join(out, 'static'),
  server = join(out, 'server'),
  files = join(server, 'files'),
  chat = join(out, 'chat'),
  probe = join(out, 'probe')
for (const d of [page, files, join(chat, 'files'), join(probe, 'files')]) mkdirSync(d, { recursive: true })
// One after the other for each kind: the compiler gives up on a build when enough others start.
const each = async (...builds) => {
  for (const build of builds) {
    const r = await build()
    if (r.code) return r
  }
  return { code: 0 }
}
const built = await halves(
  () =>
    each(
      () => wasm('todo', 'test-out/static/todo.wasm'),
      () => wasm('counter', 'test-out/static/counter.wasm'),
      () => wasm('chat', 'test-out/chat/files/chat.wasm'),
      () => wasm('probe', 'test-out/probe/files/probe.wasm'),
    ),
  () =>
    each(
      () => native('todoserver', 'test-out/server/todoserver'),
      () => native('chatserver', 'test-out/chat/chatserver'),
      () => native('probeserver', 'test-out/probe/probeserver'),
    ),
)
for (const { code, text } of built)
  if (code) {
    console.error(text)
    process.exit(1)
  }
const bundle = await Bun.build({
  entrypoints: [join(root, 'test/react.jsx')],
  outdir: page,
  minify: true,
  define: { 'process.env.NODE_ENV': '"production"' },
})
if (!bundle.success) {
  console.error(bundle.logs)
  process.exit(1)
}
for (const f of ['index.html', 'app.css']) cpSync(join(root, 'examples/web', f), join(page, f))
for (const f of ['start.js', 'app.css', 'icon.svg']) cpSync(join(root, 'examples/web', f), join(files, f))
for (const f of ['start.js', 'app.css', 'icon.svg', 'listen.mjs']) cpSync(join(root, 'examples/chatweb', f), join(chat, 'files', f))
cpSync(join(root, 'test/probe/web/start.js'), join(probe, 'files/start.js'))
for (const d of [page, files, join(chat, 'files'), join(probe, 'files')]) cpSync(join(root, 'web/bridge.js'), join(d, 'bridge.js'))
cpSync(join(page, 'todo.wasm'), join(files, 'todo.wasm'))
// The same app without live updates.
const still = join(server, 'still')
cpSync(files, still, { recursive: true })
const start = readFileSync(join(files, 'start.js'), 'utf8')
if (!start.includes(", live: '/_vein/live'")) throw Error('start.js has changed')
writeFileSync(join(still, 'start.js'), start.replace(", live: '/_vein/live'", ''))

async function check(...args) {
  const p = Bun.spawn(['bun', ...args], { cwd: import.meta.dir, stdout: 'pipe', stderr: 'pipe' })
  // One that hangs says how far it came. Those of dev mode and a new app get longer: they build for themselves.
  const limit = ['dev.mjs', 'devsockets.mjs', 'new.mjs'].includes(args[0]) ? 900_000 : 300_000
  const stop = setTimeout(() => (console.error(args.join(' ') + ' took too long'), p.kill()), limit)
  const text = (await new Response(p.stdout).text()) + (await new Response(p.stderr).text())
  console.log(`\n${args.join(' ')}\n${text.trim()}`)
  clearTimeout(stop)
  return await p.exited
}
let failed = 0
const together = [
  ['app.mjs', 'basic'],
  ['app.mjs', 'reorder'],
  ['app.mjs', 'edit'],
  ['app.mjs', 'random'],
  ['server.mjs'],
  ['access.mjs'],
  ['pages.mjs'],
  ['live.mjs'],
  ['chat.mjs'],
  ['agents.mjs'],
  ['files.mjs'],
  ['counter.mjs'],
  ['sockets.mjs'],
  ['probe.mjs'],
]
// SKIP names checks to leave out, such as SKIP=agents.mjs.
const skip = (process.env.SKIP ?? '').split(',')
// As many at a time as there are processors: with more, their waits run out with nothing wrong.
const queue = together.filter(a => !skip.includes(a[0]))
const turn = async () => {
  for (let next; (next = queue.shift());) if (await check(...next)) failed++
}
await Promise.all(Array.from({ length: availableParallelism() }, turn))
// Alone, so nothing else competes for the processor.
for (const a of [['app.mjs', 'bench'], ['dev.mjs'], ['devsockets.mjs'], ['new.mjs']]) if (!skip.includes(a[0]) && (await check(...a))) failed++
console.log(failed ? `\n${failed} checks failed` : '\nall checks passed')
process.exit(failed ? 1 : 0)

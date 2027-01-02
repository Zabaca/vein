// Every browser check. Builds what the wanted ones test first, so no check can run on an old build.
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { availableParallelism } from 'os'
import { join } from 'path'
import { root } from '../tools/blood.mjs'
import { compress } from '../tools/compress.mjs'
import { build } from './build.mjs'
import { limited, out } from './lib.mjs'

rmSync(out, { recursive: true, force: true })
const page = join(out, 'static'),
  server = join(out, 'server'),
  files = join(server, 'files'),
  probe = join(out, 'probe')
for (const d of [page, files, join(probe, 'files')]) mkdirSync(d, { recursive: true })
const together = [
  ['app.mjs', 'basic'],
  ['app.mjs', 'reorder'],
  ['app.mjs', 'edit'],
  ['app.mjs', 'random'],
  ['server.mjs'],
  ['access.mjs'],
  ['pages.mjs'],
  ['live.mjs'],
  ['files.mjs'],
  ['compressed.mjs'],
  ['counter.mjs'],
  ['rows.mjs'],
  ['sockets.mjs'],
  ['probe.mjs'],
  ['expected.mjs'],
  ['components.mjs'],
  ['choices.mjs'],
  ['styles.mjs'],
  ['dialogs.mjs'],
  ['stops.mjs'],
  ['typing.mjs'],
  ['test', './waiting.test.mjs'],
  ['test', './leftovers.test.mjs'],
  ['test', './events.test.mjs'],
]
// Alone, so nothing else competes for the processor.
const alone = [['app.mjs', 'bench'], ['mistakes.mjs'], ['dev.mjs'], ['devsockets.mjs'], ['new.mjs']]
// These build what they test themselves, or test nothing that is built.
const ownBuild = ['dev.mjs', 'devsockets.mjs', 'new.mjs']
// SKIP names checks to leave out, such as SKIP=dev.mjs.
const skip = (process.env.SKIP ?? '').split(',')
const file = a => (a[0] === 'test' ? a[1].slice(2) : a[0])
const wanted = a => !skip.includes(file(a))

if ([...together, ...alone].some(a => wanted(a) && a[0] !== 'test' && !ownBuild.includes(a[0]))) {
  await build()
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
  cpSync(join(root, 'test/probe/web/start.js'), join(probe, 'files/start.js'))
  for (const d of [page, files, join(probe, 'files')]) cpSync(join(root, 'web/bridge.js'), join(d, 'bridge.js'))
  cpSync(join(page, 'todo.wasm'), join(files, 'todo.wasm'))
  // The same app without live updates.
  const still = join(server, 'still')
  cpSync(files, still, { recursive: true })
  const start = readFileSync(join(files, 'start.js'), 'utf8')
  if (!start.includes(", live: '/_vein/live'")) throw Error('start.js has changed')
  writeFileSync(join(still, 'start.js'), start.replace(", live: '/_vein/live'", ''))
  // As `vein build` leaves them, so that the browsers of these checks get what visitors do.
  for (const d of [files, still, join(probe, 'files')]) await compress(d)
}

// With `live`, each line shows as it comes; without, all of them once the check has ended, so that those of checks
// that run side by side don't mix.
async function check(args, live) {
  // One that hangs says how far it came. Those of dev mode and a new app get longer: they build for themselves.
  const limit = ownBuild.includes(args[0]) ? 900_000 : 300_000
  if (live) console.log(`\n${args.join(' ')}`)
  const { code, text } = await limited(args, limit, { cwd: import.meta.dir, echo: live ? process.stdout : undefined })
  if (!live) console.log(`\n${args.join(' ')}\n${text}`)
  return code
}
let failed = 0
// As many at a time as there are processors: with more, their waits run out with nothing wrong.
const queue = together.filter(wanted)
const turn = async () => {
  for (let next; (next = queue.shift());) if (await check(next)) failed++
}
await Promise.all(Array.from({ length: availableParallelism() }, turn))
for (const a of alone) if (wanted(a) && (await check(a, true))) failed++
console.log(failed ? `\n${failed} checks failed` : '\nall checks passed')
process.exit(failed ? 1 : 0)

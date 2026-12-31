// What the browser checks build before the first one runs. `bun test/run.mjs` calls it, and toolroom.json's `build` runs
// this file by itself, so that a new sandbox starts with it built.
//
// Blood's own cache doesn't do that: what it remembers of a workspace is tied to that very folder, so every new clone
// compiles again, for minutes. So each output is kept beside Blood's cache, under a mark made from all it was built
// from, and is copied out while the mark still fits. After any change to those files Blood builds it.
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { homedir } from 'os'
import { basename, join } from 'path'
import { blood, cc, halves, native, root, wasm, wasmLd } from '../tools/blood.mjs'

const cache = join(homedir(), '.cache/blood'),
  store = join(cache, 'vein-built')

/** Changes with the compiler, how it is run, and any file of the packages, committed or not. */
async function markNow() {
  const hash = new Bun.CryptoHasher('sha256')
  const add = part => hash.update(`${part.length}:`).update(part)
  add((await blood(['--version'])).text)
  add(`${cc} ${wasmLd}`)
  const from = ['pkg', 'examples', 'test/menubox', 'test/probe', 'workspace.blood', 'package.lock', 'tools/blood.mjs', 'test/build.mjs']
  const listed = Bun.spawnSync(['git', 'ls-files', '-co', '--exclude-standard', '--', ...from], { cwd: root })
  if (!listed.success) throw Error(listed.stderr.toString())
  for (const f of listed.stdout.toString().split('\n')) {
    if (!f || !existsSync(join(root, f))) continue
    add(f)
    add(readFileSync(join(root, f)))
  }
  return hash.digest('hex')
}

/** Builds three apps for the page and two servers into test-out/, and ends the run when one fails. */
export async function build() {
  for (const d of ['static', 'server', 'probe/files']) mkdirSync(join(root, 'test-out', d), { recursive: true })
  mkdirSync(store, { recursive: true })
  const mark = await markNow()
  const kept = (compile, name, to) => async () => {
    const at = join(root, to),
      copy = join(store, basename(to)),
      its = `${copy}.mark`
    if (existsSync(its) && readFileSync(its, 'utf8') === mark) {
      cpSync(copy, at)
      return { code: 0 }
    }
    const r = await compile(name, to)
    if (r.code) return r
    // The mark last, so that a copy cut off halfway is never taken for a whole one.
    rmSync(its, { force: true })
    cpSync(at, copy)
    writeFileSync(its, mark)
    return r
  }
  // One after the other for each kind: the compiler gives up on a build when enough others start.
  const each = async (...builds) => {
    for (const one of builds) {
      const r = await one()
      if (r.code) return r
    }
    return { code: 0 }
  }
  const built = await halves(
    () =>
      each(
        kept(wasm, 'todo', 'test-out/static/todo.wasm'),
        kept(wasm, 'counter', 'test-out/static/counter.wasm'),
        kept(wasm, 'probe', 'test-out/probe/files/probe.wasm'),
      ),
    () => each(kept(native, 'todoserver', 'test-out/server/todoserver'), kept(native, 'probeserver', 'test-out/probe/probeserver')),
  )
  for (const { code, text } of built)
    if (code) {
      console.error(text)
      process.exit(1)
    }
}

if (import.meta.main) {
  await build()
  // For the sandbox that builds beforehand: what Blood remembers of this folder is of no use in another, and is most of
  // the cache's size.
  if (process.argv.includes('--beforehand')) rmSync(join(cache, 'v1/ws'), { recursive: true, force: true })
}

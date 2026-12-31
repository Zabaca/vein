// What the browser checks build before the first one runs. `bun test/run.mjs` calls it, and toolroom.json's `build` runs
// this file by itself, so that a new sandbox starts with it built.
//
// Blood's own cache doesn't do that: what it remembers of a workspace is tied to that very folder, so every new clone
// compiles again, for minutes. So each output is kept beside Blood's cache, under a mark made from all it was built
// from, and is copied out while the mark still fits. After any change to those files Blood builds it.
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { homedir } from 'os'
import { basename, dirname, join } from 'path'
import { blood, cc, halves, native, root, wasm, wasmLd } from '../tools/blood.mjs'

const cache = join(homedir(), '.cache/blood'),
  store = join(cache, 'vein-built')

/** The name of a package.blood's own package: the `name:` directly inside `Package {`, not one of a `Dep`'s. */
function nameOf(text) {
  let depth = 0
  for (const [token, name] of text.matchAll(/\/\/.*|name:\s*"([^"\n]*)"|"[^"\n]*"|[{}]/g)) {
    if (token === '{') depth++
    else if (token === '}') depth--
    else if (name && depth === 1) return name
  }
}

/**
 * A mark for each package, by its name. It changes with the files of the package, of the packages its package.blood
 * names, and of theirs in turn, committed or not, and with what counts for all: the compiler, how it is run, the
 * workspace, the lock and the two scripts that build. Whatever can't be followed from a package.blood counts every
 * file of the repository, so that a stale output is never taken for a fresh one.
 */
export async function marks(names) {
  const listed = Bun.spawnSync(['git', 'ls-files', '-co', '--exclude-standard'], { cwd: root })
  if (!listed.success) throw Error(listed.stderr.toString())
  const files = listed.stdout
    .toString()
    .split('\n')
    .filter(f => f && existsSync(join(root, f)))
  const packages = files
    .filter(f => basename(f) === 'package.blood')
    .map(f => {
      const text = readFileSync(join(root, f), 'utf8')
      return { dir: dirname(f), text, name: nameOf(text) }
    })
  // A file belongs to the deepest package it is in: pkg/vein/server is a package of its own, not a part of pkg/vein.
  const owner = f => {
    for (let d = dirname(f); ; d = dirname(d)) {
      const its = packages.find(p => p.dir === d)
      if (its || d === '.') return its
    }
  }
  const compiler = (await blood(['--version'])).text

  return Object.fromEntries(
    names.map(name => {
      const uses = new Set(packages.filter(p => p.name === name))
      let doubt = !uses.size
      // A Set also gives what is added to it while it is walked, so this follows the names all the way.
      for (const { text } of uses) {
        // A folder named by its path, not by its package's name.
        if (/\.Path\b|"\.\.?\//.test(text)) doubt = true
        for (const other of packages) if (text.includes(`"${other.name}"`)) uses.add(other)
      }
      const hash = new Bun.CryptoHasher('sha256')
      const add = part => hash.update(`${part.length}:`).update(part)
      add(compiler)
      add(`${cc} ${wasmLd}`)
      const all = ['workspace.blood', 'package.lock', 'tools/blood.mjs', 'test/build.mjs']
      for (const f of files)
        if (doubt || all.includes(f) || uses.has(owner(f))) {
          add(f)
          add(readFileSync(join(root, f)))
        }
      return [name, hash.digest('hex')]
    }),
  )
}

/** Builds three apps for the page and two servers into test-out/, and ends the run when one fails. */
export async function build() {
  for (const d of ['static', 'server', 'probe/files']) mkdirSync(join(root, 'test-out', d), { recursive: true })
  mkdirSync(store, { recursive: true })
  const mark = await marks(['todo', 'counter', 'probe', 'todoserver', 'probeserver'])
  const kept = (compile, name, to) => async () => {
    const at = join(root, to),
      copy = join(store, basename(to)),
      its = `${copy}.mark`
    if (existsSync(its) && readFileSync(its, 'utf8') === mark[name]) {
      cpSync(copy, at)
      return { code: 0 }
    }
    const r = await compile(name, to)
    if (r.code) return r
    // The mark last, so that a copy cut off halfway is never taken for a whole one.
    rmSync(its, { force: true })
    cpSync(at, copy)
    writeFileSync(its, mark[name])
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

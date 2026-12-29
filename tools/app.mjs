// The app a `vein` command works on, and what has to be there before it can be built.
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { dirname, join, resolve } from 'path'
import { blood, cc, root, wasmLd } from './blood.mjs'

/** Something the user can put right: its message is all they need to see. */
export class Stop extends Error {}

const read = f => readFileSync(f, 'utf8')
// A Blood manifest without its comment lines.
const manifest = f => read(f).replace(/^\s*\/\/.*$/gm, '')
export const toolchain = () => manifest(join(root, 'workspace.blood')).match(/toolchain:\s*"([^"]+)"/)[1]

/** The folder of the app `from` is in: the one with `workspace.blood`, or else the nearest with `package.blood`. */
export function findApp(from = process.cwd()) {
  for (const name of ['workspace.blood', 'package.blood'])
    for (let d = resolve(from); ; d = dirname(d)) {
      if (existsSync(join(d, name))) return d
      if (d === dirname(d)) break
    }
  throw new Stop('There is no Blood app here: no workspace.blood or package.blood in this folder or above it. `vein new <name>` makes one.')
}

/** The folders of the app's packages. */
export function members(app) {
  const file = join(app, 'workspace.blood')
  if (!existsSync(file)) return [app]
  const list = manifest(file).match(/members:\s*\[([^\]]*)\]/)?.[1] ?? ''
  return [...list.matchAll(/"([^"]+)"/g)].flatMap(([, m]) => {
    const glob = m.match(/^(.*?)\/?(\*\*?)$/)
    if (!glob) return [join(app, m)]
    const top = join(app, glob[1])
    return readdirSync(top, { recursive: glob[2] === '**' })
      .map(d => join(top, d))
      .filter(d => !d.includes('node_modules') && existsSync(join(d, 'package.blood')))
  })
}

/** The commit this command is: what Bun noted when it installed Vein, or where a clone of it stands. */
export function own() {
  const tag = join(root, '.bun-tag')
  // From GitHub the note reads `owner-repo-1a2b3c4`, from any other Git address it is the whole commit.
  if (existsSync(tag))
    return read(tag)
      .trim()
      .match(/(?:^|-)([0-9a-f]{7,40})$/)?.[1]
  // Only Vein's own repository: an installed copy lies inside the app's.
  if (!existsSync(join(root, '.git'))) return
  const r = Bun.spawnSync(['git', 'rev-parse', 'HEAD'], { cwd: root })
  if (r.success) return r.stdout.toString().trim()
}

/** Stops when the app's Blood packages name another Vein than this command is. */
export function samePin(app) {
  const mine = own()
  for (const dir of new Set([app, ...members(app)])) {
    const file = join(dir, 'package.blood')
    if (!existsSync(file)) continue
    for (const [dep] of manifest(file).matchAll(/Dep\s*\{(?:[^{}]|\{[^{}]*\})*\}/g)) {
      const name = dep.match(/name:\s*"(vein(?:\.server)?)"/)?.[1],
        git = dep.match(/\.Git\s*\{([^}]*)\}/)?.[1]
      // A dependency that is a folder has no commit to hold it to.
      if (!name || !git) continue
      const rev = git.match(/rev:\s*"([^"]*)"/)?.[1]
      if (!rev) throw new Stop(`${file} takes ${name} from a tag or a branch. Name the commit instead: rev: "<40 characters>".`)
      if (!mine)
        throw new Stop(
          `This vein command can't tell which commit it is, so it can't be held against the ${rev} in ${file}. Run the one the app installs: bun install, then bun run dev.`,
        )
      if (!rev.startsWith(mine) && !mine.startsWith(rev))
        throw new Stop(
          `Two versions of Vein: this command is commit ${mine.slice(0, 12)}, and ${file} takes ${name} at ${rev.slice(0, 12)}.\n` +
            'Name one commit in both, for "vein" in package.json and for `rev` in each package.blood, then run bun install.',
        )
    }
  }
}

async function tried(args, cwd) {
  try {
    const p = Bun.spawn(args, { cwd, stdout: 'pipe', stderr: 'pipe' })
    const text = (await new Response(p.stdout).text()) + (await new Response(p.stderr).text())
    return { ok: (await p.exited) === 0, text: text.trim() }
  } catch (e) {
    return { ok: false, text: e.message }
  }
}

/** Stops, saying what to get, unless there is a Blood compiler and a C compiler that can make WebAssembly. */
export async function needs(cwd) {
  const missing = [],
    version = toolchain(),
    bin = process.env.BLOOD ?? 'blood'
  const b = await tried([bin, '--version'], cwd)
  if (!b.ok)
    missing.push(
      `No Blood compiler: \`${bin} --version\` failed (${b.text.split('\n')[0]}).\n` +
        `  Get Blood ${version} from https://github.com/anomalyco/blood/releases/tag/v${version} and put \`blood\` on your PATH, or set BLOOD to it.`,
    )
  const tmp = mkdtempSync(join(tmpdir(), 'vein-cc-'))
  writeFileSync(join(tmp, 'a.c'), 'int f(void) { return 0; }\n')
  const c = await tried(
    [
      cc,
      '--target=wasm32-unknown-unknown',
      '-nostdlib',
      '-Wl,--no-entry',
      ...(wasmLd ? [`--ld-path=${wasmLd}`] : []),
      '-o',
      'a.wasm',
      'a.c',
    ],
    tmp,
  )
  rmSync(tmp, { recursive: true, force: true })
  if (!c.ok)
    missing.push(
      `No C compiler that can make WebAssembly: \`${cc}\` couldn't (${c.text.split('\n')[0]}).\n` +
        "  On Linux, install your distribution's clang and lld (on Debian or Ubuntu: sudo apt install clang lld).\n" +
        "  On a Mac, Apple's clang can't: unpack wasi-sdk from https://github.com/WebAssembly/wasi-sdk/releases and set WASI_SDK to its folder.",
    )
  if (missing.length) throw new Stop(missing.join('\n'))
}

/** Gets the app's Blood packages, locking them first when `package.lock` is missing or no longer fits. */
export async function packages(app) {
  const fetch = () => blood(['pkg', 'fetch'], { cwd: app })
  let r = await fetch()
  // Locking anew would accept a package that isn't the one locked before, so that is left to the user.
  if (r.code && !/hash mismatch/.test(r.text)) {
    r = await blood(['pkg', 'lock'], { cwd: app })
    if (!r.code) r = await fetch()
  }
  if (r.code) throw new Stop(`The app's Blood packages couldn't be fetched.\n${r.text}`)
}

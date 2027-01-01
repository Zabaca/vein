#!/usr/bin/env bun
// The `vein` command. It works on the app in the folder it is run from; its own files are the ones it came with.
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'fs'
import { basename, join, relative, resolve } from 'path'
import { parseArgs } from 'util'
import { findApp, needs, own, packages, samePin, Stop } from './app.mjs'
import { halves, native, root, wasm } from './blood.mjs'
import { compress, uncompress } from './compress.mjs'
import { dev } from './dev.mjs'
import { refusal, whichHole } from './templates.mjs'
import { runTests } from './tests.mjs'

const USAGE = `usage:
  vein new <name>                         make a new app in the folder <name>
  vein dev [--port N] [--db FILE]         run the app and rebuild it when a file is saved
  vein build                              build the app into dist/
  vein test [--only "<words>"]            build the app and run its browser tests, the files in test/
                                          (--only: those whose name has these words)

An app made with \`vein new\` has its page in the package \`app\`, its server in \`server\` and its browser files in \`web/\`.
For another layout, name them: vein dev PAGE SERVER WEB, vein build PAGE [SERVER [WEB]], vein test PAGE SERVER [WEB].`

// Where the app's Blood packages and the command come from.
const REPO = process.env.VEIN_REPO ?? 'https://github.com/Zabaca/vein'

/** The whole commit, when all that is known is how it starts. */
async function whole(short) {
  if (short.length === 40) return short
  const listed = Bun.spawnSync(['git', 'ls-remote', REPO]).stdout.toString()
  const found = listed.split('\n').find(l => l.startsWith(short))
  if (found) return found.slice(0, 40)
  const hub = REPO.match(/github\.com\/([\w.-]+\/[\w.-]+?)(?:\.git)?$/)?.[1]
  if (hub) {
    const r = await fetch(`https://api.github.com/repos/${hub}/commits/${short}`, {
      headers: { accept: 'application/vnd.github.sha', 'user-agent': 'vein' },
    }).catch(() => null)
    const sha = r?.ok ? (await r.text()).trim() : ''
    if (/^[0-9a-f]{40}$/.test(sha)) return sha
  }
  throw new Stop(`Couldn't find the whole of commit ${short} at ${REPO}.`)
}

async function create(where) {
  const to = resolve(where),
    name = basename(to)
  // The name goes into package.json, into Blood text and onto the page.
  if (!/^[A-Za-z0-9][\w.-]*$/.test(name) || name === 'vein')
    throw new Stop(`\`${name}\` won't do as a name: use letters, digits, \`-\`, \`_\` and \`.\`, and not \`vein\` itself.`)
  if (existsSync(to) && readdirSync(to).length) throw new Stop(`${to} is there already and not empty.`)
  await needs(process.cwd())
  const mine = own()
  if (!mine) throw new Stop("This vein command can't tell which commit it is. Run it with: bunx github:Zabaca/vein new <name>")
  const commit = await whole(mine)
  const pin = REPO.startsWith('https://github.com/') ? `github:${REPO.slice(19)}#${commit}` : `git+${REPO}#${commit}`
  const template = join(import.meta.dir, 'template')
  for (const f of readdirSync(template, { recursive: true, withFileTypes: true })) {
    if (!f.isFile()) continue
    const from = join(f.parentPath, f.name),
      into = join(to, relative(template, from)).replace(/gitignore$/, '.gitignore')
    mkdirSync(join(into, '..'), { recursive: true })
    const values = { name, repo: REPO, commit, pin }
    writeFileSync(
      into,
      readFileSync(from, 'utf8').replace(/\{\{(\w+)\}\}/g, (_, k) => values[k]),
    )
  }
  console.log(
    `Made ${to}\n\n  cd ${where}\n  bun install\n  bun run dev\n\nbun run test opens it in a browser. Once, for that browser: bunx playwright install chromium`,
  )
}

/** Which packages and folder of browser files make up the app. */
function layout(app, names) {
  const [page, server, web] = names.length ? names : ['app', 'server', 'web']
  const folder = web ?? 'web'
  if (web && !existsSync(join(app, web))) throw new Stop(`There is no folder ${join(app, web)} of browser files.`)
  return { app, page, server, web: existsSync(join(app, folder)) ? join(app, folder) : null }
}

async function build({ app, page, server, web }, into = 'dist') {
  const dist = join(app, into),
    files = join(dist, 'files'),
    fresh = join(dist, '.new')
  const refused = refusal(app)
  if (refused) throw new Stop(refused)
  rmSync(fresh, { recursive: true, force: true })
  mkdirSync(fresh, { recursive: true })
  const done = await halves(
    () => wasm(page, join(fresh, `${page}.wasm`), { cwd: app }),
    () => (server ? native(server, join(fresh, server), { cwd: app }) : { code: 0 }),
  )
  // A mistake in shared code breaks both the same way.
  const wrong = [...new Set(done.filter(r => r.code).map(r => r.text))]
  if (wrong.length) {
    rmSync(fresh, { recursive: true, force: true })
    throw new Stop(whichHole(wrong.join('\n\n'), app) || 'The build failed without saying why.')
  }
  mkdirSync(files, { recursive: true })
  uncompress(files)
  // Vein's own files go in after the app's, so that theirs are the ones of this version.
  if (web) cpSync(web, files, { recursive: true })
  cpSync(join(root, 'web'), files, { recursive: true })
  // Moved into place, never written over: macOS refuses to run a program overwritten in place.
  renameSync(join(fresh, `${page}.wasm`), join(files, `${page}.wasm`))
  if (server) renameSync(join(fresh, server), join(dist, server))
  rmSync(fresh, { recursive: true, force: true })
  await compress(files)
}

/** Says in one line what to get when there is no browser to test in, before anything is built. */
async function needsBrowser() {
  try {
    const { browser } = await import('./browser.mjs')
    await (await browser()).close()
  } catch {
    throw new Stop(
      'No browser for the tests: run `bunx playwright install chromium` (on Linux add --with-deps), or set CHROMIUM to a Chromium you have.',
    )
  }
}

/** Builds the app into test-out/, apart from dist/, and runs the tests in test/ against it. */
async function test(parts, only) {
  if (!parts.server) throw new Stop("`vein test` needs the app's server: vein test PAGE SERVER [WEB].")
  if (!existsSync(join(parts.app, 'test'))) throw new Stop(`There is no folder ${join(parts.app, 'test')} of tests.`)
  await needsBrowser()
  console.log('building…')
  await build(parts, 'test-out')
  const out = join(parts.app, 'test-out')
  const env = { ...process.env, VEIN_TEST_SERVER: join(out, parts.server), VEIN_TEST_FILES: join(out, 'files') }
  process.exit(await runTests(parts.app, { only, env }))
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      port: { type: 'string', default: '3000' },
      db: { type: 'string', default: 'dev.db' },
      only: { type: 'string' },
      help: { type: 'boolean' },
    },
  })
  const [verb, ...names] = positionals
  if (values.help) return console.log(USAGE)
  if (verb === 'new' && names.length === 1) return create(names[0])
  if (
    !['dev', 'build', 'test'].includes(verb) ||
    names.length > 3 ||
    (verb !== 'build' && names.length === 1) ||
    (values.only !== undefined && (verb !== 'test' || !values.only))
  ) {
    console.error(USAGE)
    process.exit(2)
  }
  const app = findApp()
  await needs(app)
  samePin(app)
  await packages(app)
  const parts = layout(app, names)
  if (verb === 'test') return test(parts, values.only)
  if (verb === 'build') {
    await build(parts)
    const { page, server } = parts
    return console.log(server ? `built: dist/${server} 3000 dist/${page}.db dist/files` : `built: dist/files/${page}.wasm`)
  }
  return dev({ ...parts, port: Number(values.port), database: resolve(app, values.db) })
}

try {
  await main()
} catch (e) {
  if (!(e instanceof Stop) && !e?.code?.startsWith('ERR_PARSE_ARGS')) throw e
  console.error(e.message)
  process.exit(1)
}

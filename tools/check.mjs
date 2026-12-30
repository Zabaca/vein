// What can be checked without Blood or any package: the check toolroom.json names. The Blood tests and the browser
// checks run at GitHub, and CLAUDE.md asks for them before a change is handed in.
import { existsSync, readFileSync } from 'fs'
import { dirname, join, resolve } from 'path'

const root = resolve(import.meta.dir, '..'),
  read = f => readFileSync(join(root, f), 'utf8'),
  bad = []
const listed = Bun.spawnSync(['git', 'ls-files', '-co', '--exclude-standard'], { cwd: root })
if (!listed.success) throw Error(listed.stderr.toString())
const files = listed.stdout
  .toString()
  .split('\n')
  .filter(f => f && existsSync(join(root, f)))

// Every script parses, and what it imports from this repository is there.
const scripts = files.filter(f => /\.(js|mjs|jsx)$/.test(f))
for (const f of scripts) {
  try {
    const loader = f.endsWith('.jsx') ? 'jsx' : 'js'
    for (const { path } of new Bun.Transpiler({ loader }).scanImports(read(f).replace(/^#!.*/, '')))
      // The bridge is copied beside an app's own start.js when it is built.
      if (path.startsWith('.') && path !== './bridge.js' && !existsSync(join(root, dirname(f), path)))
        bad.push(`${f}: imports ${path}, which isn't there`)
  } catch (e) {
    bad.push(`${f}: ${e.errors?.map(x => `line ${x.position?.line}: ${x.message}`).join('; ') || e.message}`)
  }
}

for (const f of files.filter(f => f.endsWith('.json')))
  try {
    JSON.parse(read(f))
  } catch (e) {
    bad.push(`${f}: ${e.message}`)
  }

const workspace = read('workspace.blood')
for (const member of JSON.parse(workspace.match(/members:\s*(\[[^\]]*\])/)[1]))
  if (!existsSync(join(root, member, 'package.blood'))) bad.push(`workspace.blood: ${member} has no package.blood`)

// Blood is held to one version, named in several places.
const version = workspace.match(/toolchain:\s*"([^"]+)"/)[1]
const template = read('tools/template/workspace.blood').match(/toolchain:\s*"([^"]+)"/)?.[1]
if (template !== version) bad.push(`tools/template/workspace.blood: names Blood ${template}, but workspace.blood holds it to ${version}`)
for (const f of ['.github/workflows/check.yml', 'CLAUDE.md', 'README.md']) {
  const named = [...read(f).matchAll(/(?:Blood |blood-|releases\/(?:tag|download)\/v)(\d+\.\d+\.\d+)/g)].map(m => m[1])
  if (!named.length) bad.push(`${f}: doesn't name the Blood version`)
  for (const other of named) if (other !== version) bad.push(`${f}: names Blood ${other}, but workspace.blood holds it to ${version}`)
}

// The page at site/ has tests of its own, which need bun alone and take seconds.
const page = Bun.spawnSync([process.execPath, 'test', './.github/workflows/site/site.test.mjs'], { cwd: root })
if (!page.success) bad.push(`the page's tests failed:\n${page.stdout}${page.stderr}`)

console.log(bad.length ? bad.join('\n') : `ok: ${scripts.length} scripts parse, Blood is ${version} everywhere, the page's tests pass`)
process.exit(bad.length ? 1 : 0)

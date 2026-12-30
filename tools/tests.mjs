// How `vein test` runs the files in an app's test/ with Bun: all of them, those whose name has the words of `--only`,
// or the ones marked `test.only`.
import { readdirSync, readFileSync } from 'fs'
import { join } from 'path'

// Whether a test is marked to run alone. Bun only heeds the mark when it is told to, and told to with no mark it runs
// nothing, so comments and strings that merely mention it must not count. A quote in a regex, as in
// `/don't/`, opens no string: only one in backticks goes past the end of its line.
function marked(folder) {
  for (const f of readdirSync(folder, { recursive: true })) {
    const kind = f.match(/[._](?:test|spec)\.[cm]?([jt]sx?)$/)?.[1]
    if (!kind || f.includes('node_modules')) continue
    let code
    try {
      code = new Bun.Transpiler({ loader: kind }).transformSync(readFileSync(join(folder, f), 'utf8'))
    } catch {
      continue // Bun says what is wrong with it when it runs.
    }
    if (/\b(?:test|it|describe)\.only\b/.test(code.replace(/(["'])(?:\\.|(?!\1)[^\\\n])*\1|`(?:\\.|[^\\`])*`/g, '""'))) return true
  }
  return false
}

/** Runs the tests of the app in `cwd`, and gives the code to end with. */
export async function runTests(cwd, { only, env = process.env, out = process.stderr } = {}) {
  const pick = only === undefined ? (marked(join(cwd, 'test')) ? ['--only'] : []) : ['-t', RegExp.escape(only)]
  const p = Bun.spawn([process.execPath, 'test', './test/', ...pick], {
    cwd,
    env: { ...(out.isTTY ? { FORCE_COLOR: '1' } : {}), ...env },
    stdio: ['inherit', 'inherit', 'pipe'],
  })
  // Bun reports on the error side. It is passed on as it comes, and read for how many were left out.
  let said = ''
  const text = new TextDecoder()
  for await (const d of p.stderr) {
    out.write(d)
    said += text.decode(d, { stream: true })
  }
  const code = await p.exited
  if (only === undefined) return code
  const plain = Bun.stripANSI(said)
  if (/matched 0 tests/.test(plain)) {
    out.write(`No test has "${only}" in its name, so none was run.\n`)
    return code || 1
  }
  const left = Number(plain.match(/^\s*(\d+) filtered out$/m)?.[1] ?? 0)
  out.write(`--only "${only}": left out ${left} ${left === 1 ? 'test' : 'tests'} without those words in the name.\n`)
  return code
}

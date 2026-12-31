// Where in an app's source a function is, by the name its compiled form has. Blood 0.0.25 leaves no line numbers in
// WebAssembly, so this is as near as a mistake in the browser can be placed: the file, and the line the function
// begins on.
import { existsSync, readdirSync, readFileSync } from 'fs'
import { join, relative } from 'path'
import { members } from './app.mjs'

/**
 * `fn` is as in `app_app.tally$<hash>` without the hash: package and namespace, then the function. One in an `impl` is
 * named after the trait and the type alone, so `method` says which of them it was, when that is known. Answers
 * `app/app.blood:12`, or nothing.
 */
export function where(app, fn, method) {
  const dot = fn.indexOf('.')
  if (dot < 0) return ''
  const head = fn.slice(0, dot),
    item = fn.slice(dot + 1),
    type = item.match(/_for_(\w+?)_[0-9a-f]+$/)?.[1],
    name = item
      .split('.')
      .pop()
      .replace(/_[0-9a-f]{20,}$/, '')
  if (!/^\w+$/.test(type ?? name) || !/^\w*$/.test(method)) return ''
  for (const dir of members(app)) {
    if (!existsSync(dir)) continue
    for (const file of readdirSync(dir, { recursive: true })) {
      if (!file.endsWith('.blood') || file.includes('node_modules')) continue
      const text = readFileSync(join(dir, file), 'utf8'),
        namespace = text.match(/^namespace\s+(\w+)/m)?.[1]
      if (!namespace || !head.endsWith('_' + namespace)) continue
      let at = text.search(new RegExp(type ? `^impl\\b.*\\bfor\\s+${type}\\b` : `\\bfn\\s+(?:\\w+\\.)?${name}\\b`, 'm'))
      if (at < 0) continue
      let which = type ? '' : name
      if (type && method) {
        const inside = text.slice(at).search(new RegExp(`\\bfn\\s+${method}\\s*[(<]`))
        if (inside >= 0) {
          at += inside
          which = method
        }
      }
      return `${relative(app, join(dir, file))}:${text.slice(0, at).split('\n').length}${which ? `, where \`${which}\` begins` : ''}`
    }
  }
  return ''
}

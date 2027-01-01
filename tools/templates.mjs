// What `vein` reads in an app's `vein"..."` templates before compiling them.
//
// A template's fixed text is only known while the app runs, so the compiler can't say that `@clik=` is no event, or
// that the quotes in `@click="${Msg.Up}"` must go: both would stop the server at the first visitor. This reads the
// sources well enough to find those and to say where they are. It also guesses what type a hole has, from the types
// written in the app. A guess is made only where those say it for certain, and otherwise the hole is let through.
import { existsSync, readdirSync, readFileSync } from 'fs'
import { join, relative, resolve } from 'path'
import { members } from './app.mjs'
import { root } from './blood.mjs'

/** The events a template can name, as `template.blood` lists them. */
export const events = () => {
  const list = readFileSync(join(root, 'pkg/vein/template.blood'), 'utf8').match(/const EVENTS[^=]*=\s*\[([^\]]*)\]/)[1]
  return [...list.matchAll(/"([^"]+)"/g)].map(m => m[1])
}

const NAME = /[A-Za-z_]/,
  WORD = /[A-Za-z0-9_]/
const PAIRS = ['=>', '->', '==', '!=', '<=', '>=', '&&', '||', '+=', '-=', '??', '..']

// Blood's tokens. A string is one token; its holes hold tokens of their own, and a `vein` template keeps its parts:
// each character of its text, and each hole, with where in the file it is.
function lex(s) {
  let i = 0
  const templates = []
  function tokens(inHole) {
    const out = []
    let depth = 0
    while (i < s.length) {
      const c = s[i],
        at = i
      if (/\s/.test(c)) i++
      else if (s.startsWith('//', i)) while (i < s.length && s[i] !== '\n') i++
      else if (s.startsWith('/*', i)) i = (s.indexOf('*/', i + 2) + 1 || s.length - 1) + 1
      else if (NAME.test(c)) {
        while (i < s.length && WORD.test(s[i])) i++
        const word = s.slice(at, i)
        if ((word === 'r' || word === 'br') && /^#*"/.test(s.slice(i, i + 64))) out.push(raw(at))
        else if (s[i] === '"') out.push(string(at, word))
        else out.push({ t: 'id', v: word, at })
      } else if (/[0-9]/.test(c)) {
        while (i < s.length && (WORD.test(s[i]) || (s[i] === '.' && /[0-9]/.test(s[i + 1])))) i++
        out.push({ t: 'num', v: s.slice(at, i), at })
      } else if (c === '"') out.push(string(at, ''))
      else if (c === "'") {
        i++
        while (i < s.length && s[i] !== "'" && s[i] !== '\n') i += s[i] === '\\' ? 2 : 1
        i++
        out.push({ t: 'char', v: s.slice(at, i), at })
      } else {
        if (inHole && c === '}' && depth === 0) return out
        if (c === '{') depth++
        if (c === '}') depth--
        const v = PAIRS.find(p => s.startsWith(p, i)) ?? c
        i += v.length
        out.push({ t: 'p', v, at })
      }
    }
    return out
  }
  function raw(at) {
    const hashes = s.slice(i).match(/^#*/)[0]
    const end = s.indexOf('"' + hashes, i + hashes.length + 1)
    i = end < 0 ? s.length : end + 1 + hashes.length
    return { t: 'str', v: '', at }
  }
  function string(at, prefix) {
    const quote = s.startsWith('"""', i) ? '"""' : '"'
    i += quote.length
    const parts = []
    while (i < s.length && !s.startsWith(quote, i)) {
      if (s[i] === '\\') {
        const e = s[i + 1]
        parts.push({ c: e === 'n' ? '\n' : e === 't' ? '\t' : e, at: i })
        i += 2
      } else if (s[i] === '$' && s[i + 1] === '{') {
        const from = i
        i += 2
        const code = tokens(true)
        i++
        parts.push({ hole: code, at: from, end: i })
      } else if (s[i] === '$' && NAME.test(s[i + 1] ?? '')) {
        const from = i++
        while (i < s.length && WORD.test(s[i])) i++
        parts.push({ hole: [{ t: 'id', v: s.slice(from + 1, i), at: from + 1 }], at: from, end: i })
      } else {
        parts.push({ c: s[i], at: i })
        i++
      }
    }
    i += quote.length
    const token = { t: 'str', v: prefix, at, parts }
    if (prefix === 'vein') templates.push(token)
    return token
  }
  return { tokens: tokens(false), templates }
}

/** Where the bracket that opens at `from` closes. */
function close(tokens, from) {
  let depth = 0
  for (let i = from; i < tokens.length; i++) {
    const v = tokens[i].t === 'p' && tokens[i].v
    if (v === '{' || v === '(' || v === '[') depth++
    else if ((v === '}' || v === ')' || v === ']') && --depth === 0) return i
  }
  return tokens.length
}

/** A type as written from `from`, up to what ends it, without namespaces: `Vec<html.Html>` is `Vec<Html>`. */
function typeAt(tokens, from) {
  let depth = 0,
    text = ''
  for (let i = from; i < tokens.length; i++) {
    const { t, v } = tokens[i]
    if (t !== 'id' && !['.', '<', '>', ',', '(', ')', '[', ']', '->'].includes(v)) break
    if (v === '<' || v === '(' || v === '[') depth++
    if (v === '>' || v === ')' || v === ']') depth--
    if (depth < 0 || (depth === 0 && (v === ',' || v === '->'))) break
    // The next field or line, with no comma between.
    if (depth === 0 && t === 'id' && text && !text.endsWith('.')) break
    text += v
  }
  return text.replace(/\b[a-z_]\w*\./g, '')
}

/** What the file declares: structs with their fields' types, the enums of messages, and functions with their parameters. */
function declared(tokens, into) {
  const fns = [],
    impls = []
  let msg = false
  for (let i = 0; i < tokens.length; i++) {
    const { t, v } = tokens[i]
    if (t === 'p' && v === '@' && tokens[i + 1]?.v === 'derive') {
      const end = close(tokens, i + 2)
      msg ||= tokens.slice(i + 2, end).some((x, k, all) => x.v === 'Msg' && all[k - 2]?.v === 'vein')
      i = end
    } else if (t !== 'id') continue
    else if (v === 'enum') {
      if (msg) into.messages.add(tokens[i + 1]?.v)
      msg = false
    } else if (v === 'struct') {
      msg = false
      const name = tokens[i + 1]?.v
      let open = i + 2
      while (open < tokens.length && tokens[open].v !== '{') open++
      const end = close(tokens, open),
        fields = new Map()
      let depth = 0
      for (let k = open + 1; k < end; k++) {
        const x = tokens[k].v
        if (x === '{' || x === '(' || x === '[') depth++
        else if (x === '}' || x === ')' || x === ']') depth--
        else if (depth === 0 && tokens[k].t === 'id' && tokens[k + 1]?.v === ':') fields.set(x, typeAt(tokens, k + 2))
      }
      if (!into.structs.has(name)) into.structs.set(name, [])
      into.structs.get(name).push(fields)
    } else if (v === 'impl') {
      let open = i + 1,
        forAt = 0
      while (open < tokens.length && tokens[open].v !== '{') {
        if (tokens[open].v === 'for') forAt = open
        open++
      }
      if (forAt) impls.push({ from: open, to: close(tokens, open), self: typeAt(tokens, forAt + 1).replace(/<.*/, '') })
    } else if (v === 'fn') {
      let open = i + 1
      while (open < tokens.length && tokens[open].v !== '(') open++
      const end = close(tokens, open),
        params = new Map()
      for (let k = open + 1; k < end; k++)
        if (tokens[k].t === 'id' && tokens[k + 1]?.v === ':') params.set(tokens[k].v, typeAt(tokens, k + 2))
      // The body's `{`: past what the function answers with and fails with, which may hold braces of their own.
      let body = end + 1
      while (body < tokens.length && tokens[body].v !== '{' && tokens[body].v !== 'fn') {
        if (tokens[body].v === 'fails' || tokens[body].v === 'needs') body = close(tokens, body + 1)
        body++
      }
      if (tokens[end + 1]?.v === '->') {
        const name = tokens[i + 1]?.v
        if (!into.returns.has(name)) into.returns.set(name, new Set())
        into.returns.get(name).add(typeAt(tokens, end + 2))
      }
      if (tokens[body]?.v === '{') fns.push({ from: tokens[body].at, to: tokens[close(tokens, body)]?.at ?? Infinity, body, params })
    }
  }
  for (const f of fns) f.self = impls.find(m => m.from < f.body && f.body < m.to)?.self
  return fns
}

/** Whether `name` is bound anew between the start of the function's body and `at`, so that the parameter's type says nothing. */
function rebound(file, fn, name) {
  const { tokens, lineOf } = file
  for (let i = fn.body; i < tokens.length && tokens[i].at < fn.at; i++) {
    const v = tokens[i].v
    if (v === name && tokens[i + 1]?.v === ':') return true
    if (v === 'let' || v === 'for' || v === 'is')
      for (let k = i + 1; k < tokens.length && !['=', 'in', '{'].includes(tokens[k].v); k++) {
        if (tokens[k].v === name) return true
        if (lineOf(tokens[k].at) !== lineOf(tokens[i].at)) break
      }
    if (v === '=>')
      for (let k = i - 1; k >= 0 && lineOf(tokens[k].at) === lineOf(tokens[i].at); k--) if (tokens[k].v === name) return true
  }
  return false
}

const number = /^([ui](8|16|32|64|size)|f(32|64))$/
const plain = type => type === 'str' || type === 'bool' || number.test(type) || /^(Html|Attr|Option<Attr>|Vec<Html>)$/.test(type)
const called = type =>
  type === 'str'
    ? 'text (str)'
    : type === 'bool'
      ? 'true or false (bool)'
      : number.test(type)
        ? `a number (${type})`
        : type.includes('Attr')
          ? 'an attribute'
          : 'HTML'

/** The type of the expression in a hole, or none where the sources don't say it for certain. */
function typeOf(code, file, fn, known) {
  if (!code.length) return
  if (code.length === 1) {
    const [one] = code
    if (one.t === 'str') return one.v === 'vein' || one.v === 'html' ? 'Html' : one.v === '' ? 'str' : undefined
    if (one.t === 'num') return /^\d[\d_]*$/.test(one.v) ? 'i64' : undefined
    if (one.v === 'true' || one.v === 'false') return 'bool'
  }
  if (code[0].v === 'if') {
    // The first branch says the type, when it is one expression. After `is`, braces may be a pattern's.
    const open = code.findIndex(x => x.v === '{')
    if (open < 0 || code.slice(0, open).some(x => x.v === 'is')) return
    const branch = code.slice(open + 1, close(code, open))
    return branch.some(x => x.v === 'let' || x.v === '=' || x.v === 'return') ? undefined : typeOf(branch, file, fn, known)
  }
  if (code[0].v === 'match') return
  // What is at the top level, outside every bracket.
  const top = []
  for (let i = 0, depth = 0; i < code.length; i++) {
    const v = code[i].t === 'p' && code[i].v
    if (v === '}' || v === ')' || v === ']') depth--
    if (depth === 0) top.push(i)
    if (v === '{' || v === '(' || v === '[') depth++
  }
  const op = (...all) => top.find(i => code[i].t === 'p' && all.includes(code[i].v))
  if (op('??') !== undefined) return
  // Not `<` and `>`, which may hold a call's types, as in `make<Msg>(x)`.
  if (op('==', '!=', '<=', '>=', '&&', '||') !== undefined || code[0].v === '!') return 'bool'
  const sum = op('+', '-', '*', '/', '%')
  if (sum > 0) {
    const left = typeOf(code.slice(0, sum), file, fn, known)
    return left && number.test(left) ? left : undefined
  }
  // `x.len()` and the like.
  const last = top.at(-2)
  if (code[last]?.v === '(' && code[last - 2]?.v === '.') {
    const method = code[last - 1].v
    if (method === 'len') return 'u64'
    if (['is_empty', 'contains', 'starts_with', 'ends_with'].includes(method)) return 'bool'
    if (method === 'clone') return typeOf(code.slice(0, last - 2), file, fn, known)
  }
  if (code.length % 2 === 0 || !code.every((x, i) => (i % 2 ? x.v === '.' : x.t === 'id'))) return
  const [first, ...fields] = code.filter((_, i) => !(i % 2)).map(x => x.v)
  if (!fn || !fn.params.has(first) || rebound(file, fn, first)) return
  let type = fn.params.get(first)
  for (const field of fields) {
    const name = (type === 'Self' ? fn.self : type)?.replace(/<.*/, '')
    // Two structs of one name, in two packages, have to agree.
    const found = new Set((known.structs.get(name) ?? [undefined]).map(f => f?.get(field)))
    if (found.size !== 1) return
    ;[type] = found
    if (!type) return
  }
  return type === 'Self' ? fn.self : type
}

const html = type => type === 'Html' || type === 'Vec<Html>'

/** The tokens of what `let` binds, from `from`: to the end of its line, or of the bracket that is open there. */
function bound(tokens, from, file) {
  let depth = 0,
    i = from
  for (; i < tokens.length; i++) {
    const v = tokens[i].t === 'p' && tokens[i].v
    if (v === '{' || v === '(' || v === '[') depth++
    else if (v === '}' || v === ')' || v === ']') depth--
    if (depth < 0) break
    if (depth === 0 && (!tokens[i + 1] || file.lineOf(tokens[i + 1].at) !== file.lineOf(tokens[i].at)) && tokens[i + 1]?.v !== '.') {
      i++
      break
    }
  }
  return tokens.slice(from, i)
}

/**
 * Whether the expression in a hole is HTML, where the sources say so for certain: more is followed than [[typeOf]]
 * does, to a list's rows, what a `let` binds and what a function answers with.
 */
function isHtml(code, file, fn, known, seen = new Set()) {
  if (!code.length) return false
  const type = typeOf(code, file, fn, known)
  if (type) return html(type)
  if (code[0].v === 'if') {
    const open = code.findIndex(x => x.v === '{')
    if (open < 0 || code.slice(0, open).some(x => x.v === 'is')) return false
    return isHtml(code.slice(open + 1, close(code, open)), file, fn, known, seen)
  }
  // A call that is the whole expression: `name(..)` or `a.b(..)`.
  const open = code.findIndex(x => x.v === '(')
  if (open > 0 && close(code, open) === code.length - 1) {
    const path = code
      .slice(0, open)
      .map(x => x.v)
      .join('')
    if (/^(vein\.(time|put|put_with)|html\.Html\.(concat|empty|raw_trusted))$/.test(path)) return true
    if (/^\w+\.each$/.test(path)) return fn?.params.get(code[0].v) === 'Page'
    const returns = open === 1 && known.returns.get(path)
    return !!returns && returns.size === 1 && html([...returns][0])
  }
  if (code.length !== 1 || code[0].t !== 'id' || !fn || seen.has(code[0].v)) return false
  // The last `let` of that name before the hole.
  const { tokens } = file,
    name = code[0].v
  seen.add(name)
  for (let i = tokens.findLastIndex(x => x.at < fn.at); i > fn.body; i--) {
    if (tokens[i].v !== name || tokens[i - 1].v !== 'let') continue
    // One whose block has ended, or a later binding of another kind, leaves the type unsaid.
    for (let k = i, depth = 0; k < tokens.length && tokens[k].at < fn.at; k++) {
      if (tokens[k].v === '{') depth++
      else if (tokens[k].v === '}' && --depth < 0) return false
    }
    if (rebound(file, { ...fn, body: i + 1 }, name)) return false
    if (tokens[i + 1]?.v === ':') return html(typeAt(tokens, i + 2))
    return tokens[i + 1]?.v === '=' && isHtml(bound(tokens, i + 2, file), file, fn, known, seen)
  }
  return false
}

/** Why there is no place for HTML in these, and what to write instead. */
const NO_HTML = {
  script: 'what is in it is code.\nPut what the script needs into an attribute of an element, such as data-rows="${…}", and read it there.',
  style: 'what is in it is CSS.\nWrite the rules in app.css, and a number or a colour as ${…} in them or in a style="…".',
  textarea: 'it holds text, which would show the tags.\nWrite its text, such as <textarea>${m.text}</textarea>, with a str.',
  title: 'it holds text, which would show the tags.\nWrite its text, such as <title>${m.name}</title>, with a str.',
  template: 'Vein can’t fill one.\nWrite the rows where they are to show, such as <ul>${rows}</ul>.',
}

/** Whether a hole plainly holds a message: a variant of an enum that derives `vein.Msg`. */
function message(code, messages) {
  let k = 0
  const path = []
  while (code[k]?.t === 'id' && code[k + 1]?.v === '.') {
    path.push(code[k].v)
    k += 2
  }
  if (code[k]?.t !== 'id') return false
  path.push(code[k].v)
  const after = code[k + 1]?.v
  if (after && !((after === '(' || after === '{') && close(code, k + 1) === code.length - 1)) return false
  // A variant has a capital, which tells it from a function beside the enum.
  return path.length > 1 && messages.has(path.at(-2)) && /^[A-Z]/.test(path.at(-1))
}

function distance(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)])
  for (let j = 0; j <= b.length; j++) d[0][j] = j
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++) {
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
      // Two letters the wrong way round are one mistake.
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1)
    }
  return d[a.length][b.length]
}

function nearest(name, all) {
  const [best] = all.map(e => [distance(name.toLowerCase(), e), e]).sort((a, b) => a[0] - b[0])
  return best[0] <= Math.min(2, Math.floor(name.length / 2)) ? best[1] : null
}

// Follows a template's HTML far enough to know which `@` begins an attribute's name, and checks those.
function mistakesIn(template, file, fn, known, all, say) {
  const { source } = file,
    parts = template.parts
  const blank = c => c !== undefined && /[ \t\r\n\f]/.test(c)
  const shown = hole => source.slice(hole.at, hole.end).replace(/\s+/g, ' ')
  const text = (from, word) => word.split('').every((c, k) => parts[from + k]?.c?.toLowerCase() === c)
  const is = part => part && !part.hole && !blank(part.c) && !'/>='.includes(part.c)
  // A message anywhere but after `@event=` stops the server too, as in `onclick=${Msg.Up}`.
  const stray = (part, written) => {
    if (part?.hole && message(part.hole, known.messages))
      say(part.at, `A message goes only after an event's name, but this one is ${written}.\nWrite: @click=${shown(part)}`)
  }
  // A hole of HTML in `place`, which takes none.
  const noHtml = (part, place) => {
    if (part?.hole && isHtml(part.hole, file, fn, known))
      say(part.at, `A \`<${place}>\` takes no HTML, and \`${shown(part)}\` is HTML: ${NO_HTML[place]}`)
  }
  let i = 0,
    tag = null,
    templates = 0
  while (i < parts.length) {
    const part = parts[i]
    if (tag === null) {
      if (part.hole) {
        stray(part, 'in the text of the page')
        if (templates) noHtml(part, 'template')
      } else if (text(i, '<!--')) {
        for (i += 4; i < parts.length && !text(i, '-->'); i++);
        i += 3
        continue
      } else if (part.c === '<' && /[A-Za-z/]/.test(parts[i + 1]?.c ?? '')) {
        tag = parts[++i].c === '/' ? '/' : ''
        if (tag) i++
        for (; is(parts[i]); i++) tag += parts[i].c.toLowerCase()
        continue
      }
      i++
      continue
    }
    if (!part.hole && part.c === '>') {
      i++
      if (tag === 'template') templates++
      else if (tag === '/template') templates--
      // Inside these, `<` begins no tag.
      if (['script', 'style', 'textarea', 'title'].includes(tag))
        for (const end = '</' + tag; i < parts.length && !text(i, end); i++) {
          stray(parts[i], 'in the text of the page')
          noHtml(parts[i], tag)
        }
      tag = null
      continue
    }
    if (part.hole) stray(part, 'by itself in a tag')
    if (part.hole || blank(part.c) || part.c === '/') {
      i++
      continue
    }
    // An attribute: its name, and what it says.
    const start = i
    let name = ''
    for (; is(parts[i]) || (i === start && parts[i]?.c === '='); i++) name += parts[i].c
    let k = i
    while (blank(parts[k]?.c)) k++
    let value = null,
      quote = null,
      spaced = k !== i
    if (parts[k]?.c === '=') {
      let v = k + 1
      while (blank(parts[v]?.c)) v++
      spaced ||= v !== k + 1
      value = []
      if (parts[v]?.c === '"' || parts[v]?.c === "'") {
        quote = parts[v].c
        for (v++; v < parts.length && parts[v].c !== quote; v++) value.push(parts[v])
        v++
      } else for (; v < parts.length && !blank(parts[v].c) && parts[v].c !== '>'; v++) value.push(parts[v])
      i = v
    }
    // `/>` ends the tag; it is not part of a value without quotes.
    if (value && !quote && value.at(-1)?.c === '/' && parts[i]?.c === '>') value.pop()
    const hole = value?.find(p => p.hole)
    if (name[0] !== '@') {
      if (hole) stray(hole, `what \`${name}=\` says`)
      continue
    }
    const at = parts[start].at,
      event = name.slice(1),
      written = hole ? shown(hole) : '${…}'
    if (!all.includes(event)) {
      const near = nearest(event, all)
      say(
        at,
        `Vein has no event \`${name}\`.${near ? ` Did you mean \`@${near}\`?\nWrite: @${near}=${written}` : ''}\n` +
          `The events are ${all.map(e => '@' + e).join(', ')}.`,
      )
    } else if (quote)
      say(
        at,
        `\`${name}\` takes its message without quotes.\nWrite: ${name}=${value.length === 1 && hole ? written : '${…}, such as @click=${Msg.Up}'}`,
      )
    else if (value?.length !== 1 || !hole || spaced)
      say(at, `\`${name}\` takes one hole right after its \`=\`, with a message in it.\nWrite: ${name}=${written}`)
    else if (start > 0 && !blank(parts[start - 1].c)) say(at, `\`${name}\` needs a space before it.`)
    else {
      const type = typeOf(hole.hole, file, fn, known)
      if (type && plain(type))
        say(
          at,
          `\`${name}\` takes a message, but \`${written}\` is ${called(type)}.\nWrite a message of your app's, such as ${name}=\${Msg.Up}`,
        )
    }
  }
}

/** Every `.blood` file of the app's packages. */
function sources(app) {
  const found = new Set()
  const walk = dir => {
    if (!existsSync(dir)) return
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.name.startsWith('.') || ['node_modules', 'dist', 'dev-out', 'test-out'].includes(e.name)) continue
      if (e.isDirectory()) walk(join(dir, e.name))
      // Blood leaves tests out of what it builds, and one may write a mistake on purpose.
      else if (e.name.endsWith('.blood') && !e.name.endsWith('_tests.blood')) found.add(join(dir, e.name))
    }
  }
  for (const d of members(app)) walk(d)
  return [...found].sort()
}

/** Reads the app's sources. `files` gives them instead, as a name and its text. */
function read(app, files = sources(app).map(f => [relative(app, f), readFileSync(f, 'utf8')])) {
  const known = { structs: new Map(), messages: new Set(), returns: new Map() }
  const read = files.map(([name, source]) => {
    const starts = [0]
    for (let i = source.indexOf('\n'); i >= 0; i = source.indexOf('\n', i + 1)) starts.push(i + 1)
    const lineOf = at => {
      let low = 0,
        high = starts.length
      while (high - low > 1) {
        const mid = (low + high) >> 1
        if (starts[mid] <= at) low = mid
        else high = mid
      }
      return low + 1
    }
    const position = at => ({ line: lineOf(at), column: [...source.slice(starts[lineOf(at) - 1], at)].length + 1 })
    const { tokens, templates } = lex(source)
    const fns = declared(tokens, known)
    // The innermost function around a template, and how far into it the template is.
    const around = template => {
      const fn = fns.filter(f => f.from < template.at && template.at < f.to).at(-1)
      return fn && { ...fn, at: template.at }
    }
    return { name, source, tokens, templates, lineOf, position, around }
  })
  return { files: read, known }
}

/** What is wrong with the events of the app's templates, in the order of the sources. */
export function mistakes(app, files) {
  const { files: all, known } = read(app, files),
    list = events(),
    found = []
  for (const file of all)
    for (const template of file.templates) {
      mistakesIn(template, file, file.around(template), known, list, (at, what) => {
        const { line, column } = file.position(at)
        const text = file.source.split('\n')[line - 1].replace(/\t/g, ' '),
          margin = ' '.repeat(String(line).length)
        found.push({
          file: file.name,
          line,
          column,
          text: `${file.name}:${line}:${column}: ${what}\n ${margin} |\n ${line} | ${text}\n ${margin} | ${' '.repeat(column - 1)}^`,
        })
      })
    }
  return found.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.column - b.column)
}

/** All that is wrong, as one text to show, or nothing. */
export const refusal = app => mistakes(app).map(m => m.text).join('\n\n') || null

/**
 * Blood reports a hole of a wrong type at the line where its template begins. Adds the lines of the holes that have that
 * type, where the sources say which; otherwise the text stays as it is.
 */
export function whichHole(text, app, files) {
  const wrong = /no impl of `vein\.Hole` for `([^`]+)`.*? at (\S+?):(\d+):(\d+)/g
  if (!wrong.test(text)) return text
  const { files: all, known } = read(app, files)
  return text.replace(wrong, (said, type, path, line, column) => {
    const file = all.find(f => resolve(app, f.name) === resolve(app, path))
    const template = file?.templates.find(t => {
      const p = file.position(t.at)
      return p.line === Number(line) && p.column === Number(column)
    })
    if (!template) return said
    const bare = type.replace(/\b[a-z_]\w*\./g, '')
    const holes = template.parts.filter(p => p.hole && typeOf(p.hole, file, file.around(template), known) === bare)
    const where = holes.map(h => {
      const p = file.position(h.at)
      return `${path}:${p.line}:${p.column} \`${file.source.slice(h.at, h.end).replace(/\s+/g, ' ')}\``
    })
    return where.length ? `${said}\n  Vein: the hole of that type is at ${where.join(' and at ')}` : said
  })
}

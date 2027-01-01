// What `vein` refuses in a template before it compiles the app (tools/templates.mjs). Needs neither Blood nor a browser.
import { expect, test } from 'bun:test'
import { readFileSync } from 'fs'
import { join } from 'path'
import { events, mistakes, whichHole } from '../tools/templates.mjs'
import { root } from '../tools/blood.mjs'

const APP = `namespace app

@derive(std.Json, vein.Msg)
pub enum Msg {
    Up
    Pick(u64)
}

@derive(vein.Model)
pub struct Model {
    count: u64 = 0
    name: str = ""
}
`
const page = template => `${APP}
impl vein.Program<Msg, vein.NoReply> for Model {
    fn draw(m: Self, mut page: vein.Page) -> html.Html {
        vein"""
        ${template}
        """
    }
}
`
const component = template => `${APP}
pub struct Props<O> { pub label: str, pub yes: O }
pub struct Menu { pub open: bool = false }

impl<O: std.Json> vein.Component<Props<O>, Msg, O> for Menu {
    fn draw(c: Menu, p: Props<O>) -> html.Html {
        vein"""
        ${template}
        """
    }
}
`
const read = source => mistakes('/app', [['app.blood', source]])

// Where `needle` is in the source, as `line:column`.
const where = (source, needle) => {
  const before = source.slice(0, source.indexOf(needle)).split('\n')
  return `${before.length}:${before.at(-1).length + 1}`
}

const rows = [
  ['quotes around the message', '@click="${Msg.Up}"', '@click', /without quotes.\nWrite: @click=\$\{Msg.Up\}/],
  ['single quotes', "@click='${Msg.Up}'", '@click', /without quotes/],
  ['an event Vein hasn’t', '@dblclick=${Msg.Up}', '@dblclick', /no event `@dblclick`[^]*The events are @click, @input/],
  ['a misspelled event', '@clik=${Msg.Up}', '@clik', /Did you mean `@click`\?\nWrite: @click=\$\{Msg.Up\}/],
  ['a capital', '@Click=${Msg.Up}', '@Click', /Did you mean `@click`/],
  ['a number for a message', '@click=${m.count}', '@click', /takes a message, but `\$\{m.count\}` is a number \(u64\)/],
]
for (const [what, written, needle, says] of rows) {
  for (const [kind, make, hole] of [
    ['page', page, written],
    ['component', component, written.replace('m.count', 'c.open').replaceAll('Msg.Up', 'Msg.Pick(1)')],
  ]) {
    test(`${what}, in a ${kind}, is refused at its line`, () => {
      const source = make(`<p>Hello</p>\n        <button ${hole}>x</button>`)
      const [found, ...more] = read(source)
      expect(more).toEqual([])
      expect(`${found.line}:${found.column}`).toBe(where(source, needle))
      expect(found.text).toStartWith(`app.blood:${found.line}:${found.column}: `)
      const expected =
        kind === 'page'
          ? says
          : new RegExp(says.source.replaceAll('Msg.Up', 'Msg.Pick\\(1\\)').replace('m.count', 'c.open').replace('a number \\(u64\\)', 'true or false'))
      expect(found.text).toMatch(expected)
    })
  }
}

test('other values that are no message', () => {
  for (const [hole, says] of [
    ['${"Up"}', 'text (str)'],
    ['${3}', 'a number'],
    ['${true}', 'true or false'],
    ['${"${m.count}"}', 'text (str)'],
    ['${m.name.clone()}', 'text (str)'],
    ['${m.name.len()}', 'a number'],
    ['${m.count + 1}', 'a number'],
    ['${!m.name.is_empty()}', 'true or false'],
    ['${if m.count > 0 { "a" } else { "b" }}', 'text (str)'],
  ])
    expect(read(page(`<button @click=${hole}>x</button>`))[0]?.text).toContain(says)
})

test('a message anywhere but after an event', () => {
  for (const template of ['<button onclick=${Msg.Up}>x</button>', '<button click=${Msg.Up}>x</button>', '<p>${app.Msg.Pick(2)}</p>'])
    expect(read(page(template))[0]?.text).toContain('A message goes only after')
})

test('spaces, a missing hole and a missing space', () => {
  for (const template of [
    '<button @click = ${Msg.Up}>x</button>',
    '<button @click=Up>x</button>',
    '<button @click>x</button>',
    '<button class="a"@click=${Msg.Up}>x</button>',
  ])
    expect(read(page(template))).toHaveLength(1)
})

test('what only looks like an event is left alone', () => {
  const templates = [
    '<p>Ask @clik="here", or write to someone@example.com= ${m.name}</p>',
    '<a href="mailto:someone@example.com" title="@dblclick=${m.name}">@me=${m.count}</a>',
    '<a href=mailto:someone@example.com>mail</a>',
    '<!-- <button @clik="${Msg.Up}"> -->',
    '<p>a < b @x=${m.count}</p>',
    '<textarea @input=${Msg.Up}><button @clik=${m.count}></textarea>',
    // A hole over several lines, with strings, braces and a template inside.
    '<button class="${if m.count > 0 {\n            "one } @clik= {"\n        } else { \'}\' }}" @click=${\n            Msg.Pick(m.count)\n        }>x</button>',
    '<button ${html.flag("hidden", m.name == "@clik=")} @keydown.enter=${Msg.Up}/>',
    '<my-thing @dismiss=${Msg.Up}></my-thing>',
    '${vein.put_with("edit", Dialog {}, props, html"<b>@x=</b>")}',
    '<li @reorder=${Msg.Pick(0)} @keydown.escape=${p.yes}>x</li>',
    // Values the command can't be sure of, and calls beside an enum of messages.
    '<b @click=${wrap<app.Msg>(m.count)} @input=${m.next ?? Msg.Up}>${Msg.label(1)}</b>',
    '<b @click=${if m.count > 0 {\n            let same = m.count == 1\n            Msg.Up\n        } else { Msg.Up }}>x</b>',
  ]
  for (const template of templates) expect(read(page(template))).toEqual([])
  // Blood's own comments and strings.
  expect(read(`${APP}\n// vein""" <b @clik=\${Msg.Up}> """\nfn f() -> str { "<b @clik=1> vein\\"" }\n`)).toEqual([])
})

test('a template inside another’s hole is read too', () => {
  const source = page('<div>${vein.put_with("e", Dialog {}, props, vein"""\n            <b @clik=${Msg.Up}>x</b>\n            """)}</div>')
  expect(read(source).map(m => `${m.line}:${m.column}`)).toEqual([where(source, '@clik')])
})

test('a name bound anew says nothing about its type', () => {
  const source = `${APP}
fn row(m: Model, all: Vec<Pick>) -> html.Html {
    for m in all {
        return vein"""
        <button @click=\${m.count}>x</button>
        """
    }
}
`
  expect(read(source)).toEqual([])
})

test('the events are the list in template.blood, and the browser’s script names no other', () => {
  expect(events()).toContain('keydown.enter')
  const bridge = readFileSync(join(root, 'web/bridge.js'), 'utf8').match(/const EVENTS = \{([^}]*)\}/)[1]
  for (const [, name] of bridge.matchAll(/'([^']+)'/g)) expect(events()).toContain(name)
})

test('Vein’s own examples and the app of vein new pass', () => {
  expect(mistakes(root)).toEqual([])
  expect(mistakes(join(root, 'tools/template'))).toEqual([])
})

test('a wrong type in a hole gets the hole’s line beside the template’s', () => {
  const source = page('<h1>${m.name}</h1>\n        <p>${m}</p>')
  const [line] = where(source, 'vein"""').split(':')
  const said = `[check] rejected trait_impl: no impl of \`vein.Hole\` for \`app.Model\` (app.x) at app.blood:${line}:9 (expr 8)\n  hint: …`
  expect(whichHole(said, '/app', [['app.blood', source]])).toContain(`\n  Vein: the hole of that type is at app.blood:${where(source, '${m}</p>')} \`\${m}\``)
  const unknown = said.replace('app.Model', 'app.Other')
  expect(whichHole(unknown, '/app', [['app.blood', source]])).toBe(unknown)
})

// Places that take no HTML, each with HTML that the sources say for certain.
const NO_HTML = [
  ['script', '<script>${rows}</script>', /A `<script>` takes no HTML, and `\$\{rows\}` is HTML[^]*data-rows/],
  ['style', '<style>${rows}</style>', /A `<style>` takes no HTML[^]*app\.css/],
  ['textarea', '<textarea>${rows}</textarea>', /A `<textarea>` takes no HTML[^]*with a str/],
  ['title', '<svg><title>${rows}</title></svg>', /A `<title>` takes no HTML[^]*with a str/],
  ['template', '<template><ul>${rows}</ul></template>', /A `<template>` takes no HTML[^]*<ul>\$\{rows\}<\/ul>/],
]
const lists = template => `${APP}
fn row(n: u64) -> html.Html { vein"<i>x</i>" }

impl vein.Program<Msg, vein.NoReply> for Model {
    fn draw(m: Self, mut page: vein.Page) -> html.Html {
        let rows: Vec<html.Html> = [row(1)]
        vein"""
        ${template}
        """
    }
}
`
for (const [place, written, says] of NO_HTML) {
  test(`HTML in a <${place}> is refused at its line`, () => {
    const source = lists(`<p>Hello</p>\n        ${written}`)
    const [found, ...more] = read(source)
    expect(more).toEqual([])
    expect(`${found.line}:${found.column}`).toBe(where(source, '${rows}'))
    expect(found.text).toMatch(says)
  })
}

test('HTML is told by where it comes from', () => {
  for (const hole of [
    '${page.each("rows", move all)}',
    '${row(1)}',
    '${one}',
    '${two}',
    '${vein.time(0)}',
    '${if m.count > 0 { row(1) } else { html.Html.empty() }}',
    '${vein"<b>x</b>"}',
  ]) {
    const source = lists(`<textarea>${hole}</textarea>`).replace(
      'let rows:',
      'let one = page.each("one", move first)\n        let two = if m.count > 0 {\n            vein"<b>x</b>"\n        } else { html.Html.empty() }\n        let rows:',
    )
    expect([hole, read(source).length]).toEqual([hole, 1])
  }
})

test('text and numbers stay welcome there, and HTML elsewhere', () => {
  const source = lists(
    '<textarea>${m.name}</textarea><title>${"${m.count}"}</title><style>.a { width: ${m.count}px }</style>' +
      '<select>${rows}</select><svg>${page.each("r", move rows)}</svg><template></template><ul>${rows}</ul>',
  )
  expect(read(source)).toEqual([])
})

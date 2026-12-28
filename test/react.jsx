// The todo example written in React, to compare timings with.
import { memo, useReducer } from 'react'
import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'
function on(m, [t, a]) {
  switch (t) {
    case 'Edit':
      return m
    case 'Draft':
      return { ...m, draft: a }
    case 'Add': {
      const title = m.draft.trim()
      return title ? { draft: '', next: m.next + 1, items: [...m.items, { id: m.next, title, done: false }] } : m
    }
    case 'Toggle':
      return { ...m, items: m.items.map(x => (x.id === a ? { ...x, done: !x.done } : x)) }
    case 'Remove':
      return { ...m, items: m.items.filter(x => x.id !== a) }
    case 'Reverse':
      return { ...m, items: [...m.items].reverse() }
    case 'Fill':
      return { ...m, next: m.next + a, items: Array.from({ length: a }, (_, i) => ({ id: m.next + i, title: `Row ${i}`, done: false })) }
    case 'Bump':
      return { ...m, items: m.items.map(x => (x.id % 10 ? x : { ...x, title: x.title + ' !' })) }
  }
}
const Row = memo(({ t, go }) => (
  <li className={t.done ? 'done' : ''}>
    <button className="grip" aria-label={`Move ${t.title}. Drag, or press the up and down arrow keys.`}>
      ⠿
    </button>
    <button className="check" aria-pressed={t.done} onClick={() => go(['Toggle', t.id])}>
      {t.done ? '✓' : ''}
    </button>
    <div className="title">
      <button className="name" aria-label={`Edit ${t.title}`} onClick={() => go(['Edit', t.id])}>
        <span>{t.title}</span>
      </button>
    </div>
    <a className="open" href={`/todo/${t.id}`} aria-label={`Open ${t.title}`}>
      ›
    </a>
    <button className="x" aria-label="Remove" onClick={() => go(['Remove', t.id])}>
      ×
    </button>
  </li>
))
function App() {
  const [m, go] = useReducer(on, { draft: '', next: 5, items: [] })
  window.goReact = go
  return (
    <>
      <form
        onSubmit={e => {
          e.preventDefault()
          go(['Add'])
        }}
      >
        <input
          name="draft"
          placeholder="What needs doing?"
          autoComplete="off"
          value={m.draft}
          onChange={e => go(['Draft', e.target.value])}
        />
        <button>Add</button>
      </form>
      <ul>
        {m.items.map(t => (
          <Row key={t.id} t={t} go={go} />
        ))}
      </ul>
      <footer>
        <span>
          {m.items.filter(t => !t.done).length} left of {m.items.length}
        </span>
        <button onClick={() => go(['Reverse'])}>Reverse</button>
      </footer>
    </>
  )
}
export function mountReact(el) {
  flushSync(() => createRoot(el).render(<App />))
  return { send: a => flushSync(() => window.goReact(a)) }
}

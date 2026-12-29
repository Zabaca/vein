// The tabs, the copy buttons and the drawing of live pages. Not a module, so it also runs from a file on disk.
;(() => {
  const tabs = [...document.querySelectorAll('[role=tab]')]
  const panel = tab => document.getElementById(tab.getAttribute('aria-controls'))
  function pick(tab) {
    for (const t of tabs) {
      const on = t === tab
      t.setAttribute('aria-selected', on)
      t.classList.toggle('on', on)
      t.tabIndex = on ? 0 : -1
      panel(t).hidden = !on
    }
  }
  tabs.forEach((tab, i) => {
    tab.addEventListener('click', () => pick(tab))
    tab.addEventListener('keydown', ev => {
      const to = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: tabs.length - 1 }[ev.key]
      if (to === undefined) return
      ev.preventDefault()
      const next = tabs[(to + tabs.length) % tabs.length]
      pick(next)
      next.focus()
    })
  })
  pick(tabs[0])

  for (const button of document.querySelectorAll('.copy')) {
    const line = button.parentElement.querySelector('code')
    let back
    button.hidden = false
    button.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(line.textContent)
        button.textContent = 'copied'
      } catch {
        // No clipboard here, as on a page without https: select the text, for the reader to copy.
        getSelection().selectAllChildren(line)
        button.textContent = 'selected'
      }
      clearTimeout(back)
      back = setTimeout(() => (button.textContent = 'copy'), 2000)
    })
  }

  // The drawing: a tick in one of the two lists shows in the other a moment later.
  const boxes = [...document.querySelectorAll('.mini input')]
  const still = matchMedia('(prefers-reduced-motion: reduce)')
  const coming = new Map()
  const link = document.querySelector('.link')
  let dark
  for (const box of boxes)
    box.addEventListener('change', () => {
      const id = box.dataset.item
      clearTimeout(coming.get(id))
      const follow = () => boxes.forEach(other => other.dataset.item === id && (other.checked = box.checked))
      if (still.matches) return follow()
      coming.set(id, setTimeout(follow, 350))
      // The line between the pages lights for a moment.
      link.classList.add('lit')
      clearTimeout(dark)
      dark = setTimeout(() => link.classList.remove('lit'), 700)
    })
})()

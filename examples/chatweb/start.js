import { mount } from './bridge.js'
// What the server needs to know of this browser: its clock, and whether an open thread covers the channel (see `app.css`).
const tell = (name, value) => (document.cookie = `${name}=${value};path=/;max-age=31536000;samesite=lax`)
const narrow = matchMedia('(max-width: 760px)')
narrow.onchange = () => tell('narrow', Number(narrow.matches))
narrow.onchange()
tell('zone', -new Date().getTimezoneOffset())
const kept = JSON.parse(document.getElementById('vein-kept').textContent)
window.app = await mount(document.getElementById('app'), '/_vein/files/chat.wasm', {
  kept,
  act: '/_vein/act',
  data: '/_vein/data',
  call: '/_vein/call',
  live: '/_vein/live',
  upload: '/_vein/upload',
})
addEventListener('click', async e => {
  const id = e.target.closest?.('[data-copy]')?.dataset.copy
  if (!id) return
  const from = document.getElementById(id)
  from.select()
  // Over plain http the browser has no clipboard to offer, but what is selected can still be copied.
  await (navigator.clipboard?.writeText(from.value) ?? document.execCommand('copy'))
  e.target.textContent = 'Copied'
})
window.ready = true

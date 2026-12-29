import { mount } from './bridge.js'
const kept = JSON.parse(document.getElementById('vein-kept').textContent)
window.app = await mount(document.getElementById('app'), '/_vein/files/probe.wasm', {
  kept,
  act: '/_vein/act',
  data: '/_vein/data',
  call: '/_vein/call',
  live: '/_vein/live',
})
window.ready = true

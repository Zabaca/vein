import { mount } from './bridge.js'
// The server writes times as this browser's clock has them.
document.cookie = `zone=${-new Date().getTimezoneOffset()};path=/;max-age=31536000;samesite=lax`
const kept = JSON.parse(document.getElementById('vein-kept').textContent)
window.app = await mount(document.getElementById('app'), '/_vein/files/chat.wasm', {
  kept,
  act: '/_vein/act',
  data: '/_vein/data',
  call: '/_vein/call',
  live: '/_vein/live',
  upload: '/_vein/upload',
})
window.ready = true

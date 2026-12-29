// Takes over the page the server drew. `bridge.js` is Vein's own: the build puts it beside this file.
import { mount } from './bridge.js'
const kept = JSON.parse(document.getElementById('vein-kept').textContent)
await mount(document.getElementById('app'), '/_vein/files/app.wasm', { kept, act: '/_vein/act', data: '/_vein/data', call: '/_vein/call', live: '/_vein/live', upload: '/_vein/upload' })
window.ready = true

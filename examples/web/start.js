import { mount } from './bridge.js'
// Passed straight on, so that nothing here holds what the page was drawn from. `mount` empties the element.
window.app = await mount(document.getElementById('app'), '/_vein/files/todo.wasm', { kept: JSON.parse(document.getElementById('vein-kept').textContent),act: '/_vein/act', data: '/_vein/data', call: '/_vein/call', live: '/_vein/live', upload: '/_vein/upload' })
window.ready = true

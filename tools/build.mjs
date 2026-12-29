// Builds the todo example into dist/. Run it with: dist/todoserver 3000 dist/todo.db dist/files
import { cpSync, mkdirSync, rmSync } from 'fs'
import { join } from 'path'
import { halves, native, root, wasm } from './blood.mjs'

const dist = join(root, 'dist'),
  files = join(dist, 'files')
mkdirSync(files, { recursive: true })
// A new file each time: macOS refuses to run a program overwritten in place.
rmSync(join(dist, 'todoserver'), { force: true })
const done = await halves(
  () => wasm('todo', 'dist/files/todo.wasm'),
  () => native('todoserver', 'dist/todoserver'),
)
for (const { code, text } of done)
  if (code) {
    console.error(text)
    process.exit(1)
  }
for (const f of ['app.css', 'icon.svg', 'start.js']) cpSync(join(root, 'examples/web', f), join(files, f))
cpSync(join(root, 'web/bridge.js'), join(files, 'bridge.js'))
console.log('built: dist/todoserver 3000 dist/todo.db dist/files')

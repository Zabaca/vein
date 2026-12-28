// The smallest app: no server functions, no server.
import { chromium } from 'playwright'
import { out } from './lib.mjs'
const D = out + '/static/'
const srv = Bun.serve({
  port: 0,
  hostname: '127.0.0.1',
  fetch: r => {
    const p = new URL(r.url).pathname
    return p === '/'
      ? new Response(
          '<!doctype html><main id=app></main><script type=module>import{mount}from"/bridge.js";await mount(document.getElementById("app"),"/counter.wasm");window.ready=true</script>',
          { headers: { 'content-type': 'text/html' } },
        )
      : ['/bridge.js', '/counter.wasm'].includes(p)
        ? new Response(Bun.file(D + p.slice(1)))
        : new Response('', { status: 404 })
  },
})
const b = await chromium.launch(),
  p = await b.newPage(),
  errs = []
p.setDefaultTimeout(5000)
p.on('pageerror', e => errs.push(e.message))
await p.goto(srv.url.href)
await p.waitForFunction('window.ready')
const n = () => p.locator('h1').textContent()
const seen = [await n()]
await p.click('text=More')
await p.click('text=More')
seen.push(await n())
await p.fill('input', '10')
await p.click('text=Less')
seen.push(await n())
await p.fill('input', 'x')
await p.click('text=More')
seen.push(await n())
const good = seen.join() === '0,2,-8,2' && !errs.length
console.log(good ? 'ok   counter' : 'FAIL counter', seen.join(), errs)
await b.close()
srv.stop(true)
process.exit(good ? 0 : 1)

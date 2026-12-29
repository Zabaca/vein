import { join } from 'path'
import { chromium } from 'playwright'
import { root } from '../tools/blood.mjs'
// A machine may have a Chromium of its own and no way to download Playwright's: CHROMIUM names it.
const own = process.env.CHROMIUM || process.env.TR_CHROMIUM
if (own) {
  const launch = chromium.launch.bind(chromium)
  chromium.launch = options => launch({ executablePath: own, ...options })
}
// The status for a request that reached this machine under `host`.
export const as = (host, url, more) => fetch(url, { ...more, headers: { ...more?.headers, host } }).then(r => r.status)
export const out = join(root, 'test-out')

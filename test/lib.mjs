import { join } from 'path'
import { root } from '../tools/blood.mjs'
// The status for a request that reached this machine under `host`.
export const as = (host, url, more) => fetch(url, { ...more, headers: { ...more?.headers, host } }).then(r => r.status)
export const out = join(root, 'test-out')

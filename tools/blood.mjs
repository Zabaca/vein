// Runs the Blood compiler and the programs it builds.
//   BLOOD      the compiler, if it isn't `blood` on the PATH
//   WASI_SDK   a wasi-sdk folder, for a C compiler without a WebAssembly target (Apple's has none)
//   VEIN_EXEC  a command to put before a built server, such as a sandbox
import { resolve } from 'path'

export const root = resolve(import.meta.dir, '..')
const sdk = process.env.WASI_SDK
const wasmTools = sdk ? { BLOOD_CC: `${sdk}/bin/clang`, BLOOD_WASM_LD: `${sdk}/bin/wasm-ld` } : {}

export async function blood(args, { cwd = root, env = {} } = {}) {
  const p = Bun.spawn([process.env.BLOOD ?? 'blood', ...args], { cwd, env: { ...process.env, ...env }, stdout: 'pipe', stderr: 'pipe' })
  const [a, b] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text()])
  // Without the lines Blood prints about its own caches.
  const text = (a + b)
    .split('\n')
    .filter(l => !/lease|cache prune|^ok: /.test(l))
    .join('\n')
    .trim()
  return { code: await p.exited, text }
}
export const wasm = (app, to, { cwd, flags = [] } = {}) =>
  blood(['build', `${app}.root`, ...flags, '--emit', 'cdylib', '--target', 'wasm32-unknown-unknown', '-o', to], { cwd, env: wasmTools })
export const native = (server, to, { cwd, flags = [] } = {}) => blood(['build', `${server}.main`, ...flags, '-o', to], { cwd })
export const command = file => [...(process.env.VEIN_EXEC?.split(' ') ?? []), file]

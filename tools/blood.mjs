// Runs the Blood compiler and the programs it builds.
//   BLOOD      the compiler, if it isn't `blood` on the PATH
//   WASI_SDK   a wasi-sdk folder, for a C compiler without a WebAssembly target (Apple's has none)
//   VEIN_EXEC  a command to put before a built server, such as a sandbox
import { totalmem } from 'os'
import { resolve } from 'path'

/** Vein's own folder. An app's is another, unless it is one of the examples here. */
export const root = resolve(import.meta.dir, '..')
const sdk = process.env.WASI_SDK
export const cc = sdk ? `${sdk}/bin/clang` : (process.env.BLOOD_CC ?? 'clang')
export const wasmLd = sdk ? `${sdk}/bin/wasm-ld` : process.env.BLOOD_WASM_LD
const wasmTools = sdk ? { BLOOD_CC: cc, BLOOD_WASM_LD: wasmLd } : {}

// `cwd` is the app's folder: the compiler works there, and paths it is given start there.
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
// The two halves of an app, built together, or one after the other on a machine with less than 4 GiB: together they take
// about 2.5 GiB, and one at a time about 1.7. A container's limit counts, not only what the machine has.
export const short = Math.min(totalmem(), process.constrainedMemory() || Infinity) < 4 * 2 ** 30
export const halves = async (one, other) => (short ? [await one(), await other()] : Promise.all([one(), other()]))
export const command = file => [...(process.env.VEIN_EXEC?.split(' ') ?? []), file]

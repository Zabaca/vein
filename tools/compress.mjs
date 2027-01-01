// Beside the files the server hands out, compressed copies of them, made once at the build so that no request pays for
// one: brotli in `_br`, and gzip in `_gz` for those that don't take brotli (a browser asks for it only over https or
// on this machine). Both come with Bun. The server picks (`file` in `pkg/vein/server/server.blood`).
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import { promisify } from 'util'
import { brotliCompress, constants, gzip } from 'zlib'

const KINDS = {
  _br: (data, size) =>
    promisify(brotliCompress)(data, {
      params: { [constants.BROTLI_PARAM_QUALITY]: constants.BROTLI_MAX_QUALITY, [constants.BROTLI_PARAM_SIZE_HINT]: size },
    }),
  _gz: data => promisify(gzip)(data, { level: 9 }),
}

// The kinds of file that shrink, and whose type the server knows by the name: it must never have to guess it from
// compressed bytes. Pictures such as .png and fonts such as .woff2 are compressed already.
const SHRINKS = /\.(css|csv|html|js|json|mjs|otf|svg|ttf|txt|wasm|xml)$/

/** Takes the compressed copies in `files` away, so that none is left of a file that is about to change. */
export function uncompress(files) {
  for (const folder in KINDS) rmSync(join(files, folder), { recursive: true, force: true })
}

/** Makes the compressed copies of the files in `files`, each where it is smaller than the file itself. */
export async function compress(files) {
  uncompress(files)
  for (const folder in KINDS) mkdirSync(join(files, folder))
  const names = readdirSync(files, { withFileTypes: true })
    .filter(f => f.isFile() && SHRINKS.test(f.name))
    .map(f => f.name)
  await Promise.all(
    names.flatMap(name => {
      const data = readFileSync(join(files, name))
      return Object.entries(KINDS).map(async ([folder, pack]) => {
        const packed = await pack(data, data.length)
        if (packed.length < data.length) writeFileSync(join(files, folder, name), packed)
      })
    }),
  )
}

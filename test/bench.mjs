// What the watching process costs beside the app's, which answers the requests. Run by hand, after `bun run test` has built the test app:
//   bun test/bench.mjs              6 rounds
//   ROUNDS=10 SECONDS=3 bun test/bench.mjs
// The test app's server answers hello, one read and one write through `route`, at 1, 16 and 64 connections. As it is
// served (two processes) and without the watching one take turns. On Linux each is run with the server held to one
// processor and then free to use all; the load then has the other processors to itself in the first, and shares in the
// second. BEFORE names another build of the test app, which then takes its turn too, served as it serves itself.
import { rmSync } from 'fs'
import { availableParallelism, cpus, totalmem } from 'os'
import { resolve } from 'path'
import { command } from '../tools/blood.mjs'
import { answers, out, port, serve } from './lib.mjs'

const cwd = out + '/probe',
  PORT = await port(27881),
  u = `http://127.0.0.1:${PORT}/`,
  server = cwd + '/probeserver',
  before = process.env.BEFORE && resolve(process.env.BEFORE),
  ROUNDS = Number(process.env.ROUNDS ?? 6),
  SECONDS = Number(process.env.SECONDS ?? 2),
  all = availableParallelism(),
  taskset = process.platform === 'linux' && all > 1 && Bun.which('taskset')
// Stands in for the watching process where there is none: the app's process reaches it, and it listens to nothing.
const stand = Bun.listen({ hostname: '127.0.0.1', port: 0, socket: { data() {} } })

const request = (method, path, body = '') =>
  `${method} ${path} HTTP/1.1\r\nhost: localhost\r\n${method === 'POST' ? `content-type: text/plain\r\ncontent-length: ${body.length}\r\n` : ''}\r\n${body}`
const asks = { hello: request('GET', '/hello'), read: request('GET', '/read'), write: request('POST', '/write', 'x') }

// Asks over `many` connections, each sending its next request once it has the answer, and counts answers a second.
async function load(ask, many, ms) {
  let count = 0,
    stopped = false,
    wrong
  const connect = () =>
    Bun.connect({
      hostname: '127.0.0.1',
      port: PORT,
      socket: {
        open: s => void s.write(ask),
        data(s, d) {
          s.data = (s.data ?? '') + d.toString('latin1')
          const end = s.data.indexOf('\r\n\r\n')
          if (end < 0) return
          const length = Number(/content-length: *(\d+)/i.exec(s.data.slice(0, end))?.[1] ?? 0)
          if (s.data.length < end + 4 + length) return
          if (!/^HTTP\/1\.1 2/.test(s.data)) wrong = s.data.slice(0, end)
          s.data = ''
          if (stopped) return
          count++
          s.write(ask)
        },
      },
    })
  const open = await Promise.all(Array.from({ length: many }, connect))
  // Not counted: the first moments, while all get going.
  await Bun.sleep(200)
  const from = count,
    at = performance.now()
  await Bun.sleep(ms)
  const rate = ((count - from) * 1000) / (performance.now() - at)
  stopped = true
  for (const s of open) s.end()
  if (wrong) throw Error('a wrong answer: ' + wrong)
  return rate
}

// `alone`: started as the app's process is, with this one to watch for, so that there is no second process.
async function run(who, one) {
  for (const x of ['', '-wal', '-shm']) rmSync(cwd + '/bench.db' + x, { force: true })
  const alone = who === 'alone'
  const args = [...command(who === 'before' ? before : server), String(PORT), 'bench.db', 'files', 'no-sockets']
  const srv = serve(one ? [taskset, '-c', '0', ...args] : args, {
    cwd,
    env: { ...process.env, ...(alone ? { VEIN_WATCHED: `${stand.port}:${process.pid}` } : {}) },
  })
  await answers(srv, u + 'hello')
  const rates = {}
  for (const [name, ask] of Object.entries(asks))
    for (const many of [1, 16, 64]) rates[`${name} ${many}`] = await load(ask, many, SECONDS * 1000)
  srv.kill()
  await srv.exited
  return rates
}

// The load stays off the processor the server is held to.
const loadOn = list => taskset && Bun.spawnSync([taskset, '-a', '-p', '-c', list, String(process.pid)])
const median = a => {
  const s = [...a].sort((x, y) => x - y)
  return (s[(s.length - 1) >> 1] + s[s.length >> 1]) / 2
}

const settings = taskset ? [true, false] : [false]
const got = {}
for (let round = 0; round < ROUNDS; round++) {
  for (const one of settings) {
    loadOn(one ? `1-${all - 1}` : `0-${all - 1}`)
    const turns = before ? ['two', 'alone', 'before'] : ['two', 'alone']
    for (const who of round % 2 ? turns.reverse() : turns) {
      const rates = await run(who, one)
      for (const [k, v] of Object.entries(rates)) ((got[`${one ? 1 : all} ${k}`] ??= {})[who] ??= []).push(v)
    }
  }
  console.error(`round ${round + 1} of ${ROUNDS}`)
}

console.log(`${cpus()[0].model}, ${all} processors, ${Math.round(totalmem() / 2 ** 30)} GB, ${process.platform} ${process.arch}`)
console.log(`requests a second, the middle one of ${ROUNDS} rounds of ${SECONDS} s\n`)
console.log(`processors | request | connections |${before ? ' before |' : ''} two processes | without the second | share`)
console.log(`---|---|---|${before ? '---|' : ''}---|---|---`)
for (const [k, v] of Object.entries(got)) {
  const [on, name, many] = k.split(' '),
    two = median(v.two),
    alone = median(v.alone)
  console.log(
    `${on} | ${name} | ${many} |${before ? ` ${Math.round(median(v.before))} |` : ''} ${Math.round(two)} | ${Math.round(alone)} | ${Math.round((100 * two) / alone)}%`,
  )
}
stand.stop(true)

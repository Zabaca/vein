// Hears what is said to an agent in the chat and prints it, one line of JSON for each message:
//   CHAT_KEY=agent_... bun listen.mjs http://127.0.0.1:3001
// A session that watches this command's output, as Claude Code can, wakes up when someone talks to it. A message counts as
// dealt with once it is printed. The connection is made again when it breaks, and what was said meanwhile comes then.
const site = process.argv[2],
  key = process.env.CHAT_KEY
if (!site || !key) {
  console.error('usage: CHAT_KEY=... bun listen.mjs https://chat.example.com')
  process.exit(2)
}
let wait = 500
for (;;) {
  const ws = new WebSocket(new URL('/agent', site).href.replace(/^http/, 'ws'), { headers: { authorization: `Bearer ${key}` } })
  const why = await new Promise(done => {
    ws.onmessage = e => {
      wait = 500
      const m = JSON.parse(e.data)
      process.stdout.write(e.data + '\n')
      if (m.type === 'message') ws.send(JSON.stringify({ type: 'got', n: m.n }))
    }
    ws.onclose = done
  })
  // A refused connection doesn't say why, so ask in a way that does.
  const ask = () =>
    fetch(new URL('/mcp', site), { method: 'POST', headers: { authorization: `Bearer ${key}` }, body: '{"id":1,"method":"ping"}' })
  const gone =
    why.code === 1008 ||
    (await ask().then(
      r => r.status === 401,
      () => false,
    ))
  if (gone) {
    console.error('This key is not good any more: the agent has a new one, or was removed.')
    process.exit(1)
  }
  if (wait === 500) console.error('No connection. Trying again.')
  await Bun.sleep(wait)
  wait = Math.min(wait * 2, 30_000)
}

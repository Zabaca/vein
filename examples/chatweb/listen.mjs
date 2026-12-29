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
  // The key isn't good any more.
  if (why.code === 1008) {
    console.error('The chat hung up on this agent: it has a new key, or was removed.')
    process.exit(1)
  }
  if (wait === 500) console.error('No connection. Trying again.')
  await Bun.sleep(wait)
  wait = Math.min(wait * 2, 30_000)
}

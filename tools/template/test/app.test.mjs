// The app in two browsers. `bun run test` builds it and runs this; `vein/test` says what else these can do.
import { test } from 'vein/test'

test('a press on one page shows on a second visitor’s page', async ({ visit }) => {
  const one = await visit('/'),
    two = await visit('/')
  await one.click('button')
  await two.see('text=Pressed 1 times')
})

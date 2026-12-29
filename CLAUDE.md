# Vein

A web framework for Blood. `README.md` says how it works.

- This repository is public. Put no private name, address, key or machine path in a file or a commit message.
- The project is held to one version, Blood 0.0.25 (`workspace.blood`). Don't move it unless that is the task.
- No new example or sample app goes in here. An app gets a repository of its own.

## Before you hand in

`bun tools/check.mjs` needs no Blood, and is not enough. Also run what your change touches:

- Blood tests: `blood pkg fetch`, then `blood test` with the packages you changed, and the ones that use them. All of them are `pkg/vein pkg/vein/server examples/todo examples/todoserver examples/chat examples/chatserver examples/counter`, about 4 minutes on 2 CPUs.
- Browser checks: `bun install`, then `bun run test`. It builds everything first (one app's two halves from nothing take about 6 minutes on 2 CPUs, and this builds more than that), so run it in the background. After one run, a single check runs by itself, such as `bun test/server.mjs`, on what that run built. `SKIP=agents.mjs` leaves one out. `CHROMIUM` names a browser to use instead of Playwright's download.

`.github/workflows/check.yml` runs all of it after a push to main, except `test/agents.mjs`.

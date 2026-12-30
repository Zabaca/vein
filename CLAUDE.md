# Vein

A web framework for Blood. `README.md` says how it works.

- This repository is public. Put no private name, address, key or machine path in a file or a commit message.
- The project is held to one version, Blood 0.0.25 (`workspace.blood`). Don't move it unless that is the task.
- No new example or sample app goes in here. An app gets a repository of its own.

## Before you hand in

`bun tools/check.mjs` needs no Blood, and is not enough. Also run what your change touches:

- Blood tests: `blood pkg fetch`, then `blood test` with the packages you changed, and the ones that use them. All of them are `pkg/vein pkg/vein/server examples/todo examples/todoserver examples/counter test/probe/page`, about 4 minutes on 2 CPUs.
- Browser checks: `bun install`, then `bun run test`. It builds everything first (one app's two halves from nothing take about 6 minutes on 2 CPUs, and this builds more than that), so run it in the background. After one run, a single check runs by itself, such as `bun test/server.mjs`, on what that run built. `SKIP=dev.mjs` leaves one out. `CHROMIUM` names a browser to use instead of Playwright's download.

`.github/workflows/check.yml` runs all of it after a push to main.

## The page

`site/` is https://vein.zabaca.com. A change to it that is on main is live by itself within minutes: there is nothing to publish by hand, and the check `deploy production` on the commit says what came of it. `.github/workflows/site.yml` says how, and how to go back to the version before. Its settings and script are in `.github/workflows/site/`, so that `site/` holds only what is served. `bun tools/check.mjs` runs its tests.

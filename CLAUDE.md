# Vein

A web framework for Blood. `README.md` says how it works.

- This repository is public. Put no private name, address, key or machine path in a file or a commit message.
- The project is held to one version, Blood 0.0.25 (`workspace.blood`). Don't move it unless that is the task.
- No new example or sample app goes in here. An app gets a repository of its own.

## Before you hand in

`bun tools/check.mjs` needs no Blood, and is not enough. GitHub runs every check after a change goes in (`.github/workflows/check.yml`), so on a ticket run only those your change can break.

- In a new sandbox, on 2 CPUs: `bun test/build.mjs` with nothing changed 0.2 s; the counter's browser check alone 4 s; the build after one word changed in the counter 22 s (only the counter is built again); after one comment added in `pkg/vein` 170 s (all five apps).
- `new.mjs` through `test/run.mjs` takes about 8.5 minutes there, longer than a command may run (7 minutes): run it in the background, with its log in a file.
- A new sandbox starts with main's builds, kept app by app: only what an edit reaches is built again, and a comment is an edit. `workspace.blood`, `package.lock`, `tools/blood.mjs` and `test/build.mjs` reach all.
- One browser check, after `bun install`, building what is out of date: `SKIP=$(ls test | grep -vx server.mjs | paste -sd,) bun test/run.mjs`. A `*.test.mjs` needs no build: `bun test ./test/events.test.mjs`. `CHROMIUM` names a browser to use instead of Playwright's download.
- Blood tests: `blood pkg fetch`, then `blood test` with the packages you changed and those that use them, out of `pkg/vein pkg/vein/server examples/todo examples/todoserver examples/counter test/probe/page` (all: about 4 minutes).
- Browser checks by what changed, each `test/<name>.mjs`:
  - `examples/counter`: `counter`. `examples/todoserver`: `server`, `pages`, `live`, `files`, `access`, `dev`, `compressed`. `examples/todo`, `examples/web`: those and `app`.
  - `test/probe`: `probe`, `rows`, `expected`, `components`, `choices`, `dialogs`, `styles`, `stops`, `sockets`, `mistakes`, `devsockets`.
  - `pkg/vein/server`: `server`, `pages`, `live`, `files`, `access`, `sockets`, `mistakes`, `compressed`, `probe` (no visitor gets what is another's), and those for the feature, of `expected`, `dialogs`, `styles`.
  - `pkg/vein`, `web/bridge.js`: those for the feature, of all that `examples/` and `test/probe` have.
  - `tools/`: templates `events.test`; `vein/test` `waiting.test`; `vein dev` `dev`, `devsockets`; `vein new` `new`; `compress.mjs` `compressed`. `test/lib.mjs`: `leftovers.test`.

## The page

`site/` is https://vein.zabaca.com. A change to it that is on main is live by itself within minutes: there is nothing to publish by hand, and the check `deploy production` on the commit says what came of it. `.github/workflows/site.yml` says how, and how to go back to the version before. Its settings and script are in `.github/workflows/site/`, so that `site/` holds only what is served. `bun tools/check.mjs` runs its tests.

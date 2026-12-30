// The page's tests: bun alone, no Blood, no browser, no network. The workflow's
// first job and tools/check.mjs run them:  bun test ./.github/workflows/site/site.test.mjs
import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { back, cloudflare, deploy, git, headers, readConfig, SERVED, upload } from "./deploy.mjs";

const root = path.resolve(import.meta.dir, "../../..");
const scratch = () => fs.mkdtempSync(path.join(os.tmpdir(), "site-test-"));
const write = (dir, file, text) => {
  fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  fs.writeFileSync(path.join(dir, file), text);
};
/** A repository with a page of its own and the real settings. */
function repository() {
  const dir = scratch();
  write(dir, "site/index.html", "<!doctype html><script>one()</script>");
  write(dir, ".github/workflows/site/wrangler.json", fs.readFileSync(path.join(import.meta.dir, "wrangler.json"), "utf8"));
  write(dir, ".github/workflows/site/deploy.mjs", "");
  return dir;
}

test("the headers count each script written into the page, line ends as \\n, and no other", () => {
  const dir = scratch();
  write(
    dir,
    "index.html",
    '<!-- <script>no()</script> --><script data-src="x">a()\r\nb()\r</script><script src="page.js"></script><script type="module" src=m.js>no()</script>',
  );
  const said = headers(dir);
  // printf 'a()\nb()\n' | openssl dgst -sha256 -binary | base64
  expect(said).toContain("script-src 'self' 'wasm-unsafe-eval' 'sha256-4z4ZaLdLKvUP2EVsA4KcxEfFZU31AtawsDv5vhrWLa4=';");
  expect(said.match(/sha256-/g)).toHaveLength(1);
  expect(said).toStartWith("/*\n  Content-Security-Policy: default-src 'none'; ");
  expect(said).toContain("frame-ancestors 'none'\n  X-Content-Type-Options: nosniff\n  Referrer-Policy: strict-origin-when-cross-origin\n");
});

test("a file Cloudflare would read, or a link, in site/ stops it", () => {
  for (const name of ["_headers", "_redirects", "_routes.json", "_worker.js", "fonts/_worker.js"]) {
    const dir = repository();
    write(dir, `site/${name}`, "");
    expect(() => readConfig(dir)).toThrow("nothing was changed");
  }
  const dir = repository();
  fs.symlinkSync("/etc/hostname", path.join(dir, "site/name.txt"));
  expect(() => readConfig(dir)).toThrow("is a link");
  expect(readConfig(root).name).toBe("vein-site");
});

test("without a key it stops and says nothing was changed", () => {
  const env = { ...process.env, GITHUB_WORKSPACE: root };
  delete env.CLOUDFLARE_API_TOKEN;
  const run = spawnSync(process.execPath, [path.join(import.meta.dir, "deploy.mjs"), "deploy"], { env, encoding: "utf8" });
  expect(run.status).toBe(1);
  expect(run.stdout).toBe("CLOUDFLARE_API_TOKEN is not in the environment: nothing was changed.\n");
});

test("it puts a newer page live, leaves an older one alone and goes back", async () => {
  const dir = repository();
  const run = (...args) => spawnSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { encoding: "utf8" });
  const commit = (text) => {
    write(dir, "site/index.html", text);
    run("add", "-A");
    run("commit", "-qm", "page");
    return git(dir).head();
  };
  run("init", "-q");
  const first = commit("first");
  const second = commit("second");

  // Cloudflare, as far as the script asks it: versions, and the switches between them.
  const versions = { hand: {} };
  const deployments = [{ versions: [{ version_id: "hand", percentage: 100 }] }];
  const fetch = async (url, { body }) => {
    const route = url.split("/scripts/vein-site")[1];
    if (body) deployments.unshift(JSON.parse(body));
    const result = route === "/deployments" ? { deployments } : versions[route.split("/")[2]];
    return Response.json({ success: true, result });
  };
  const api = cloudflare({ token: "t", account: "a", script: "vein-site", fetch });
  const live = () => deployments[0].versions[0].version_id;

  // wrangler: keeps what it was given, and says which version it made.
  const given = path.join(scratch(), "given");
  const wrangler = path.join(scratch(), "wrangler");
  fs.writeFileSync(
    wrangler,
    `#!/bin/sh\ncp -R public "${given}"\nprintf '{"type":"version-upload","version_id":"%s"}' "$6" > "$WRANGLER_OUTPUT_FILE_PATH"\n`,
    { mode: 0o755 },
  );
  const put = (head) => {
    versions[head] = { annotations: { "workers/tag": head } };
    return upload(dir, head, wrangler);
  };

  const repo = git(dir);
  expect(await deploy({ api, repo, put })).toContain("is now live");
  expect(live()).toBe(second);
  expect(fs.readFileSync(path.join(given, "index.html"), "utf8")).toBe("second");
  expect(fs.readFileSync(path.join(given, "_headers"), "utf8")).toBe(headers(path.join(dir, "site")));

  run("checkout", "-q", first);
  expect(await deploy({ api, repo, put })).toContain("is newer than");
  expect(live()).toBe(second);

  expect(await back({ api }, first)).toContain("is not what is live");
  expect(await back({ api }, second)).toContain("is back on");
  expect(live()).toBe("hand");
});

test("index.html names no file that is not in site/", () => {
  const page = fs.readFileSync(path.join(root, "site/index.html"), "utf8").replace(/<!--[\s\S]*?-->/g, "");
  const scripts = [...page.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)].map(([, text]) => text.replace(/^\s*\/\/.*$/gm, ""));
  const named = [
    ...[...page.matchAll(/\s(?:src|href)="([^"]*)"/g)].map(([, to]) => to),
    ...scripts.flatMap((text) => [...text.matchAll(/['"`](\.{0,2}\/[^'"`]*)['"`]/g)].map(([, to]) => to)),
  ].filter((to) => !/^([a-z]+:|#|\/\/)/i.test(to));
  expect(named).toContain("./counter.wasm");
  expect(named.filter((to) => !fs.existsSync(path.join(root, "site", to.split(/[?#]/)[0])))).toEqual([]);
});

test("the workflow keeps the rules its comments give", () => {
  const text = fs.readFileSync(path.join(root, ".github/workflows/site.yml"), "utf8");
  const workflow = Bun.YAML.parse(text);
  const { tests, live } = workflow.jobs;
  expect(Object.keys(workflow.on).sort()).toEqual(["push", "repository_dispatch"]);
  expect(workflow.on.push.branches).toEqual(["main"]);
  expect(workflow.on.push.paths).toEqual(["site/**", ".github/workflows/site/**", ".github/workflows/site.yml"]);
  expect(Object.keys(workflow.jobs)).toEqual(["tests", "live"]);
  expect(workflow.permissions).toEqual({ contents: "read" });
  expect(tests.permissions).toEqual({ contents: "read" });
  expect(live.permissions).toEqual({ contents: "read", "id-token": "write", checks: "write" });
  expect(text).not.toContain("secrets.");

  for (const step of [...tests.steps, ...live.steps].filter((s) => s.uses)) {
    expect(step.uses).toMatch(/@[0-9a-f]{40}$/);
    if (step.uses.includes("checkout")) expect(step.with["persist-credentials"]).toBe(false);
  }
  // Where the key can be asked for: no cache, no local action, and nothing of the checkout's is run.
  const at = (id) => live.steps.findIndex((s) => s.id === id);
  expect(at("node")).toBeLessThan(at("checkout"));
  expect(at("bun")).toBeLessThan(at("checkout"));
  expect(live.steps[at("bun")].with["no-cache"]).toBe(true);
  expect(live.steps[at("node")].with["package-manager-cache"]).toBe(false);
  expect(live.steps.some((s) => s.uses?.startsWith(".") || s.uses?.includes("cache"))).toBe(false);
  expect(live.steps[at("tools")].run).toBe('cp -R .github/workflows/site "$RUNNER_TEMP/tools"');
  expect(live.steps[at("install")].run).toContain("bun install --frozen-lockfile --ignore-scripts");
  for (const id of ["install", "put"]) expect(live.steps[at(id)].run).toContain('cd "$RUNNER_TEMP/tools"');
  expect(live.steps.filter((s) => s.run?.includes(".github")).map((s) => s.id)).toEqual(["newest", "tools"]);
  expect(live.steps[at("newest")].run).toBe(`git diff --quiet HEAD origin/main -- ${SERVED.join(" ")}`);
  expect(live.concurrency).toEqual({ group: "site", "cancel-in-progress": false, queue: "max" });
});

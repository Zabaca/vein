#!/usr/bin/env node
// What ../site.yml runs with the site's key: new files for the one
// Worker that serves vein.zabaca.com, or the version before again. It sets no
// address, route, secret or resource: `wrangler versions upload` and one switch
// between versions are all that is written.
//
//   node deploy.mjs deploy
//   node deploy.mjs back <the commit to leave, 40 hex>
//
// The workflow runs it from a copy of this folder outside the checkout, which it
// finds in GITHUB_WORKSPACE, and it runs wrangler on a copy of the page: what
// stands beside either in the repository is not read. The page is all of site/;
// its settings are wrangler.json beside this script, and the headers it is served
// under are written here, into the copy.
//
// The last line on stdout is one sentence that says what came of it, also when it
// stops, because the workflow puts that line on the commit. Node alone: the only
// thing installed that it runs is wrangler, from the lockfile beside this file.
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const ADDRESS = "https://vein.zabaca.com";
/** What makes up a version: a change to anything else is not the page's. */
export const SERVED = ["site", ".github/workflows/site/wrangler.json", ".github/workflows/site/deploy.mjs"];
const SETTINGS = ".github/workflows/site/wrangler.json";
const CONFIG_KEYS = ["name", "account_id", "compatibility_date", "workers_dev", "preview_urls", "assets", "routes"];
const ASSET_KEYS = ["directory", "not_found_handling"];
/** Files that Cloudflare reads as settings or code, not as part of the page. */
const NOT_PAGE = ["_headers", "_redirects", "_routes.json", "_worker.js"];
const NOTHING = "nothing was changed";

const short = (commit) => commit.slice(0, 12);

/**
 * The settings, or a stop: this workflow uploads files and nothing else, and the
 * files are those of site/ alone, copied into ./public. A binding or a script
 * would reach past the page, and another folder would publish it.
 */
export function readConfig(root) {
  const config = JSON.parse(fs.readFileSync(path.join(root, SETTINGS), "utf8"));
  const extra = [
    ...Object.keys(config).filter((key) => !CONFIG_KEYS.includes(key)),
    ...Object.keys(config.assets ?? {}).filter((key) => !ASSET_KEYS.includes(key)).map((key) => `assets.${key}`),
  ];
  if (extra.length) throw new Error(`${SETTINGS} has ${extra.join(", ")}, and this workflow only puts files live: ${NOTHING}.`);
  if (config.assets?.directory !== "./public") throw new Error(`${SETTINGS} must serve ./public and no other folder: ${NOTHING}.`);
  // A link that leads out of the folder would publish what it leads to, and so would a folder that is one.
  const folder = path.join(root, "site");
  if (fs.realpathSync(folder) !== path.join(fs.realpathSync(root), "site")) {
    throw new Error(`site is, or is inside, a link, and only plain files are put live: ${NOTHING}.`);
  }
  for (const name of fs.readdirSync(folder, { recursive: true })) {
    if (fs.lstatSync(path.join(folder, name)).isSymbolicLink()) {
      throw new Error(`site/${name} is a link, and only plain files are put live: ${NOTHING}.`);
    }
    if (NOT_PAGE.includes(path.basename(name).toLowerCase())) {
      throw new Error(`site/${name} is read by Cloudflare and is not part of the page: ${NOTHING}.`);
    }
  }
  return config;
}

// A comment or a script, whichever starts first: a script inside a comment does not run.
const SCRIPTS = /<!--[\s\S]*?-->|<script(?=[\s/>])((?:[^>"']|"[^"]*"|'[^']*')*)>([\s\S]*?)<\/script(?=[\s/>])[^>]*>/gi;

/** What a browser counts for each script written into a page: sha256 of its text, line ends as \n. */
export function scriptHashes(html) {
  return [...html.matchAll(SCRIPTS)]
    .filter(([, attributes]) => attributes !== undefined && !/(^|\s)src\s*=/i.test(attributes.replace(/"[^"]*"|'[^']*'/g, '""')))
    .map(([, , text]) => `sha256-${createHash("sha256").update(text.replace(/\r\n?/g, "\n")).digest("base64")}`);
}

/** The headers every address of the page is served under, as Cloudflare's _headers. */
export function headers(folder) {
  const hashes = fs
    .readdirSync(folder, { recursive: true })
    .filter((name) => /\.html?$/i.test(name))
    .sort()
    .flatMap((name) => scriptHashes(fs.readFileSync(path.join(folder, name), "utf8")));
  const scripts = ["'self'", "'wasm-unsafe-eval'", ...new Set(hashes.map((hash) => `'${hash}'`))].join(" ");
  const policy = [
    "default-src 'none'",
    `script-src ${scripts}`,
    "style-src 'self'",
    "style-src-attr 'unsafe-inline'",
    "img-src 'self' data:",
    "font-src 'self'",
    "connect-src 'self'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join("; ");
  return [
    "/*",
    `  Content-Security-Policy: ${policy}`,
    "  X-Content-Type-Options: nosniff",
    "  Referrer-Policy: strict-origin-when-cross-origin",
    "",
  ].join("\n");
}

/** The reads of the one Worker, and the one write. */
export function cloudflare({ token, account, script, fetch = globalThis.fetch }) {
  const base = `https://api.cloudflare.com/client/v4/accounts/${account}/workers/scripts/${script}`;
  async function call(route, body) {
    const res = await fetch(base + route, {
      method: body ? "POST" : "GET",
      headers: { authorization: `Bearer ${token}`, ...(body && { "content-type": "application/json" }) },
      ...(body && { body: JSON.stringify(body) }),
    });
    const answer = await res.json().catch(() => null);
    if (!res.ok || !answer?.success) {
      const said = (answer?.errors ?? []).map((error) => `${error.code} ${error.message}`).join("; ");
      throw new Error(`Cloudflare answered ${res.status} for ${route}${said && ` (${said})`}.`);
    }
    return answer.result;
  }
  return {
    /** The ten newest, newest first. */
    deployments: async () => (await call("/deployments")).deployments ?? [],
    version: (id) => call(`/versions/${id}`),
    switchTo: (id, message) =>
      call("/deployments", {
        strategy: "percentage",
        versions: [{ version_id: id, percentage: 100 }],
        annotations: { "workers/message": message },
      }),
  };
}

const serving = (deployment) => (deployment?.versions ?? []).filter((version) => version.percentage > 0);

/** The one version that is live, or a stop. */
function liveId(deployments) {
  if (!deployments.length) throw new Error(`Nothing is live in the Worker, so this is not its first deploy to make: ${NOTHING}.`);
  const versions = serving(deployments[0]);
  if (versions.length !== 1) throw new Error(`Two versions are live at once, which only a person makes: ${NOTHING}.`);
  return versions[0].version_id;
}

/** The commit a version was uploaded from; none for one put there by hand. */
const commitOf = (version) => version.annotations?.["workers/tag"]?.match(/^[0-9a-f]{40}$/)?.[0];

const inWords = (commit) => (commit ? `commit ${short(commit)}` : "a version with no commit written down");

/**
 * The version that was live before `id` first went live. None where the list does
 * not say: it holds ten deployments, and a version that was gone back to has its
 * first time off the list once the oldest entry of it is such a return.
 */
export function beforeLive(deployments, id) {
  const first = deployments.findLastIndex((deployment) => serving(deployment).some((version) => version.version_id === id));
  if (deployments[first]?.annotations?.["workers/message"]?.startsWith("site back")) return undefined;
  return serving(deployments[first + 1]).toSorted((a, b) => b.percentage - a.percentage)[0]?.version_id;
}

/** A version of the page is files: one that is tied to anything is someone's work by hand. */
const bindings = (version) => JSON.stringify((version.resources?.bindings ?? []).map((b) => `${b.type} ${b.name}`).sort());

export function git(root) {
  const ok = (...args) => spawnSync("git", ["-C", root, ...args], { stdio: "ignore" }).status === 0;
  return {
    head: () => execFileSync("git", ["-C", root, "rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
    /** False too where git does not know `older` or `newer`. */
    holds: (newer, older) => ok("merge-base", "--is-ancestor", older, newer),
    samePage: (commit) => ok("diff", "--quiet", commit, "HEAD", "--", ...SERVED),
  };
}

const WRANGLER = fileURLToPath(new URL("node_modules/.bin/wrangler", import.meta.url));

/**
 * A version that serves nobody yet, of site/ and its headers, tagged with the commit. Answers
 * its id. wrangler runs in a folder that holds the page and the settings that were
 * checked and nothing else: it would read a .env beside them, which can name where
 * the key is sent.
 */
export function upload(root, commit, wrangler = WRANGLER) {
  const config = readConfig(root);
  const scratch = fs.mkdtempSync(path.join(process.env.RUNNER_TEMP ?? os.tmpdir(), "site-"));
  try {
    const output = path.join(scratch, "wrangler.ndjson");
    const folder = path.join(scratch, "site");
    fs.cpSync(path.join(root, "site"), path.join(folder, "public"), { recursive: true });
    fs.writeFileSync(path.join(folder, "public", "_headers"), headers(path.join(folder, "public")));
    fs.writeFileSync(path.join(folder, "wrangler.json"), JSON.stringify(config));
    const run = spawnSync(
      wrangler,
      ["versions", "upload", "--config", "wrangler.json", "--tag", commit, "--message", `site deploy ${short(commit)}`],
      {
        cwd: folder,
        // Its words go to stderr: stdout is the one sentence's.
        stdio: ["ignore", 2, 2],
        env: { ...process.env, WRANGLER_SEND_METRICS: "false", WRANGLER_OUTPUT_FILE_PATH: output },
      },
    );
    if (run.status !== 0) throw new Error(`The upload failed: ${NOTHING}.`);
    const id = fs
      .readFileSync(output, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line))
      .find((entry) => entry.type === "version-upload")?.version_id;
    if (!id) throw new Error(`wrangler did not say which version it uploaded: ${NOTHING}.`);
    return id;
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

/** The checkout's page, live, unless what is live already holds it or is newer. */
export async function deploy({ api, repo, put }) {
  const head = repo.head();
  const live = await api.version(liveId(await api.deployments()));
  const commit = commitOf(live);
  if (commit === head) return `Commit ${short(head)} is already live at ${ADDRESS}: ${NOTHING}.`;
  // An older commit never replaces a newer one.
  if (commit && repo.holds(commit, head)) {
    return `What is live at ${ADDRESS}, commit ${short(commit)}, is newer than commit ${short(head)} and holds it: ${NOTHING}.`;
  }
  if (commit && repo.samePage(commit)) {
    return `The page of commit ${short(head)} is what is live at ${ADDRESS} already, from commit ${short(commit)}: ${NOTHING}.`;
  }
  const id = put(head);
  const made = await api.version(id);
  if (bindings(made) !== bindings(live)) {
    throw new Error(`The new version is tied to other things than the live one, so it was not switched to: ${NOTHING}.`);
  }
  await api.switchTo(id, `site deploy ${short(head)}`);
  return `Commit ${short(head)} is now live at ${ADDRESS}.`;
}

/**
 * The version before, live again, with no upload, and only while `from` is what is
 * live: a request that arrives late undoes nothing newer.
 */
export async function back({ api }, from) {
  if (!/^[0-9a-f]{40}$/.test(from ?? "")) throw new Error(`back takes the commit to leave, 40 hex characters: ${NOTHING}.`);
  const deployments = await api.deployments();
  const id = liveId(deployments);
  const live = await api.version(id);
  const left = commitOf(live);
  if (left !== from) return `Commit ${short(from)} is not what is live at ${ADDRESS}, ${inWords(left)} is: ${NOTHING}.`;
  const earlier = beforeLive(deployments, id);
  if (!earlier) throw new Error(`No version from before the live one is listed (Cloudflare lists ten deployments): ${NOTHING}.`);
  const before = await api.version(earlier);
  if (bindings(before) !== bindings(live)) {
    throw new Error(`The version before is tied to other things than the live one: ${NOTHING}.`);
  }
  await api.switchTo(earlier, `site back ${short(from)}`);
  return `${ADDRESS} is back on ${inWords(commitOf(before))}, in place of commit ${short(from)}.`;
}

async function main([command, from]) {
  const root = process.env.GITHUB_WORKSPACE ?? fileURLToPath(new URL("../../..", import.meta.url));
  const config = readConfig(root);
  const token = process.env.CLOUDFLARE_API_TOKEN?.trim();
  if (!token) throw new Error(`CLOUDFLARE_API_TOKEN is not in the environment: ${NOTHING}.`);
  const api = cloudflare({ token, account: config.account_id, script: config.name });
  if (command === "deploy") return deploy({ api, repo: git(root), put: (commit) => upload(root, commit) });
  if (command === "back") return back({ api }, from);
  throw new Error(`deploy or back, not ${command}: ${NOTHING}.`);
}

// Run, not imported: compared as the files they are, because a path can lead through a link.
if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))) {
  try {
    console.log(await main(process.argv.slice(2)));
  } catch (error) {
    process.exitCode = 1;
    console.log(error.message.replace(/\s+/g, " "));
  }
}

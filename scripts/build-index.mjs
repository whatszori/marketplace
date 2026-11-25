// Checks every plugin and theme in this repository and writes index.json (and index.json.sig).
//
//   node scripts/build-index.mjs --check          only check (pull requests)
//   node scripts/build-index.mjs                  check and write index.json; sign it when the
//                                                 MARKETPLACE_INDEX_KEY variable holds the key
//   node scripts/build-index.mjs --key file.key   sign with a key file instead
//
// WhatsZori trusts index.json only with a valid index.json.sig, downloads each file from the
// address the index gives and checks its size and SHA-256, and installs a plugin only if its own
// signature checks out with the key listed here.
import { execFileSync } from 'node:child_process';
import { createHash, createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync, lstatSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { validateManifest } from '@whatszori/plugin-sdk';

const BASE = 'https://raw.githubusercontent.com/whatszori/marketplace/main';
const ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const VERSION = /^\d+\.\d+\.\d+([-+][0-9A-Za-z.-]+)?$/;
const MAX_FILE = 10 << 20;
const MAX_TOTAL = 50 << 20;

const args = process.argv.slice(2);
const checkOnly = args.includes('--check');
const keyArg = args.includes('--key') ? args[args.indexOf('--key') + 1] : null;
const problems = [];
const fail = (where, msg) => problems.push(`${where}: ${msg}`);

const sha256 = (data) => createHash('sha256').update(data).digest('hex');

// every file under dir, sorted by path (byte order, like the app)
function walk(dir) {
  const out = [];
  const go = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (lstatSync(p).isSymbolicLink()) throw new Error(`links aren't allowed: ${p}`);
      if (e.isDirectory()) go(p);
      else out.push(relative(dir, p).split(sep).join('/'));
    }
  };
  go(dir);
  return out.sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
}

// the plugin signature check, the same digest as internal/plugins/sign.go in the app
function checkSignature(dir) {
  const sigFile = join(dir, 'signature.json');
  if (!existsSync(sigFile)) return { error: 'not signed; build it with `wz-plugin build --key <file>`' };
  let c;
  try {
    c = JSON.parse(readFileSync(sigFile, 'utf8'));
  } catch {
    return { error: "signature.json isn't valid JSON" };
  }
  const pub = Buffer.from(c.key ?? '', 'base64');
  if (pub.length !== 32) return { error: 'the key in signature.json is broken' };
  const digest =
    'whatszori-plugin-signature-v1\n' +
    walk(dir)
      .filter((f) => f !== 'signature.json')
      .map((f) => `${sha256(readFileSync(join(dir, f)))}  ${f}\n`)
      .join('');
  const key = createPublicKey({
    key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), pub]),
    format: 'der',
    type: 'spki',
  });
  if (!verify(null, Buffer.from(digest), key, Buffer.from(c.sig ?? '', 'base64')))
    return { error: 'the signature doesn’t match the files (changed after signing?)' };
  const h = sha256(pub).slice(0, 16);
  return { key: `${h.slice(0, 4)} ${h.slice(4, 8)} ${h.slice(8, 12)} ${h.slice(12, 16)}` };
}

function lastChange(path) {
  try {
    return execFileSync('git', ['log', '-1', '--format=%cI', '--', path], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() || undefined;
  } catch {
    return undefined;
  }
}

const previous = (() => {
  try {
    return JSON.parse(readFileSync('index.json', 'utf8'));
  } catch {
    return { items: [] };
  }
})();

const items = [];
for (const [folder, kind] of [
  ['plugins', 'plugin'],
  ['themes', 'theme'],
]) {
  if (!existsSync(folder)) continue;
  for (const id of readdirSync(folder).sort()) {
    const root = join(folder, id);
    if (!statSync(root).isDirectory()) continue;
    const where = `${folder}/${id}`;
    if (!ID.test(id)) {
      fail(where, 'the folder name can only have letters, digits, ".", "-" and "_"');
      continue;
    }
    const filesDir = join(root, 'files');
    if (!existsSync(join(filesDir, 'manifest.json'))) {
      fail(where, 'files/manifest.json is missing (put the built plugin or theme folder into files/)');
      continue;
    }
    let manifest, listing = {};
    try {
      manifest = JSON.parse(readFileSync(join(filesDir, 'manifest.json'), 'utf8'));
    } catch (err) {
      fail(where, `files/manifest.json isn't valid JSON: ${err.message}`);
      continue;
    }
    if (existsSync(join(root, 'listing.json'))) {
      try {
        listing = JSON.parse(readFileSync(join(root, 'listing.json'), 'utf8'));
      } catch (err) {
        fail(where, `listing.json isn't valid JSON: ${err.message}`);
      }
    }
    if (manifest.id !== id) fail(where, `the manifest id "${manifest.id}" must match the folder name`);

    let files;
    try {
      files = walk(filesDir).map((path) => {
        const data = readFileSync(join(filesDir, path));
        if (data.length > MAX_FILE) fail(where, `${path} is bigger than 10 MB`);
        return { path, size: data.length, sha256: sha256(data) };
      });
    } catch (err) {
      fail(where, err.message);
      continue;
    }
    if (files.reduce((n, f) => n + f.size, 0) > MAX_TOTAL) fail(where, 'bigger than 50 MB in all');

    const item = {
      kind,
      id,
      name: String(manifest.name ?? ''),
      version: String(manifest.version ?? ''),
      description: String(manifest.description ?? ''),
      author: String(manifest.author ?? ''),
      homepage: manifest.homepage || listing.homepage || undefined,
      repo: listing.repo || undefined,
      tags: Array.isArray(listing.tags) ? listing.tags.map(String).slice(0, 8) : [],
      minAppVersion: manifest.minAppVersion || undefined,
      screenshots: (listing.screenshots ?? []).map((s) => `${BASE}/${where}/${s}`),
      permissions: [],
      network: [],
      dir: `${where}/files`,
      files,
      updated: lastChange(root),
    };
    if (!item.name.trim()) fail(where, 'name is missing');
    if (!VERSION.test(item.version)) fail(where, 'version should look like 1.0.0');
    if (listing.repo && !/^https:\/\//.test(listing.repo)) fail(where, 'repo must be an https link');
    for (const s of listing.screenshots ?? []) if (!existsSync(join(root, s))) fail(where, `screenshot ${s} is missing`);

    if (kind === 'plugin') {
      for (const p of validateManifest(manifest, id)) fail(where, `${p.field || 'manifest'}: ${p.message}`);
      if ((manifest.apiVersion ?? 1) < 2) fail(where, 'marketplace plugins use plugin API 2 ("apiVersion": 2)');
      if (!listing.repo) fail(where, 'listing.json needs "repo": a link to the source code');
      const sig = checkSignature(filesDir);
      if (sig.error) fail(where, sig.error);
      item.key = sig.key;
      item.apiVersion = manifest.apiVersion;
      item.sandbox = !!manifest.sandbox || undefined;
      item.permissions = manifest.permissions ?? [];
      item.network = manifest.network ?? [];
      if (manifest.icon) item.icon = `${BASE}/${where}/files/${manifest.icon}`;
      // a new signing key is either a takeover or a lost key; either way a maintainer decides
      const before = previous.items.find((x) => x.kind === kind && x.id === id);
      if (before?.key && sig.key && before.key !== sig.key && listing.newKey !== sig.key)
        fail(where, `signed with a new key (${sig.key}, was ${before.key}); a maintainer has to confirm it with "newKey" in listing.json`);
    } else {
      if (!Array.isArray(manifest.modules) || manifest.modules.length === 0) fail(where, 'a theme needs modules');
      for (const m of manifest.modules ?? [])
        if (!files.some((f) => f.path === m.file)) fail(where, `module file ${m.file} is missing`);
      if (files.some((f) => /\.(m?js|html?)$/i.test(f.path))) fail(where, 'themes are CSS and pictures only');
      if (listing.icon) item.icon = `${BASE}/${where}/${listing.icon}`;
    }
    items.push(item);
  }
}

if (problems.length) {
  console.error(`✗ ${problems.length} problem(s):\n  ${problems.join('\n  ')}`);
  process.exit(1);
}
items.sort((a, b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name));
console.log(`✓ ${items.length} item(s): ${items.map((i) => `${i.id} ${i.version}`).join(', ')}`);
if (checkOnly) process.exit(0);

const generated = items.map((i) => i.updated).filter(Boolean).sort().pop() ?? null;
const json = JSON.stringify({ version: 1, generated, base: BASE, items }, null, 2) + '\n';
writeFileSync('index.json', json);
const pem = keyArg ? readFileSync(keyArg, 'utf8') : process.env.MARKETPLACE_INDEX_KEY;
if (!pem) {
  console.log('index.json written, not signed (no key)');
  process.exit(0);
}
writeFileSync('index.json.sig', sign(null, Buffer.from(json), createPrivateKey(pem)).toString('base64') + '\n');
console.log('index.json written and signed');

#!/usr/bin/env node
// Vendored from AI_WORKSPACE CLAUDE-Models/scripts/readme-check.mjs sha256:4fde983d8d55bd64fbe863e574d1adb657940e01f3399a55f9415e70cdae1c4a
// Do not edit here: change the canonical copy and re-vendor (skill github-profile-readme).
// readme-check: a zero-dependency gate for a GitHub README and the SVGs it shows.
//
// Governed by skill `github-profile-readme`. GitHub's renderer is unforgiving in
// quiet ways: it strips <style>, <script> and style= from README HTML, and an SVG
// shown through <img> may not run script or fetch anything (fonts included). A
// mistake does not error, it just renders wrong. This gate makes each of those
// mistakes loud before a push.
//
// Rules (fail unless marked warn):
//   R1 assets   every <img>/<source>/![]() target exists (local) or answers 200 image/* (remote)
//   R2 svg      each local SVG: balanced tags, no script, no on*= handlers, no
//               <foreignObject>, no external href/url()/@import, has viewBox and <title>
//   R3 sanitise README has no <style>, <script> or style= (GitHub strips them)
//   R4 brand    no en/em dash or horizontal bar, no AI-standard hex, in README and local SVGs
//   R5 alt      every <img> and ![]() has non-empty alt text
//   R6 links    http(s) links answer < 400 (403/429/999 and 5xx are warn: hosts that
//               refuse robots); relative links exist; mailto: is well formed
//   R7 picture  every <picture> has a dark and a light prefers-color-scheme <source> and an <img>
//   R8 budget   each local SVG <= 60 KB, all local assets together <= 300 KB
//   R9 motion   (warn) an animated SVG without a prefers-reduced-motion block
//
// Usage:
//   node scripts/readme-check.mjs <repo-dir> [--offline] [--json]
//   node scripts/readme-check.mjs --vendor <dest-file>   write a standalone copy
// Exit 0 when no rule fails, 1 when one does, 2 on a usage error.
// Last line of human output: "DONE readme-check: <n> rules, <f> fail, <w> warn".
//
// SA English. No en or em dashes in this source (it would trip its own R4).

import { createHash } from 'node:crypto';
import { existsSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
const AI_HEX = ["#7c3aed","#06b6d4","#3b82f6","#8b5cf6","#a78bfa","#14b8a6","#6366f1","#818cf8"]; // inlined from src/agent/ai-hex-catalogue.mjs

export const RULES = ['R1', 'R2', 'R3', 'R4', 'R5', 'R6', 'R7', 'R8', 'R9'];
export const SVG_MAX_BYTES = 60 * 1024;
export const ASSETS_MAX_BYTES = 300 * 1024;
const DASHES = [
  ['\u2013', 'en dash'],
  ['\u2014', 'em dash'],
  ['\u2015', 'horizontal bar'],
];
const SOFT_STATUS = new Set([403, 429, 999]);
const TIMEOUT_MS = 10000;

// ---------- parsing ----------

const ATTR_RE = /([a-zA-Z_:][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;

export function parseAttrs(tag) {
  const out = {};
  for (const m of tag.matchAll(ATTR_RE)) out[m[1].toLowerCase()] = m[2] ?? m[3] ?? '';
  return out;
}

function lineOf(text, index) {
  return text.slice(0, index).split('\n').length;
}

const blank = (c) => c.replace(/[^\n]/g, ' ');

/** Blank out comments, fenced code and inline code: examples are not content. Line numbers stay stable. */
function stripNonContent(text) {
  return text
    .replace(/<!--[\s\S]*?-->/g, blank)
    .replace(/^(```|~~~)[^\n]*\n[\s\S]*?^\1[ \t]*$/gm, blank)
    .replace(/`[^`\n]+`/g, blank);
}

/** Collect images, links and picture blocks from README markdown + HTML. */
export function parseReadme(raw) {
  const text = stripNonContent(raw);
  const images = [];
  const links = [];
  const pictures = [];
  for (const m of text.matchAll(/<img\b[^>]*>/gi)) {
    const a = parseAttrs(m[0]);
    images.push({ kind: 'img', src: a.src ?? '', alt: a.alt, line: lineOf(text, m.index) });
  }
  for (const m of text.matchAll(/<source\b[^>]*>/gi)) {
    const a = parseAttrs(m[0]);
    const first = (a.srcset ?? '').trim().split(/\s+/)[0] ?? '';
    images.push({ kind: 'source', src: first, alt: 'n/a', media: a.media ?? '', line: lineOf(text, m.index) });
  }
  for (const m of text.matchAll(/!\[([^\]]*)\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g)) {
    images.push({ kind: 'md-img', src: m[2], alt: m[1], line: lineOf(text, m.index) });
  }
  for (const m of text.matchAll(/<a\b[^>]*>/gi)) {
    const a = parseAttrs(m[0]);
    if (a.href !== undefined) links.push({ href: a.href, line: lineOf(text, m.index) });
  }
  // Linked badge: [![alt](img)](href). The plain link pattern below cannot see it
  // because the label holds a ']'.
  for (const m of text.matchAll(/\[!\[[^\]]*\]\([^)]*\)\]\(\s*<?([^)\s>]+)>?\s*\)/g)) {
    links.push({ href: m[1], line: lineOf(text, m.index) });
  }
  for (const m of text.matchAll(/(?<!!)\[[^\]]*\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g)) {
    links.push({ href: m[1], line: lineOf(text, m.index) });
  }
  for (const m of text.matchAll(/<picture\b[^>]*>([\s\S]*?)<\/picture>/gi)) {
    const body = m[1];
    const media = [...body.matchAll(/<source\b[^>]*>/gi)].map((s) => (parseAttrs(s[0]).media ?? '').toLowerCase());
    pictures.push({ media, hasImg: /<img\b/i.test(body), line: lineOf(text, m.index) });
  }
  return { text, images, links, pictures };
}

// ---------- helpers ----------

const isRemote = (u) => /^https?:\/\//i.test(u);
const isAnchorOnly = (u) => u.startsWith('#');

/** Resolve a repo-relative reference; null when it escapes the repo or is badly encoded. */
function localPath(dir, ref) {
  let clean;
  try {
    clean = decodeURIComponent(ref.split('#')[0].split('?')[0]);
  } catch {
    return null;
  }
  const p = resolve(dir, clean.replace(/^\/+/, ''));
  return p === dir || p.startsWith(`${dir}/`) ? p : null;
}

function hexRegex(hex) {
  const bare = hex.replace('#', '');
  return new RegExp(`(?<![0-9a-f])#?${bare}(?![0-9a-f])`, 'i');
}

async function request(url) {
  // GET, not HEAD: several badge and CDN hosts answer HEAD with 404 or 405.
  // Two attempts: a 5xx or a network error on the first is retried once.
  let last = { status: 0, type: '', error: 'no response' };
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const res = await fetch(url, {
        redirect: 'follow',
        signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: { 'user-agent': 'readme-check/1.0' },
      });
      await res.body?.cancel();
      last = { status: res.status, type: res.headers.get('content-type') ?? '' };
      if (res.status < 500) return last;
    } catch (err) {
      last = { status: 0, type: '', error: String(err?.message ?? err) };
    }
  }
  return last;
}

// ---------- SVG ----------

/** Minimal well-formedness: every opened element is closed in order. */
export function svgBalanced(svg) {
  const body = svg
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, '')
    .replace(/<\?[\s\S]*?\?>/g, '')
    .replace(/<!DOCTYPE[^>]*>/gi, '');
  const stack = [];
  for (const m of body.matchAll(/<(\/?)([a-zA-Z][\w:.-]*)\b[^>]*?(\/?)>/g)) {
    const [, closing, name, selfClose] = m;
    if (selfClose) continue;
    if (!closing) stack.push(name);
    else if (stack.pop() !== name) return { ok: false, detail: `</${name}> does not close the open element` };
  }
  if (stack.length) return { ok: false, detail: `<${stack[stack.length - 1]}> is never closed` };
  if (!/^\s*<svg\b/i.test(body.trim())) return { ok: false, detail: 'root element is not <svg>' };
  return { ok: true };
}

export function svgFindings(svg, file) {
  const f = [];
  const add = (rule, level, message) => f.push({ rule, level, file, message });
  const bal = svgBalanced(svg);
  if (!bal.ok) add('R2', 'fail', `not well formed: ${bal.detail}`);
  if (/<script\b/i.test(svg)) add('R2', 'fail', '<script> is not allowed in an SVG shown by GitHub');
  if (/\son[a-z]+\s*=/i.test(svg)) add('R2', 'fail', 'event handler attribute (on*=) found');
  if (/<foreignObject\b/i.test(svg)) add('R2', 'fail', '<foreignObject> does not render reliably in <img>');
  if (/(?:xlink:)?href\s*=\s*["'](?:https?:)?\/\//i.test(svg)) add('R2', 'fail', 'external href: <img> SVGs cannot load other files');
  if (/url\(\s*["']?(?:https?:)?\/\//i.test(svg)) add('R2', 'fail', 'external url(): fonts and images must be embedded as data: URIs');
  if (/@import\b/i.test(svg)) add('R2', 'fail', '@import cannot load inside an <img> SVG');
  if (!/<svg\b[^>]*\bviewBox\s*=/i.test(svg)) add('R2', 'fail', 'missing viewBox: the SVG will not scale on mobile');
  if (!/<title\b[^>]*>[^<]+<\/title>/i.test(svg)) add('R2', 'fail', 'missing <title>: screen readers get nothing');
  if (/<animate|<set\b|@keyframes/i.test(svg) && !/prefers-reduced-motion/i.test(svg)) {
    add('R9', 'warn', 'animated without a prefers-reduced-motion block');
  }
  return f;
}

function brandFindings(text, file) {
  const f = [];
  const lines = text.split('\n');
  lines.forEach((line, i) => {
    for (const [ch, name] of DASHES) {
      if (line.includes(ch)) f.push({ rule: 'R4', level: 'fail', file, line: i + 1, message: `${name} found` });
    }
    for (const hex of AI_HEX) {
      if (hexRegex(hex).test(line)) f.push({ rule: 'R4', level: 'fail', file, line: i + 1, message: `AI-standard colour ${hex}` });
    }
  });
  return f;
}

// ---------- main check ----------

export async function checkRepo(dir, { offline = false } = {}) {
  const root = resolve(dir);
  const readmePath = join(root, 'README.md');
  if (!existsSync(readmePath)) {
    return { findings: [{ rule: 'R1', level: 'fail', file: 'README.md', message: 'README.md not found' }], rulesRun: RULES.length };
  }
  const raw = readFileSync(readmePath, 'utf8');
  const { text, images, links, pictures } = parseReadme(raw);
  const findings = [];
  const add = (rule, level, message, line, file = 'README.md') => findings.push({ rule, level, file, line, message });

  // R3
  for (const [re, what] of [
    [/<style\b/i, '<style>'],
    [/<script\b/i, '<script>'],
    [/<[a-z][^>]*\sstyle\s*=/i, 'style= attribute'],
  ]) {
    const m = text.match(re);
    if (m) add('R3', 'fail', `${what} is stripped by GitHub`, lineOf(text, m.index));
  }

  // R4 on README
  findings.push(...brandFindings(raw, 'README.md'));

  // R5
  for (const img of images) {
    if (img.kind !== 'source' && !(img.alt ?? '').trim()) add('R5', 'fail', `image without alt text: ${img.src}`, img.line);
  }

  // R7
  for (const p of pictures) {
    const dark = p.media.some((m) => /prefers-color-scheme\s*:\s*dark/.test(m));
    const light = p.media.some((m) => /prefers-color-scheme\s*:\s*light/.test(m));
    if (!dark || !light) add('R7', 'fail', `<picture> needs both a dark and a light <source> (dark ${dark}, light ${light})`, p.line);
    if (!p.hasImg) add('R7', 'fail', '<picture> has no <img> fallback', p.line);
  }

  // R1, R2, R8
  const seenLocal = new Set();
  let totalBytes = 0;
  for (const img of images) {
    if (!img.src) {
      add('R1', 'fail', `${img.kind} with an empty source`, img.line);
      continue;
    }
    if (isRemote(img.src)) {
      if (offline) continue;
      const r = await request(img.src);
      if (r.status === 200 && r.type.startsWith('image/')) continue;
      if (r.status === 200) add('R1', 'fail', `remote image answers ${r.type || 'no content-type'}, not image/*: ${img.src}`, img.line);
      else if (r.status >= 500 || r.status === 0) add('R1', 'warn', `remote image unreachable (${r.status || r.error}): ${img.src}`, img.line);
      else add('R1', 'fail', `remote image answers ${r.status}: ${img.src}`, img.line);
      continue;
    }
    if (/^data:/i.test(img.src)) {
      add('R1', 'fail', 'data: URI images are not rendered by GitHub; commit the file instead', img.line);
      continue;
    }
    const p = localPath(root, img.src);
    if (!p) {
      add('R1', 'fail', `image path escapes the repo or is badly encoded: ${img.src}`, img.line);
      continue;
    }
    if (!existsSync(p)) {
      add('R1', 'fail', `local image missing: ${img.src}`, img.line);
      continue;
    }
    if (seenLocal.has(p)) continue;
    seenLocal.add(p);
    const size = statSync(p).size;
    totalBytes += size;
    if (p.toLowerCase().endsWith('.svg')) {
      const svg = readFileSync(p, 'utf8');
      findings.push(...svgFindings(svg, img.src));
      findings.push(...brandFindings(svg, img.src));
      if (size > SVG_MAX_BYTES) add('R8', 'fail', `${img.src} is ${Math.round(size / 1024)} KB, budget ${SVG_MAX_BYTES / 1024} KB`, undefined, img.src);
    }
  }
  if (totalBytes > ASSETS_MAX_BYTES) add('R8', 'fail', `local assets total ${Math.round(totalBytes / 1024)} KB, budget ${ASSETS_MAX_BYTES / 1024} KB`);

  // R6
  const seenUrl = new Set();
  for (const link of links) {
    const href = link.href.trim();
    if (!href || isAnchorOnly(href) || seenUrl.has(href)) continue;
    seenUrl.add(href);
    if (/^mailto:/i.test(href)) {
      if (!/^mailto:[^@\s?]+@[^@\s?]+\.[a-z]{2,}(\?.*)?$/i.test(href)) add('R6', 'fail', `malformed mailto: ${href}`, link.line);
      continue;
    }
    if (isRemote(href)) {
      if (offline) continue;
      const r = await request(href);
      if (r.status > 0 && r.status < 400) continue;
      if (SOFT_STATUS.has(r.status) || r.status >= 500 || r.status === 0) {
        add('R6', 'warn', `link not verifiable (${r.status || r.error}), host may refuse robots: ${href}`, link.line);
      } else add('R6', 'fail', `link answers ${r.status}: ${href}`, link.line);
      continue;
    }
    if (/^[a-z][a-z0-9+.-]*:/i.test(href)) continue; // other schemes (tel:, etc.)
    const target = localPath(root, href);
    if (!target) add('R6', 'fail', `relative link escapes the repo or is badly encoded: ${href}`, link.line);
    else if (!existsSync(target)) add('R6', 'fail', `relative link target missing: ${href}`, link.line);
  }

  return { findings, rulesRun: RULES.length };
}

// ---------- vendoring ----------

/** Write a standalone copy (catalogue inlined) for a repo without CLAUDE-Models. */
export function vendor(dest) {
  const selfPath = fileURLToPath(import.meta.url);
  const source = readFileSync(selfPath, 'utf8');
  const marker = /^import \{ AI_HEX \} from '[^']+'; \/\/ vendor:inline$/m;
  if (!marker.test(source)) throw new Error('vendor marker not found: this file is already a vendored copy');
  const sha = createHash('sha256').update(source).digest('hex');
  const inlined = source
    .replace(marker, `const AI_HEX = ${JSON.stringify(AI_HEX)}; // inlined from src/agent/ai-hex-catalogue.mjs`)
    .replace(
      /^#!\/usr\/bin\/env node\n/,
      `#!/usr/bin/env node\n// Vendored from AI_WORKSPACE CLAUDE-Models/scripts/readme-check.mjs sha256:${sha}\n// Do not edit here: change the canonical copy and re-vendor (skill github-profile-readme).\n`,
    );
  writeFileSync(dest, inlined);
  return { dest, sha };
}

// ---------- CLI ----------
// Excluded from in-process coverage only: every branch below is exercised by the
// spawned-process tests in tests/readme-check.test.ts, which v8 cannot see.
/* v8 ignore start */

function usage(msg) {
  process.stderr.write(`readme-check: ${msg}\nusage: readme-check <repo-dir> [--offline] [--json] | --vendor <dest-file>\n`);
  process.exit(2);
}

async function main(argv) {
  const known = new Set(['--offline', '--json', '--vendor']);
  const flags = argv.filter((a) => a.startsWith('--'));
  for (const f of flags) if (!known.has(f)) usage(`unknown flag ${f}`);
  const positional = argv.filter((a) => !a.startsWith('--'));
  if (flags.includes('--vendor')) {
    if (positional.length !== 1) usage('--vendor needs exactly one destination file');
    const { dest, sha } = vendor(resolve(positional[0]));
    process.stdout.write(`DONE readme-check: vendored to ${dest} (canonical sha256 ${sha})\n`);
    return 0;
  }
  if (positional.length !== 1) usage('give exactly one repo directory');
  const dir = positional[0];
  if (!existsSync(dir) || !statSync(dir).isDirectory()) usage(`not a directory: ${dir}`);
  const { findings, rulesRun } = await checkRepo(dir, { offline: flags.includes('--offline') });
  const fails = findings.filter((f) => f.level === 'fail').length;
  const warns = findings.length - fails;
  if (flags.includes('--json')) {
    process.stdout.write(`${JSON.stringify({ ok: fails === 0, fails, warns, findings }, null, 2)}\n`);
  } else {
    for (const f of findings) {
      const where = f.line ? `${f.file}:${f.line}` : f.file;
      process.stdout.write(`${f.level.toUpperCase()} ${f.rule} ${where} ${f.message}\n`);
    }
    process.stdout.write(`DONE readme-check: ${rulesRun} rules, ${fails} fail, ${warns} warn${flags.includes('--offline') ? ' (offline: remote checks skipped)' : ''}\n`);
  }
  return fails === 0 ? 0 : 1;
}

// realpath both sides: on macOS tmpdir() is /var, a symlink to /private/var, and
// import.meta.url is the resolved path, so a plain compare never matches there.
const real = (p) => { try { return realpathSync(p); } catch { return resolve(p); } };
const invokedDirectly = Boolean(process.argv[1]) && real(process.argv[1]) === real(fileURLToPath(import.meta.url));
if (invokedDirectly) {
  // exitCode, not exit(): exit() can cut off a large --json report still flushing to a pipe.
  main(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
/* v8 ignore stop */

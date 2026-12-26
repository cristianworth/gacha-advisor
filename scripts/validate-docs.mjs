import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
let errors = 0;
const fail = (file, message) => { console.error(`${file}: ${message}`); errors++; };
const read = file => fs.readFileSync(path.join(root, file));

// Read the Git index so ignored local files and credentials are never inspected.
function trackedFiles() {
  const dotGit = path.join(root, '.git');
  const stat = fs.statSync(dotGit);
  const gitDir = stat.isDirectory() ? dotGit : path.resolve(root, fs.readFileSync(dotGit, 'utf8').trim().replace(/^gitdir: /, ''));
  const index = fs.readFileSync(path.join(gitDir, 'index'));
  const version = index.readUInt32BE(4);
  if (index.toString('ascii', 0, 4) !== 'DIRC' || ![2, 3].includes(version)) throw new Error(`Unsupported Git index version: ${version}`);
  const count = index.readUInt32BE(8);
  let offset = 12;
  const files = [];
  for (let i = 0; i < count; i++) {
    const start = offset;
    const flags = index.readUInt16BE(start + 60);
    const nameStart = start + 62 + ((version >= 3 && (flags & 0x4000)) ? 2 : 0);
    const end = index.indexOf(0, nameStart);
    if (end < 0) throw new Error('Invalid Git index');
    files.push(index.toString('utf8', nameStart, end));
    offset = start + Math.ceil((end + 1 - start) / 8) * 8;
  }
  return [...new Set(files)];
}

let files;
try { files = trackedFiles(); } catch (error) { console.error(`Cannot read tracked files: ${error.message}`); process.exit(1); }
const markdown = files.filter(file => file.toLowerCase().endsWith('.md'));
const decoder = new TextDecoder('utf-8', { fatal: true });
for (const file of markdown) {
  let content;
  try {
    const bytes = read(file);
    if (bytes.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf]))) fail(file, 'UTF-8 BOM is not allowed');
    content = decoder.decode(bytes);
  } catch (error) { fail(file, `cannot read valid UTF-8 (${error.message})`); continue; }
  if (file === 'advisor/gacha-game-advisor.md') {
    const raw = content.length;
    const lf = content.replace(/\r\n/g, '\n').length;
    console.log(`${file}: ${raw} raw characters, ${lf} LF characters`);
    if (raw >= 8000 || lf >= 8000) fail(file, 'must contain fewer than 8000 characters');
    else if (raw >= 7800 || lf >= 7800) console.warn(`${file}: warning: approaching 8000 characters`);
  }
  // Strip fenced and inline code, which can contain illustrative Markdown.
  const prose = content.replace(/^\s*(`{3,}|~{3,})[^\n]*\n[\s\S]*?^\s*\1\s*$/gm, '').replace(/`+[^`\n]*`+/g, '');
  const destinations = [...prose.matchAll(/!?\[[^\]\n]*\]\(\s*(?:<([^>]+)>|([^\s)]+))(?:\s+['"(][^\n]*?['")])?\s*\)/g)].map(m => m[1] || m[2]);
  for (const match of prose.matchAll(/^\s{0,3}\[[^\]]+\]:\s*(?:<([^>]+)>|(\S+))/gm)) destinations.push(match[1] || match[2]);
  for (let dest of destinations) {
    if (/^(?:[a-z][a-z\d+.-]*:|\/\/|#)/i.test(dest)) continue;
    dest = dest.split(/[?#]/, 1)[0];
    try { dest = decodeURIComponent(dest.replace(/\\([\\() ])/g, '$1')); } catch { fail(file, `invalid link encoding: ${dest}`); continue; }
    if (dest && !fs.existsSync(path.resolve(root, path.dirname(file), dest))) fail(file, `broken link: ${dest}`);
  }
  if (/^\.agents\/skills\/[^/]+\/SKILL\.md$/.test(file)) {
    const front = content.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
    if (!front) { fail(file, 'missing or invalid YAML frontmatter'); continue; }
    // The repository uses a deliberately small YAML subset: top-level string scalars.
    const fields = new Map();
    for (const line of front[1].split(/\r?\n/)) {
      if (/^\s*(?:#.*)?$/.test(line)) continue;
      const entry = line.match(/^([\w-]+):\s+(.+)$/);
      if (!entry || fields.has(entry[1])) { fail(file, 'invalid or unsupported YAML frontmatter'); continue; }
      const value = entry[2].trim();
      if (/^["']/.test(value) && (value.length < 2 || value.at(-1) !== value[0])) fail(file, `invalid YAML scalar: ${entry[1]}`);
      if (!/^["']/.test(value) && (/\s#/.test(value) || /:\s/.test(value) || /^[\[\]{}&*!|>@`%]/.test(value))) fail(file, `invalid or unsupported YAML scalar: ${entry[1]}`);
      fields.set(entry[1], value.replace(/^(['"])(.*)\1$/, '$2').trim());
    }
    for (const key of ['name', 'description']) if (!fields.get(key) || /^(?:null|~)$/i.test(fields.get(key))) fail(file, `missing ${key}`);
  }
}
for (const file of files) {
  let content;
  try { content = read(file).toString('utf8'); } catch (error) { fail(file, `cannot inspect tracked file (${error.message})`); continue; }
  const cookie = /\b(?:ltoken_v2|ltuid_v2|cookie_token_v2|e_nap_token)\s*[=:]\s*["']?[^\s"'`;,#}]+/i;
  const privateKey = /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----/;
  if (cookie.test(content) || privateKey.test(content)) fail(file, 'possible assigned secret or private key');
}
if (errors) { console.error(`Validation failed: ${errors} error(s)`); process.exitCode = 1; }
else console.log(`Validation passed: ${markdown.length} Markdown files and ${files.length} tracked files checked.`);

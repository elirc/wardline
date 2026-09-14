// Checks relative links and anchors in Markdown files, and the shape of the permissions matrix.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const problems = [];

const files = readdirSync(root, { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile() && entry.name.endsWith('.md'))
  .map((entry) => join(entry.parentPath, entry.name))
  .filter((file) => !file.includes('node_modules'));

const withoutCode = (text) => text.replace(/^```[\s\S]*?^```/gm, '');

function anchors(file) {
  const headings = withoutCode(readFileSync(file, 'utf8')).match(/^#{1,6} .+$/gm) ?? [];
  return new Set(
    headings.map((heading) =>
      heading
        .replace(/^#+ /, '')
        .toLowerCase()
        .replace(/[^\p{L}\p{N}\s_-]/gu, '')
        .trim()
        .replace(/\s/g, '-'),
    ),
  );
}

for (const file of files) {
  const name = relative(root, file);
  for (const [, link] of withoutCode(readFileSync(file, 'utf8')).matchAll(/\]\(([^)\s]+)\)/g)) {
    if (/^[a-z]+:/i.test(link)) continue;
    const [path, anchor] = link.split('#');
    const target = path ? resolve(dirname(file), path) : file;
    if (!existsSync(target)) problems.push(`${name}: broken link ${link}`);
    else if (anchor && !anchors(target).has(anchor))
      problems.push(`${name}: no heading for ${link}`);
  }
}

const cells = new Set(['clinic', 'group', 'own', '-']);
const seen = new Set();
const matrix = readFileSync(join(root, 'docs/permissions-matrix.md'), 'utf8');
for (const line of matrix.split('\n').filter((l) => /^\| `[a-z.-]+:[a-z-]+` \|/.test(l))) {
  const [permission, ...rest] = line
    .split('|')
    .slice(1, -1)
    .map((cell) => cell.trim());
  const roles = rest.slice(0, -1);
  if (roles.length !== 7) problems.push(`${permission}: expected 7 roles, found ${roles.length}`);
  if (roles.some((cell) => !cells.has(cell))) problems.push(`${permission}: unknown cell value`);
  if (!['yes', 'no'].includes(rest.at(-1)))
    problems.push(`${permission}: break-glass must be yes or no`);
  if (seen.has(permission)) problems.push(`${permission}: listed twice`);
  seen.add(permission);
}
if (seen.size === 0) problems.push('permissions matrix: no rows found');

if (problems.length > 0) {
  console.error(problems.join('\n'));
  process.exit(1);
}
console.log(`${files.length} documents and ${seen.size} permissions checked`);

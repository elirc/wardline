// Runs every app from source and restarts it on changes. Start the databases first:
//   docker compose up -d postgres redis migrate
import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const tsc = createRequire(import.meta.url).resolve('typescript/bin/tsc');

if (!existsSync(join(root, '.env'))) {
  console.error('There is no .env file yet. Copy .env.example to .env first.');
  process.exit(1);
}

console.log('Building once before starting...');
const build = spawnSync(process.execPath, [tsc, '-b'], { cwd: root, stdio: 'inherit' });
if (build.status !== 0) process.exit(build.status ?? 1);

const service = (entry) => ['--env-file=.env', '--watch', '--enable-source-maps', entry];
const web = (app) => [join(root, `apps/${app}/node_modules/vite/bin/vite.js`), `apps/${app}`];
const tasks = {
  types: [tsc, '-b', '--watch', '--preserveWatchOutput'],
  api: service('apps/api/dist/main.js'),
  worker: service('apps/api/dist/worker.js'),
  partners: service('apps/mock-partners/dist/main.js'),
  staff: web('staff-web'),
  portal: web('portal-web'),
};

const children = Object.entries(tasks).map(([name, args]) => {
  const child = spawn(process.execPath, args, { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
  for (const stream of [child.stdout, child.stderr]) {
    stream.setEncoding('utf8').on('data', (text) => {
      for (const line of text.split('\n')) if (line.trim()) console.log(`[${name}] ${line}`);
    });
  }
  child.on('exit', (code) => console.log(`[${name}] stopped with ${code}`));
  return child;
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => children.forEach((child) => child.kill()));
}

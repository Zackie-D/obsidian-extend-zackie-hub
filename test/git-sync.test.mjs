import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

// Run the shipped sync routine against disposable clones. No network or real vault.
const code = readFileSync(new URL('../dist/zackie-workbench/main.js', import.meta.url), 'utf8');
const api = { Platform: { isDesktopApp: true }, Plugin: class {}, ItemView: class {} };
const { syncFile } = runInNewContext(code + '\n;({syncFile})', { module: {}, require: () => api });
const file = '.obsidian/plugins/zackie-workbench/data.json';
const target = 'sample/notes@main';
test('Quick sync isolates the tracked data file and only fast-forwards safe updates', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'workbench-git-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const env = {
    ...process.env,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_ALLOW_PROTOCOL: 'file',
  };
  for (const k of ['GIT_INDEX_FILE', 'GIT_DIR', 'GIT_WORK_TREE']) delete env[k];
  const run = (cwd, ...args) =>
    execFileSync('git', args, { cwd, encoding: 'utf8', env, stdio: 'pipe' }).trim();
  const a = join(root, 'first'),
    b = join(root, 'second'),
    hub = join(root, 'hub');
  run(root, 'init', '--bare', '-b', 'main', hub);
  function clone(dir) {
    run(root, 'clone', hub, dir);
    run(dir, 'config', 'user.name', 'Example');
    run(dir, 'config', 'user.email', 'example@example.invalid');
  }
  const data = (dir, name) =>
    writeFileSync(
      join(dir, file),
      JSON.stringify({ schema: 1, personalTodos: [{ id: 'a', name }], events: [] }),
    );
  const raw =
    (dir, failPush = false) =>
    async (...args) => {
      // Stub only the GitHub URL check. Real Git operations stay file-only.
      if (args[0] === 'remote') return 'git@github.com:sample/notes.git';
      if (failPush && args[0] === 'push') throw Error('offline');
      return run(dir, ...args);
    };
  const sync = (dir, fail = false) => syncFile(raw(dir, fail), file, target, () => true);
  clone(a);
  mkdirSync(join(a, '.obsidian/plugins/zackie-workbench'), { recursive: true });
  data(a, 'initial');
  writeFileSync(join(a, 'Draft.md'), 'initial');
  run(a, 'add', '--', file, 'Draft.md');
  run(a, 'commit', '-m', 'initial');
  run(a, 'push', '-u', 'origin', 'main');
  clone(b);
  writeFileSync(join(a, 'Draft.md'), 'private draft');
  run(a, 'add', 'Draft.md');
  data(a, 'edited');
  await assert.rejects(
    syncFile(raw(a), file, 'other/notes@main', () => true),
    /同步目标/,
  );
  await assert.rejects(sync(a, true), /offline/);
  assert.equal(run(a, 'diff', '--cached', '--name-only'), 'Draft.md');
  await sync(a);
  assert.equal(run(hub, 'show', 'HEAD:Draft.md'), 'initial');
  assert.equal(run(hub, 'log', '-1', '--name-only', '--format='), file);
  await sync(b);
  assert.equal(readFileSync(join(b, file), 'utf8'), readFileSync(join(a, file), 'utf8'));
  // A new local plan stays private until the owner explicitly tracks it.
  const plan = file.replace('data.json', 'planning.json');
  const sample = {
    schema: 1, lines: ['Exhibitions'], goals: [], tasks: [], markers: [], range: null, pitch: 'auto',
  };
  writeFileSync(join(b, plan), JSON.stringify(sample));
  await sync(b);
  assert.equal(run(hub, 'ls-tree', '--name-only', 'HEAD', '--', plan), '');
  run(b, 'add', '--', plan);
  run(b, 'commit', '-m', 'Track planning', '--', plan);
  run(b, 'push');
  run(a, 'pull', '--ff-only');
  sample.markers.push({ id: 'a', title: 'Opening', n: 24010, info: '' });
  writeFileSync(join(a, plan), JSON.stringify(sample));
  await sync(a);
  assert.equal(run(hub, 'log', '-1', '--name-only', '--format='), plan);
  assert.equal(run(a, 'diff', '--cached', '--name-only'), 'Draft.md');
  await sync(b);
  assert.deepEqual(JSON.parse(readFileSync(join(b, plan), 'utf8')), sample);
  const maps = file.replace('data.json', 'mindmaps.json');
  const doc = { schema: 1, maps: {} };
  writeFileSync(join(b, maps), JSON.stringify(doc));
  await sync(b);
  assert.equal(run(hub, 'ls-tree', '--name-only', 'HEAD', '--', maps), '');
  run(b, 'add', '--', maps);
  run(b, 'commit', '-m', 'Track mind maps', '--', maps);
  run(b, 'push');
  run(a, 'pull', '--ff-only');
  doc.maps.one = {
    id: 'one', name: 'Example', root: 'x',
    nodes: { x: { id: 'x', parent: '', title: 'Topic', tags: [] } },
  };
  writeFileSync(join(a, maps), JSON.stringify(doc));
  await sync(a);
  assert.equal(run(hub, 'log', '-1', '--name-only', '--format='), maps);
  assert.equal(run(a, 'diff', '--cached', '--name-only'), 'Draft.md');
  await sync(b);
  assert.deepEqual(JSON.parse(readFileSync(join(b, maps), 'utf8')), doc);
  data(b, 'another edit');
  await sync(b);
  data(a, 'concurrent edit');
  await assert.rejects(sync(a), /两端/);
  assert.match(readFileSync(join(a, file), 'utf8'), /concurrent edit/);
  writeFileSync(join(b, 'Draft.md'), 'note update');
  run(b, 'commit', '-m', 'other files', '--', 'Draft.md');
  await assert.rejects(sync(b), /知识库同步/);
  assert.equal(run(hub, 'show', 'HEAD:Draft.md'), 'initial');
  run(b, 'push');
  await assert.rejects(sync(a), /知识库同步/);
  assert.equal(readFileSync(join(a, 'Draft.md'), 'utf8'), 'private draft');
  assert.equal(run(a, 'diff', '--cached', '--name-only'), 'Draft.md');
});

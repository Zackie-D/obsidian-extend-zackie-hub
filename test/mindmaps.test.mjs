import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

const code = readFileSync(new URL('../dist/zackie-workbench/main.js', import.meta.url), 'utf8');
const path = 'config/maps/mindmaps.json';
const map = (id) => ({
  id,
  name: 'Example ' + id,
  root: 'a',
  nodes: {
    a: { id: 'a', parent: '', title: 'Topic', tags: [] },
    b: { id: 'b', parent: 'a', title: 'Part', tags: ['Tag'] },
  },
});
const plan = (...ids) => ({ schema: 1, maps: Object.fromEntries(ids.map((id) => [id, map(id)])) });
function device(disk = new Map()) {
  const copies = new Map();
  const { MindmapStore, exportMindmap, mindmapData } = runInNewContext(
    code + '\n;({ MindmapStore, exportMindmap, mindmapData })',
    {
      module: {},
      require: () => ({
        Platform: { isMobile: true },
        Notice: class {},
        Plugin: class {},
        ItemView: class {},
      }),
      localStorage: { setItem: (k, v) => copies.set(k, v) },
    },
  );
  const adapter = {
    exists: async (k) => k === 'config/maps/manifest.json' || disk.has(k),
    read: async (k) => disk.get(k),
    write: async (k, v) => disk.set(k, v),
    process: async (k, f) => disk.set(k, f(disk.get(k))),
  };
  const plugin = {
    manifest: { dir: 'config/maps' },
    app: { vault: { adapter } },
    prefix: 'test:',
    saving: Promise.resolve(),
    scheduleSync() {},
  };
  const store = new MindmapStore(plugin);
  return {
    disk,
    copies,
    store,
    exportMindmap,
    mindmapData,
    adapter,
    async save(v) {
      assert.ok(store.save(store.value, v));
      await plugin.saving;
    },
  };
}

test('No implicit file creation, no overwriting a missing or corrupt mirror', async () => {
  const d = device();
  await d.store.reload();
  assert.deepEqual(structuredClone(d.store.value), plan());
  assert.equal(d.disk.size, 0);
  await d.save(plan('one'));
  assert.deepEqual([...d.disk.keys()], [path]);
  d.disk.delete(path);
  await d.store.reload();
  assert.equal(d.store.save(d.store.value, plan()), false);
  d.disk.set(path, '{');
  await d.store.reload();
  assert.equal(d.store.unavailable, true);
  assert.equal(d.disk.get(path), '{');
  d.disk.set(path, JSON.stringify(plan('two')));
  await d.store.reload();
  assert.deepEqual(structuredClone(d.store.value), plan('two'));
});

test('Independent canvases merge and same-canvas conflicts keep the disk and local recovery draft', async () => {
  const d = device(),
    other = device(d.disk);
  await d.store.reload();
  await d.save(plan('one'));
  await other.store.reload();
  const remote = plan('one');
  remote.maps.one.name = 'New name';
  await d.save(remote);
  await other.save(plan('one', 'two'));
  const result = JSON.parse(d.disk.get(path));
  assert.equal(result.maps.one.name, 'New name');
  assert.ok(result.maps.two);
  await d.store.reload();
  const local = structuredClone(result);
  local.maps.one.nodes.b.title = 'Local';
  delete result.maps.one;
  await other.save(result);
  await d.save(local);
  assert.equal(d.store.conflict, true);
  assert.deepEqual(JSON.parse(d.disk.get(path)), result);
  assert.deepEqual(JSON.parse(d.copies.get('test:mindmapsRecovery')), local);
});

test('Invalid parents, cycles, unsafe styles, remote images and invalid IDs are rejected', () => {
  const { mindmapData } = device();
  for (const change of [
    (n) => (n.parent = 'unknown'),
    (n) => (n.parent = 'b'),
    (n) => (n.ink = 'url(x)'),
    (n) => (n.photo = { url: 'https://example.invalid/x', width: 60, ratio: 1 }),
    (n) => (n.id = 'b:delete'),
  ]) {
    const data = plan('one');
    change(data.maps.one.nodes.b);
    assert.throws(() => mindmapData(data), /Invalid mindmaps/);
  }
});

test('Export creates a separate canvas without traversing directories or clobbering an existing file', async () => {
  const { adapter, disk, exportMindmap } = device();
  const vault = { adapter, create: adapter.write },
    output = { nodes: [], edges: [] };
  const first = await exportMindmap(vault, '../Example', output);
  assert.doesNotMatch(first, /[\\/]/);
  const second = await exportMindmap(vault, '../Example', output);
  assert.equal(second, first.replace('.canvas', ' (2).canvas'));
  assert.equal(disk.size, 2);
  assert.deepEqual(JSON.parse(disk.get(first)), output);
});

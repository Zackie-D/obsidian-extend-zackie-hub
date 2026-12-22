import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

const code = readFileSync(new URL('../dist/zackie-workbench/main.js', import.meta.url), 'utf8');
const manifest = { dir: 'config/plugins/zackie-workbench' };
const path = manifest.dir + '/planning.json';
function device(disk = new Map()) {
  const notices = [],
    backup = new Map();
  let scheduled = 0;
  const api = {
    Plugin: class {},
    ItemView: class {},
    Platform: { isMobile: true },
    Notice: class {
      constructor(msg) {
        notices.push(msg);
      }
    },
  };
  const Store = runInNewContext(code + '\n;PlanningStore', {
    module: {},
    require: () => api,
    localStorage: { setItem: (k, v) => backup.set(k, v) },
  });
  const adapter = {
    exists: async (file) => file === manifest.dir + '/manifest.json' || disk.has(file),
    read: async (file) => disk.get(file),
    write: async (file, raw) => disk.set(file, raw),
    process: async (file, transform) => disk.set(file, transform(disk.get(file))),
  };
  const plugin = {
    app: { vault: { adapter } },
    manifest,
    saving: Promise.resolve(),
    prefix: 'demo:',
    scheduleSync() {
      scheduled++;
    },
  };
  const store = new Store(plugin);
  return { plugin, disk, store, notices, backup, scheduled: () => scheduled };
}

const goal = { id: 'one', t: 0, title: 'Exhibition', a: 24010, b: 24014, memo: '' };
async function seed(d) {
  const { store, plugin } = d;
  await store.reload();
  assert.equal(d.disk.size, 0);
  const next = structuredClone(store.value);
  next.lines.push('Events');
  next.goals.push(goal);
  next.tasks.push({ ...goal, id: 'two', title: 'Invitations', b: 24011, parent: goal.id });
  next.markers.push({ id: 'three', title: 'Opening', n: 24013, info: '' });
  assert.ok(store.save(store.value, next));
  await plugin.saving;
  assert.equal(d.scheduled(), 1);
  assert.deepEqual([...d.disk.keys()], [path]);
}

test('Planning starts empty, keeps its own file and sees a new mirror without overwriting it', async () => {
  const d = device();
  await seed(d);
  const other = device(d.disk);
  await other.store.reload();
  assert.equal(other.store.value.tasks[0].parent, goal.id);
  const next = structuredClone(other.store.value);
  next.pitch = '40';
  next.range = [24010, 24014];
  next.tasks[0].b++;
  other.store.save(other.store.value, next);
  await other.plugin.saving;
  await d.store.reload();
  assert.deepEqual(structuredClone(d.store.value), next);
  assert.equal(d.scheduled(), 1);
  assert.equal(d.notices.length, 0);
});

test('Independent concurrent planning changes merge by ID, a collision preserves both versions', async () => {
  const d = device();
  await seed(d);
  const write = async (local, remote) => {
    const base = d.store.value;
    d.disk.set(path, JSON.stringify(remote));
    d.store.save(base, local);
    await d.plugin.saving;
    return JSON.parse(d.disk.get(path));
  };
  const local = structuredClone(d.store.value),
    remote = structuredClone(local);
  local.goals[0].title = 'Updated';
  remote.markers[0].n++;
  const merged = await write(local, remote);
  assert.equal(merged.goals[0].title, 'Updated');
  assert.equal(merged.markers[0].n, 24014);
  local.goals[0].title = 'Local';
  remote.goals[0].title = 'Remote';
  const saved = await write(local, remote);
  assert.equal(saved.goals[0].title, 'Remote');
  assert.equal(d.store.conflict, true);
  assert.equal(JSON.parse(d.backup.get('demo:planningRecovery')).goals[0].title, 'Local');
  assert.equal(d.scheduled(), 2);
});

test('An incomplete mirror, missing file or orphaned task blocks planning writes until recovery', async () => {
  const d = device();
  await seed(d);
  const raw = d.disk.get(path);
  const orphan = JSON.parse(raw);
  orphan.goals = [];
  for (const bad of [null, '{', JSON.stringify(orphan)]) {
    if (bad === null) d.disk.delete(path);
    else d.disk.set(path, bad);
    await d.store.reload();
    assert.equal(d.store.unavailable, true);
    assert.equal(d.store.value.goals.length, 1);
    assert.equal(d.store.save(d.store.value, d.store.value), false);
    assert.equal(d.disk.get(path) ?? null, bad);
    d.disk.set(path, raw);
    await d.store.reload();
    assert.equal(d.store.unavailable, false);
  }
  assert.equal(d.scheduled(), 1);
});

const scale = runInNewContext(code + '\n;planningScale', {
  module: {},
  require: () => ({ Plugin: class {}, ItemView: class {}, Platform: { isMobile: true } }),
});

test('planning adds whole month columns on wide screens in both views', () => {
  for (const [mode, expected] of [['m', 8], ['q', 24]]) {
    const { unit, columns, width } = scale(1553, 30, mode);
    assert.equal(columns, expected);
    assert.equal(unit, 1553 / expected);
    assert.equal(width, unit * 30);
    assert.equal(scale(1553, 3, mode).columns, 3);
    assert.equal(scale(1553, 3, mode).width, 1553);
  }
});

test('planning preserves minimum width and scrolls even a single column on narrow screens', () => {
  for (const [mode, min] of [['m', 184], ['q', 64]]) {
    for (const view of [min - 1, min, min * 2 - 1, min * 2, 788.5, 1024, 2048]) {
      const { unit, columns, width } = scale(view, 48, mode);
      assert.ok(unit >= min);
      assert.equal(columns, view < min ? view / min : Math.floor(view / min));
      assert.ok(Math.abs(unit * columns - view) < 1e-6);
      assert.ok(Math.abs(width - 48 * unit) < 1e-6);
    }
    assert.equal(scale(min - 8, 1, mode).width, min);
  }
});

test('longer labels can widen periods without making one title dominate the timeline', () => {
  for (const [mode, span] of [['m', 1], ['q', 3]]) {
    assert.equal(scale(1553, 30, mode, 220 / span).columns, 7 * span);
    assert.equal(scale(1553, 30, mode, 1000).columns, 6 * span);
  }
});

const packRow = runInNewContext(code + '\n;packPlanningRow', {
  module: {},
  require: () => ({ Plugin: class {}, ItemView: class {}, Platform: { isMobile: true } }),
});

const rowItems = (ranges) => ranges.map(([a, b], id) => ({ r: { id, a, b } }));
function occupied(items, month) {
  return items.filter(({ r }) => r.a <= month && month <= r.b).map(i => i.lane).sort((a, b) => a - b);
}

test('monthly columns stay compact regardless of later long tasks or the visible window', () => {
  const ranges = [[0, 0], [1, 1], [1, 1], [2, 2], [2, 2], [2, 12]];
  for (const [first, columns] of [[0, 1], [1, 5], [2, 10]]) {
    const items = rowItems(ranges);
    assert.equal(packRow(items, 'm', 0, 12, first, columns), 3);
    assert.deepEqual(occupied(items, 0), [0]);
    assert.deepEqual(occupied(items, 1), [0, 1]);
    assert.deepEqual(occupied(items, 2), [0, 1, 2]);
    assert.deepEqual(occupied(items, 3), [0]);
    assert.deepEqual(items.filter(i => i.r.a === 1).map(i => i.r.id), [1, 2]);
  }
});

test('monthly tasks reuse the first free lane without splitting or overlapping ongoing bars', () => {
  const items = rowItems([[3, 3], [1, 4], [0, 2], [4, 4], [2, 2], [5, 6]]);
  assert.equal(packRow(items, 'm', 2, 6, 3, 3), 3);
  for (const [month, count] of [[2, 3], [3, 2], [4, 2], [5, 1], [6, 1]]) {
    assert.deepEqual(occupied(items, month), Array.from({ length: count }, (_, i) => i));
  }
  assert.equal(items.find(i => i.r.id === 1).lane, 0);
  assert.equal(packRow([], 'm', 0, 6, 0, 3), 1);
});

test('quarterly goals keep the visible-period priority', () => {
  const items = rowItems([[0, 2], [0, 8], [3, 5]]);
  assert.equal(packRow(items, 'q', 0, 8, 6, 3), 2);
  assert.equal(items.find(i => i.r.id === 1).lane, 0);
  assert.deepEqual(occupied(items, 4), [0, 1]);
});

test('calendar years stay first and numbered goals restart in each quarter', () => {
  const items = rowItems([[0, 2], [3, 5], [0, 11], [0, 2], [3, 5], [3, 5], [6, 8], [9, 11]]);
  ['O2-B', 'O10-E', '年度主线-Plan', 'O1-A', 'O2-D', 'O1-C', 'O1-F', 'O1-G']
    .forEach((title, i) => { items[i].r.title = title; });
  const lanes = () => Array.from({ length: items.length }, (_, i) => items.find(t => t.r.id === i).lane);
  for (const [first, columns] of [[0, 12], [3, 3], [6, 3], [9, 2.5], [0, 1]]) {
    assert.equal(packRow(items, 'q', 0, 11, first, columns), 4);
    assert.deepEqual(lanes(), [2, 3, 0, 1, 2, 1, 1, 1]);
  }
});

test('annual lanes are shared across years without gaps or collisions at year boundaries', () => {
  const items = rowItems([[0, 2], [10, 13], [12, 23], [12, 14], [12, 23], [24, 35], [24, 26]]);
  assert.equal(packRow(items, 'q', 0, 35, 13, 4), 4);
  const lanes = items.slice().sort((a, b) => a.r.id - b.r.id).map(i => i.lane);
  assert.deepEqual(lanes, [0, 2, 0, 3, 1, 0, 1]);
  assert.deepEqual(occupied(items, 12), [0, 1, 2, 3]);
});

test('a clipped annual goal remains first and a twelve-month task remains a task', () => {
  for (const mode of ['q', 'm']) {
    const items = rowItems([[10, 14], [12, 23], [15, 17]]);
    assert.equal(packRow(items, mode, 11, 20, 12, 6), 2);
    assert.equal(items.find(t => t.r.id === 1).lane, mode === 'q' ? 0 : 1);
  }
});

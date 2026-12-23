import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

const code = readFileSync(new URL('../dist/zackie-workbench/main.js', import.meta.url), 'utf8');
const basic = {
  schema: 1,
  personalTodos: [
    { id: 'a', name: 'First', status: 'doing', important: true, note: 'Keep', due: '2026-09-01' },
    { id: 'b', name: 'Second', done: true, finished: 1700000000000 },
  ],
  events: [],
};
const image =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
function device(mobile = false) {
  const notices = [];
  const api = {
    Plugin: class {},
    ItemView: class {},
    Platform: { isDesktopApp: !mobile, isMobile: mobile },
    Notice: class {
      constructor(message) {
        notices.push(message);
      }
    },
  };
  const { workbenchData, mergeData, Workbench } = runInNewContext(
    code + '\n;({workbenchData,mergeData,Workbench:module.exports})',
    { module: {}, require: () => api },
  );
  const disk = { data: structuredClone(basic), writes: 0 };
  const plugin = new Workbench();
  Object.assign(plugin, {
    app: { vault: { adapter: { exists: async () => true, read: async () => JSON.stringify(disk.data) } } },
    manifest: { dir: 'test' },
    loadData: async () => structuredClone(disk.data),
    saveData: async (data) => {
      disk.data = structuredClone(data);
      disk.writes++;
    },
    refreshViews() {},
    scheduleSync() {},
    status() {},
  });
  return { plugin, disk, notices, workbenchData, mergeData };
}
for (const mobile of [false, true])
  test('Upgrade and round-trip lists, avatar and tasks on ' + (mobile ? 'mobile' : 'desktop'), async () => {
    const { plugin, disk, notices } = device(mobile);
    await plugin.initStore();
    assert.equal(disk.writes, 0);
    assert.deepEqual(structuredClone(plugin.shared.personalTodos), basic.personalTodos);
    assert.deepEqual(
      Array.from(plugin.shared.todoLists, (l) => l.name),
      ['我的待办', '团队协作', '项目跟进'],
    );
    const lists = [...plugin.shared.todoLists, { id: 'extra', name: 'New', mark: 2 }];
    const items = structuredClone(plugin.shared.personalTodos);
    Object.assign(items[0], {
      listId: 'extra',
      starred: true,
      subtasks: [{ name: 'Sub', done: true }],
      other: 'omit',
    });
    assert.ok(plugin.put('personalTodos', items, lists));
    await plugin.saving;
    assert.equal(disk.writes, 1);
    assert.equal(disk.data.todoLists[3].id, disk.data.personalTodos[0].listId);
    assert.equal(disk.data.personalTodos[0].other, undefined);
    assert.ok(plugin.put('profileImage', image));
    await plugin.saving;
    await plugin.initStore();
    assert.equal(plugin.get('profileImage'), image);
    assert.equal(plugin.get('personalTodos')[0].subtasks[0].name, 'Sub');
    assert.equal(plugin.get('personalTodos')[0].starred, true);
    assert.equal(plugin.get('personalTodos')[0].status, 'doing');
    assert.equal(plugin.get('personalTodos')[1].finished, 1700000000000);
    disk.data.personalTodos[1].name = 'Other device';
    assert.ok(plugin.put('profileImage', ''));
    await plugin.saving;
    assert.equal(disk.data.profileImage, '');
    assert.equal(disk.data.personalTodos[1].name, 'Other device');
    assert.equal(disk.data.personalTodos[0].subtasks[0].done, true);
    assert.deepEqual(notices, []);
  });
test('Never embed external URLs or active content in profile images', () => {
  const { workbenchData } = device();
  for (const value of [
    'https://example.org/p.jpg',
    'data:image/svg+xml;base64,AA==',
    'data:image/png;base64,' + 'x'.repeat(650000),
    'bad" onload="bad',
  ]) {
    assert.equal(workbenchData({ ...basic, profileImage: value }).profileImage, '');
  }
  assert.throws(() => workbenchData({ ...basic, todoLists: [] }));
  assert.throws(() =>
    workbenchData({
      ...basic,
      todoLists: [
        { id: 'a', name: 'List' },
        { id: 'a', name: 'Duplicate' },
      ],
    }),
  );
  assert.throws(() => workbenchData({ ...basic, todoLists: [{ id: 'bad" onclick="', name: 'name' }] }));
});
test('Independent edits survive a merge, conflicting changes do not overwrite', () => {
  const { workbenchData, mergeData } = device();
  const base = workbenchData(basic),
    a = workbenchData(basic),
    b = workbenchData(basic);
  a.personalTodos[0].starred = true;
  b.personalTodos[1].listId = 'team';
  b.profileImage = image;
  const result = mergeData(base, a, b);
  assert.equal(result.personalTodos[0].starred, true);
  assert.equal(result.personalTodos[1].listId, 'team');
  assert.equal(result.profileImage, image);
  b.personalTodos[0].name = 'changed';
  assert.throws(() => mergeData(base, a, b), /Concurrent edit/);
});

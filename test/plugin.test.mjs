import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

const read = (name) => readFileSync(new URL('../dist/zackie-workbench/' + name, import.meta.url), 'utf8');
const source = read('main.js');
const manifest = JSON.parse(read('manifest.json'));

// Exercise the shipped CommonJS module. No filesystem, network or real vault is exposed to it.
async function start({mobile = false, files = [], initial = null, mounted = true, cached} = {}) {
  const noop = () => {};
  const host = new EventTarget();
  Object.assign(host,{document:new EventTarget(),setInterval:noop,setTimeout:noop});
  const module = {};
  const notices = [];
  const disk = { data: structuredClone(initial), writes: 0 };
  let createView;
  let frame;
  const app = {
    appId: 'demo',
    vault: {
      on: noop,
      getName: () => 'Demo',
      getMarkdownFiles: () => files.filter(f=>f.extension==='md'),
      getAllLoadedFiles: () => files.slice(),
      getFileByPath: path => files.find(f => f.path === path),
      cachedRead: async file => file.text,
      adapter: {
        exists: async path => path.endsWith('/manifest.json') ? mounted : disk.data !== null,
        read: async path => {
          assert.equal(path,'config/plugins/zackie-workbench/data.json');
          if(disk.data===null) throw Error('File unavailable');
          return JSON.stringify(disk.data);
        }
      }
    },
    metadataCache: {
      on: noop, resolvedLinks: {},
      getFileCache: file => ({tags: file.tags, headings: []})
    },
    workspace: {on: noop, onLayoutReady: noop, getLeavesOfType: () => []}
  };
  const api = {
    Platform: {isMobile: mobile, isDesktopApp: !mobile},
    getAllTags: meta => meta.tags,
    addIcon: noop, removeIcon: noop,
    Notice: class {constructor(text) { notices.push(text); }},
    Plugin: class {
      app = app;
      manifest = {...manifest, dir: 'config/plugins/' + manifest.id};
      register() {}
      registerView(id, factory) { assert.equal(id,manifest.id);createView=factory; }
      registerEvent() {}
      registerInterval() {}
      registerObsidianProtocolHandler() {}
      addCommand() {}
      addRibbonIcon() {return {style:{setProperty:noop},classList:{add:noop}};}
      async loadData(){return structuredClone(cached??disk.data);}
      async saveData(data){disk.data=structuredClone(data);disk.writes++;}
    },
    ItemView: class {
      app = app;
      contentEl = {
        style:{},empty:noop,createDiv:noop,replaceChildren:child=>{frame=child;},
        ownerDocument:{createElement:tag=>{assert.equal(tag,'iframe');return {style:{},setAttribute:noop};}}
      };
    }
  };
  runInNewContext(source, {
    module, window:host, clearTimeout:noop,
    require: id => {assert.equal(id,'obsidian');return api;}
  },{filename:'main.js'});
  const plugin = new module.exports();
  await plugin.onload();
  const view = createView({});
  await view.onOpen();
  return {plugin, view, frame, disk, notices, host};
}

for (const mobile of [false, true]) {
  test('Self-contained empty vault startup on ' + (mobile ? 'mobile':'desktop'), async()=>{
    assert.equal(manifest.isDesktopOnly,false);
    const {plugin,frame,disk,notices} = await start({mobile});
    assert.deepEqual(notices,[]);
    assert.match(frame.srcdoc, /id="app"/);
    assert.match(frame.srcdoc, /\.folio-dialog/);
    assert.doesNotMatch(frame.srcdoc, /@workbench-css|<script\b/i);
    assert.equal(plugin.get('usage',false),false);
    assert.deepEqual(disk.data.personalTodos,[]);
    assert.deepEqual(disk.data.events,[]);
    assert.equal(disk.writes,1);
  });
}

test('The current vault supplies reading labels, folders and the weekly report', async()=>{
  const files = ['Journal/Draft','待读清单/Chapter','周报','Ideas'].map((name,i)=>({
    path:name+'.md',basename:name.split('/').pop(),extension:'md',
    text:'Sample note',tags:i===0?['#read-later']:[],stat:{mtime:100+i}
  }));
  const {view,notices}=await start({files});
  assert.deepEqual(notices,[]);
  // Simulate the mounted view accepting its next index without a browser DOM.
  view.ui = { updateIndex: () => true };
  await view.refresh();
  assert.equal(view.snapshot.docs.length,4);
  assert.equal(view.snapshot.docs.filter(n=>n.todo).length,2);
  assert.equal(view.snapshot.report.name,'周报');
});

test('Subfolder cards include nested files, empty folders and attachments without polluting the note index', async()=>{
  const files = ['Shelf/Index.md','Shelf/Notes/Topic/Entry.md','Shelf/Notes/Guide.PDF',
    'Shelf/Photos/Map.jpg','Shelf/Notes2/Example.md','Shelf/Notes/draft.tmp'].map((path,i)=>({
    path, basename:path.split('/').pop().split('.')[0], extension:path.split('.').pop(),
    text:'Sample note', tags:[], stat:{mtime:100+i}
  }));
  files.push({path:'Shelf/Empty',children:[]});
  const {view,notices} = await start({files,mobile:true});
  view.ui = {updateIndex: () => true};
  const cards = async()=>{
    await view.refresh();
    return Array.from(view.snapshot.subfolders,c=>[c.path,c.count]);
  };
  assert.deepEqual(await cards(),[
    ['Shelf/Empty/',0],['Shelf/Notes/',2],['Shelf/Notes2/',1],['Shelf/Photos/',1]
  ]);
  assert.equal(view.snapshot.docs.length,3);
  assert.equal(view.snapshot.subfolders[1].files.find(f=>f.asset)?.asset,'pdf');
  files.pop();
  files[3].path='Shelf/Notes/Map.jpg';
  assert.deepEqual(await cards(),[['Shelf/Notes/',3],['Shelf/Notes2/',1]]);
  assert.deepEqual(notices,[]);
});

test('An existing data file is retained and concurrent updates are not overwritten',async()=>{
  const initial={schema:1,personalTodos:[{id:'one',name:'Read'}],events:[],accent:'blue'};
  const {plugin,disk,notices}=await start({initial});
  assert.equal(disk.writes,0);
  assert.equal(plugin.get('accent'),'blue');
  plugin.record('Example.md');
  await plugin.saving;
  assert.equal(disk.data.personalTodos[0].name,'Read');
  assert.equal(disk.data.events.length,1);
  assert.ok(!('usage' in disk.data));
  disk.data.accent='rose';
  plugin.put('accent','violet');
  await plugin.saving;
  assert.equal(disk.data.accent,'rose');
  assert.equal(notices.length,1);
  assert.equal(plugin.put('pause',true),false);
});

test('Queued saves reconcile independent vault changes by task ID and visit', async()=>{
 const base={id:'base',name:'One'};
 const {plugin,disk,notices}=await start({initial:{schema:1,personalTodos:[base],events:[]}});
 const time=Date.now();
 disk.data.personalTodos.push({id:'remote',name:'Two'});
 disk.data.events.push({path:'Remote.md',time:time-2000});
 const pending=plugin.onExternalSettingsChange();
 plugin.put('personalTodos',[{id:'local',name:'Three'}]);
 plugin.record('Local.md');
 plugin.put('accent','violet');
 await pending;
 await plugin.saving;
 assert.deepEqual(disk.data.personalTodos.map(t=>t.id).sort(),['local','remote']);
 assert.deepEqual(disk.data.events.map(e=>e.path),['Local.md','Remote.md']);
 assert.equal(plugin.shared.accent,'violet');
 assert.deepEqual(notices,[]);
 disk.data.personalTodos[0].name='Updated';
 await plugin.onExternalSettingsChange();
 assert.equal(plugin.shared.personalTodos[0].name,'Updated');
});

test('A concurrent edit to the same task stops the write', async()=>{
 const {plugin,disk,notices}=await start({initial:{schema:1,personalTodos:[{id:'a',name:'Old'}],events:[]}});
 disk.data.personalTodos[0].name='Theirs';
 plugin.put('personalTodos',[{id:'a',name:'Mine'}]);
 await plugin.saving;
 assert.equal(disk.data.personalTodos[0].name,'Theirs');
 assert.equal(plugin.blocked,true);
 assert.equal(notices.length,1);
});

test('Only numeric usage aggregates travel with the vault, device permissions stay local', async()=>{
 const {plugin,disk}=await start();
 assert.equal(plugin.target(),'');
 const window={window_minutes:300,resets_at:12345,used_percent:8};
 const latest=Date.now();
 plugin.put('usageSummary',{latest,days:{'2026-01-01':42,unknown:4},source:'private',
  limits:{primary:{...window,extra:'private'},other:'private'}});
 await plugin.saving;
 assert.deepEqual(disk.data.usageSummary,{latest,days:{'2026-01-01':42},limits:{primary:window}});
 assert.ok(!('shareSummary' in disk.data)&&!('gitTarget' in disk.data));
});

const snapshot = count => ({
  schema: 1,
  personalTodos: Array.from({length: count}, (_, i) => ({id:'t'+i, name:'Task '+i})),
  events: []
});

test('Mobile reads the actual mirrored file at launch and on resume, even with a stale plugin cache', async()=>{
  const {plugin, disk, host, notices} = await start({mobile:true, initial:snapshot(5), cached:snapshot(3)});
  assert.equal(plugin.shared.personalTodos.length,5);
  assert.equal(plugin.dataFile(),'config/plugins/zackie-workbench/data.json');
  let restored=0;
  plugin.app.workspace.getLeavesOfType=()=>[{view:{ui:{restore(){restored++}}}}];
  disk.data.personalTodos[4].name='Revised';
  host.document.dispatchEvent(new Event('resume'));
  await plugin.saving;
  assert.equal(plugin.shared.personalTodos[4].name,'Revised');
  disk.data=snapshot(3);
  host.dispatchEvent(new Event('focus'));
  await plugin.saving;
  assert.equal(plugin.shared.personalTodos.length,3);
  disk.data=snapshot(5);
  host.document.dispatchEvent(new Event('visibilitychange'));
  await plugin.saving;
  assert.equal(plugin.shared.personalTodos.length,5);
  assert.equal(restored,3);
  assert.equal(disk.writes,0);
  assert.deepEqual(notices,[]);
});

test('A directory switch or incomplete mirror never reseeds or overwrites the file',async()=>{
  const {plugin,disk,host}=await start({mobile:true,initial:snapshot(3)});
  disk.data=null;
  host.dispatchEvent(new Event('pageshow'));
  await plugin.saving;
  assert.equal(plugin.readUnavailable,true);
  assert.equal(plugin.shared.personalTodos.length,3);
  assert.equal(plugin.put('personalTodos',[]),false);
  disk.data={schema:1};
  await plugin.onExternalSettingsChange();
  assert.equal(plugin.readUnavailable,true);
  disk.data=snapshot(5);
  await plugin.onExternalSettingsChange();
  assert.equal(plugin.readUnavailable,false);
  assert.equal(plugin.shared.personalTodos.length,5);
  assert.equal(disk.writes,0);
});

test('Mobile cold start during a missing mount recovers on the next check', async()=>{
  const {plugin,disk}=await start({mobile:true,mounted:false,cached:snapshot(3)});
  assert.equal(plugin.readUnavailable,true);
  assert.equal(disk.writes,0);
  disk.data=snapshot(5);
  await plugin.onExternalSettingsChange();
  assert.equal(plugin.shared.personalTodos.length,5);
  assert.equal(disk.writes,0);
});

test('Mobile write guard reads the replaced file before recording a visit', async()=>{
  const {plugin,disk}=await start({mobile:true,initial:snapshot(3),cached:snapshot(3)});
  disk.data=snapshot(5);
  plugin.record('Notes.md');
  await plugin.saving;
  assert.equal(disk.data.personalTodos.length,5);
  assert.equal(plugin.shared.personalTodos.length,5);
  assert.equal(disk.data.events.length,1);
  disk.data.personalTodos[0].name='Remote edit';
  const local=snapshot(5);
  local.personalTodos[0].name='Phone edit';
  plugin.put('personalTodos',local.personalTodos);
  await plugin.saving;
  await plugin.onExternalSettingsChange();
  assert.equal(plugin.blocked,true);
  assert.equal(disk.data.personalTodos[0].name,'Remote edit');
});

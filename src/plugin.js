'use strict';

// The release build includes this template and its scoped CSS in the plugin.
const VIEW_HTML = require('./view.html');

const { Plugin, ItemView, addIcon, removeIcon, getIcon, getAllTags, Notice, Platform } = require('obsidian');
const mobile = Platform.isMobile || !Platform.isDesktopApp;
const VIEW = 'zackie-workbench';
const CRYSTAL = 'zackie-crystal';
const facets =
  '<path d="M60 5 29 27 22 44 9 61 22 86 58 95 89 75 79 50 83 34 68 7Q65 2 60 5Z M29 27 51 31 68 7 M51 31 40 59 58 95 M40 59 9 61 M51 31 79 50 67 66 58 95"/>';
const isoDay = (d) =>
  [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join(
    '-',
  );
const parseDate = (x) => {
  const m = x?.match(/^(\d{4}-\d{2}-\d{2})/);
  if (!m || !Number.isFinite(Date.parse(m[1])) || new Date(m[1]).toISOString().slice(0, 10) !== m[1])
    return null;
  return m[1];
};

function routesOf(text) {
  return text
    .split(/^## /m)
    .slice(1)
    .map((chunk) => {
      const steps = [...chunk.matchAll(/^\|\s*\d+[.、]\s*([^|]+)\|(.+)\|([^|]+)\|\s*$/gm)].map((m) => ({
        name: m[1].trim(),
        links: m[2].trim(),
        question: m[3].trim(),
      }));
      const field = (s) =>
        chunk
          .split('**' + s + '：')[1]
          ?.split('\n')[0]
          .replaceAll('**', '')
          .trim() || '';
      return {
        title: chunk.split('\n')[0].trim(),
        steps,
        question: field('要解决的问题'),
        work: field('联系工作'),
        result: field('读后留下什么'),
      };
    })
    .filter((r) => r.steps.length)
    .sort((a, b) => Number(b.title.includes('负责人')) - Number(a.title.includes('负责人')));
}
// Second-level folders are independent entries in the deck. Keep attachments out
// of the Markdown index and do not read binary content while building the deck.
const deckAsset = (ext) => /^(pdf|png|jpe?g|gif|webp)$/i.test(ext);
function subfolderCards(vault, docs) {
  const groups = new Map();
  function group(path, isFolder = false) {
    const [parent, name, file] = path.split('/', 3);
    if (!parent || !name || (!isFolder && !file) || parent.startsWith('.') || name.startsWith('.')) return;
    const key = parent + '/' + name + '/';
    if (!groups.has(key)) groups.set(key, { name, parent, path: key, files: [], unit: '篇' });
    return groups.get(key);
  }
  for (const d of docs) group(d.path)?.files.push(d);
  for (const f of vault.getAllLoadedFiles?.() ?? vault.getFiles?.() ?? []) {
    if (Array.isArray(f.children)) {
      group(f.path, true);
      continue;
    }
    if (!deckAsset(f.extension)) continue;
    const card = group(f.path);
    if (!card) continue;
    card.unit = '项';
    card.files.push({
      name: f.path.split('/').pop(),
      path: f.path,
      dir: f.path.slice(0, f.path.lastIndexOf('/')),
      asset: f.extension.toLowerCase(),
      mtime: f.stat.mtime,
    });
  }
  const cards = [...groups.values()];
  for (const card of cards) card.count = card.files.length;
  return cards.sort((a, b) => a.path.localeCompare(b.path, 'zh', { numeric: true }));
}

async function collect(app) {
  const { vault, metadataCache: cache } = app;
  const docs = vault
    .getMarkdownFiles()
    .sort((a, b) => b.stat.mtime - a.stat.mtime || a.path.localeCompare(b.path, 'zh'))
    .map((file, id) => {
      const meta = cache.getFileCache(file),
        tags = meta ? (getAllTags(meta) || []).map((t) => t.replace(/^#/, '')) : [];
      const path = file.path,
        parts = path.split('/');
      const hasReadingLabel = (t) => /^(待读|稍后读|待阅读|read-later|toread|to-read|状态\/待读)$/i.test(t);
      const todo =
        tags.some(hasReadingLabel) ||
        parts.slice(0, -1).some((n) => /^(待读|待读清单|稍后读|read[- ]later|to[- ]?read)$/i.test(n));
      const category =
        (todo &&
          tags
            .find((t) => !hasReadingLabel(t))
            ?.split('/')
            .pop()) ||
        parts.at(-2) ||
        '根目录';
      return {
        id,
        name: file.basename,
        path,
        dir: parts.slice(0, -1).join('/'),
        tags,
        mtime: file.stat.mtime,
        category,
        todo,
        outline: (meta?.headings || [])
          .filter((h) => h.level === 2)
          .slice(0, 4)
          .map((h) => h.heading)
          .join(' · '),
        links: [],
        back: [],
      };
    });
  const byPath = new Map(docs.map((d) => [d.path, d]));
  for (const d of docs)
    for (const p of Object.keys(cache.resolvedLinks[d.path] || {})) {
      const other = byPath.get(p);
      if (other && d !== other) {
        d.links.push(other.id);
        other.back.push(d.id);
      }
    }
  function resolve(id, path) {
    const from = docs[id];
    if (!from) return;
    if (!path) return from;
    return (
      byPath.get(path) ||
      byPath.get(path + '.md') ||
      byPath.get(cache.getFirstLinkpathDest(path, from.path)?.path)
    );
  }
  async function read(id) {
    const d = docs[id],
      f = d && vault.getFileByPath(d.path);
    if (!f || f.extension !== 'md') throw Error('笔记已移动，请刷新索引');
    return vault.cachedRead(f);
  }
  const data = {
    docs,
    byPath,
    resolve,
    read,
    reviews: [],
    routes: [],
    subfolders: subfolderCards(vault, docs),
  };
  // Optional template-based views only appear when the vault supplies the relevant notes.
  data.report = docs.find((d) => d.name === '周报' || d.tags.includes('周报'));
  data.map = docs.find((d) => d.name === '阅读路线' || d.name === '知识地图');
  data.review = docs.find((d) => d.name === '待核实问题' || d.name === '决策待核');
  if (data.map) data.routes = routesOf(await read(data.map.id).catch(() => ''));
  if (data.review) {
    const txt =
      (await read(data.review.id).catch(() => '')).split(/^## 待核实问题/m)[1]?.split(/^## /m)[0] || '';
    data.reviews = [...txt.matchAll(/^### (U\d+ · .+)\s*\*\*(P\d)\s+(.+?)\*\*/gm)].map((m) => ({
      heading: m[1].trim(),
      level: m[2],
      title: m[3],
    }));
  }
  for (const d of docs.filter((d) => d.todo)) {
    const md = await read(d.id).catch(() => '');
    d.description = md
      .replace(/^---\r?\n[\s\S]*?\n---\r?\n/, '')
      .split('\n')
      .map((x) => x.trim())
      .filter((x) => x.length > 10 && !/^(#|!\[|https?|---|>\s*来源|原文链接|\|)/.test(x))
      .join(' ')
      .replace(/[*`>]/g, '')
      .replace(/^一句话总结[：: ]*/, '')
      .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
      .slice(0, 154);
  }
  return data;
}

// Only aggregate local token_count events. Never deserialize other session records.
const usageFiles = new Map();
async function meterData() {
  if (mobile) return { days: {} };
  const fs = require('fs'),
    path = require('path'),
    root = path.join(require('os').homedir(), '.codex', 'sessions');
  const days = {},
    cutoff = Date.now() - 183 * 86400000;
  let latest = 0,
    limits = null,
    partial = false;
  async function scan(folder, depth = 0) {
    const entries = await fs.promises.readdir(folder, { withFileTypes: true });
    for (const f of entries) {
      const p = path.join(folder, f.name);
      if (f.isDirectory() && depth < 3 && /^\d{2,4}$/.test(f.name)) {
        await scan(p, depth + 1);
        continue;
      }
      if (!f.isFile() || !/^rollout-.*\.jsonl$/.test(f.name)) continue;
      try {
        const stat = await fs.promises.stat(p);
        if (stat.mtimeMs < cutoff) continue;
        let entry = usageFiles.get(p);
        if (!entry || entry.size > stat.size || (entry.mtime !== stat.mtimeMs && entry.size === stat.size))
          entry = { days: {}, total: 0, time: 0, size: 0 };
        if (entry.size < stat.size) {
          entry = { ...entry, days: { ...entry.days } };
          let pending = Buffer.alloc(0),
            discard = false,
            read = entry.size;
          for await (const buf of fs.createReadStream(p, {
            start: entry.size,
            end: stat.size - 1,
            highWaterMark: 256 * 1024,
          })) {
            let start = 0;
            while (start < buf.length) {
              const end = buf.indexOf(10, start),
                part = buf.subarray(start, end < 0 ? buf.length : end);
              if (!discard && pending.length + part.length <= 32768)
                pending = pending.length ? Buffer.concat([pending, part]) : part;
              else discard = true;
              if (end < 0) break;
              if (
                !discard &&
                pending
                  .subarray(0, 155)
                  .toString()
                  .includes('"type":"event_msg","payload":{"type":"token_count"')
              ) {
                try {
                  const { timestamp, payload } = JSON.parse(pending.toString());
                  const n = payload.info?.total_token_usage?.total_tokens,
                    time = Date.parse(timestamp);
                  if (Number.isFinite(n) && n > entry.total && time) {
                    const day = isoDay(new Date(time));
                    entry.days[day] = (entry.days[day] || 0) + n - entry.total;
                    entry.total = n;
                  }
                  const lim = payload.rate_limits;
                  if (lim?.limit_id === 'codex' && lim.primary && time > entry.time) {
                    entry.time = time;
                    entry.limits = { primary: lim.primary, secondary: lim.secondary, plan: lim.plan_type };
                  }
                } catch {
                  partial = true;
                }
              }
              pending = Buffer.alloc(0);
              discard = false;
              start = end + 1;
              entry.size = read + start;
            }
            read += buf.length;
          }
          entry.mtime = stat.mtimeMs;
          usageFiles.set(p, entry);
        }
        for (const [day, n] of Object.entries(entry.days)) days[day] = (days[day] || 0) + n;
        if (entry.time > latest) {
          latest = entry.time;
          limits = entry.limits;
        }
      } catch {
        partial = true;
      }
    }
  }
  try {
    await scan(root);
  } catch {
    partial = true;
  }
  return { days, limits, latest, partial };
}
const ICONS = {
  grid: 'layout-grid',
  home: 'house',
  gear: 'settings',
  down: 'chevron-down',
  right: 'chevron-right',
  left: 'chevron-left',
  files: 'files',
  more: 'ellipsis',
  status: 'circle-dot',
  pulse: 'activity',
  clip: 'clipboard-list',
  alert: 'circle-alert',
  filter: 'list-filter',
  sort: 'arrow-down-wide-narrow',
  external: 'expand',
  panel: 'panel-left',
  graph: 'network',
  refresh: 'refresh-cw',
  target: 'focus',
  box: 'vault',
  up: 'arrow-up',
  fall: 'arrow-down',
  review: 'list-checks',
  book: 'book-open',
  map: 'map',
  decision: 'waypoints',
  science: 'flask-conical',
  layers: 'layers-3',
  file: 'file-text',
};
const iconMarkup = (name) => {
  const el = getIcon(ICONS[name] || name) || getIcon('circle');
  el.classList.add('ico');
  el.setAttribute('aria-hidden', 'true');
  return el.outerHTML;
};
class Desk extends ItemView {
  constructor(leaf, plugin) {
    super(leaf);
    this.plugin = plugin;
    this.navigation = true;
  }
  getViewType() {
    return VIEW;
  }
  getDisplayText() {
    return 'Zackie 工作台';
  }
  getIcon() {
    return CRYSTAL;
  }
  setSurface(light) {
    this.contentEl.style.backgroundColor = light ? '#f4f5f7' : '#09090b';
    if (this.frame) this.frame.style.backgroundColor = this.contentEl.style.backgroundColor;
  }
  async onOpen() {
    this.contentEl.empty();
    Object.assign(this.contentEl.style, {
      padding: '0',
      overflow: 'hidden',
      position: 'relative',
      isolation: 'isolate',
    });
    this.setSurface(this.plugin.get('light', false));
    this.contentEl.createDiv({
      text: '正在读取工作台索引…',
      attr: { style: 'padding:24px;color:var(--text-muted)' },
    });
    await this.refresh();
  }
  async refresh(manual = true) {
    const seq = (this.seq = (this.seq || 0) + 1);
    try {
      if (this.ui) {
        const next = await collect(this.app);
        if (seq === this.seq && this.ui.updateIndex(next, manual)) this.snapshot = next;
        return;
      }
      const data = await collect(this.app);
      const html = VIEW_HTML;
      if (seq !== this.seq) return;
      const f = this.contentEl.ownerDocument.createElement('iframe');
      f.title = 'Zackie 只读工作台';
      f.setAttribute('sandbox', 'allow-same-origin');
      f.style.cssText = 'display:block;width:100%;height:100%;border:none;';
      f.style.backgroundColor = this.contentEl.style.backgroundColor;
      f.onload = () => {
        if (seq !== this.seq || !f.contentDocument?.getElementById('app')) return;
        try {
          this.ui = mount(f.contentWindow, f.contentDocument, data, this.plugin, this);
          this.snapshot = data;
        } catch (err) {
          console.error(VIEW, err);
          new Notice('工作台界面加载失败');
        }
      };
      const light = this.plugin.get('light', false);
      f.srcdoc = light
        ? html
            .replace('<html lang="zh-CN">', '<html lang="zh-CN" class="light">')
            .replace('name="color-scheme" content="dark"', 'name="color-scheme" content="light"')
        : html;
      this.frame = f;
      this.contentEl.replaceChildren(f);
    } catch (error) {
      console.error(VIEW, error);
      new Notice('工作台读取失败，请用命令「刷新工作台」重试');
    }
  }
  async onClose() {
    this.seq++;
    this.ui?.destroy();
    this.ui = this.frame = this.snapshot = null;
    this.contentEl.empty();
  }
}
// Only these fields travel with the vault. The Codex switch, session logs
// and any other machine-local values are deliberately outside this file.
// Each preset pairs the crystal's hue with an ink for each surface.
// Only the ID is stored. Never interpolate a user-supplied CSS value.
const accents = {
  emerald: ['翡翠', 159, '#10b981', '#006c4a', '#62e3b4'],
  teal: ['青瓷', 184, '#0ea3ac', '#00696e', '#60dbe5'],
  blue: ['海蓝', 213, '#3789f6', '#165db0', '#80bbff'],
  indigo: ['靛青', 235, '#6675ee', '#424eb5', '#a5b1ff'],
  violet: ['紫晶', 266, '#995cea', '#7041b8', '#c6a5ff'],
  rose: ['蔷薇', 336, '#df5590', '#a82c65', '#ff9ac4'],
  coral: ['珊瑚', 12, '#ef7053', '#ac4027', '#ff9e86'],
  amber: ['琥珀', 37, '#db951e', '#8a5400', '#f9c368'],
};
const initialLists = [
  { id: 'inbox', name: '我的待办', mark: 0 },
  { id: 'team', name: '团队协作', mark: 1 },
  { id: 'projects', name: '项目跟进', mark: 2 },
];
function readLists(value) {
  if (value === undefined) value = initialLists;
  if (!Array.isArray(value) || !value.length) throw Error('Invalid task lists');
  const ids = new Set();
  return value.map((list) => {
    if (
      !list ||
      typeof list.id !== 'string' ||
      !/^[a-z0-9-]{1,80}$/i.test(list.id) ||
      ids.has(list.id) ||
      typeof list.name !== 'string' ||
      !list.name.trim() ||
      list.name.length > 50
    )
      throw Error('Invalid task list');
    ids.add(list.id);
    return { id: list.id, name: list.name.trim(), mark: [0, 1, 2, 3, 4].includes(list.mark) ? list.mark : 0 };
  });
}
function taskFields(t, fields) {
  const item = Object.fromEntries(
    fields.filter((k) => ['number', 'string', 'boolean'].includes(typeof t[k])).map((k) => [k, t[k]]),
  );
  if (typeof t.listId === 'string' && /^[a-z0-9-]{1,80}$/i.test(t.listId)) item.listId = t.listId;
  if (t.starred === true) item.starred = true;
  if (Array.isArray(t.subtasks) && t.subtasks.length) {
    item.subtasks = t.subtasks.map((sub) => {
      if (!sub || typeof sub.name !== 'string' || !sub.name.trim()) throw Error('Invalid subtask');
      return { name: sub.name, done: sub.done === true };
    });
  }
  return item;
}
function safeProfileImage(src) {
  return typeof src === 'string' &&
    src.length <= 640000 &&
    /^data:image\/(?:webp|png);base64,[A-Za-z0-9+/]+={0,2}$/.test(src)
    ? src
    : '';
}

const taskFieldsByOrder = {
  default: '优先级',
  created: '创建时间',
  start: '开始日期',
  due: '截止日期',
  finished: '完成时间',
};
const taskOrders = new Set(Object.keys(taskFieldsByOrder).flatMap((key) => [key, key + '-reverse']));
function taskOrder(order) {
  const key = order.split('-')[0];
  const recentFirst = key === 'created' || key === 'finished';
  const descending = recentFirst !== order.endsWith('-reverse');
  const labels = key === 'default' ? ['P0 优先', 'P2 优先'] : ['从早到晚', '从晚到早'];
  return { key, descending, labels };
}

// Sort a view, never the underlying manual order. Missing dates stay at the end in either direction.
function orderedTasks(items, order, openFirst = false) {
  if (order === 'manual') return items;
  if (order === 'star') return items.slice().sort((a, b) => Number(!!b.starred) - Number(!!a.starred));
  const { key, descending } = taskOrder(order);
  function value(t) {
    if (key === 'default') return t.priority;
    if (key === 'start' || key === 'due') return t[key] || null;
    if (key === 'finished' && !t.done) return null;
    const time = Number(t[key]);
    return Number.isFinite(time) && time > 0 ? time : null;
  }
  return items.slice().sort((a, b) => {
    if (openFirst && a.done !== b.done) return Number(!!a.done) - Number(!!b.done);
    const x = value(a), y = value(b);
    if (x === null || y === null) return Number(x === null) - Number(y === null);
    if (x !== y) return (x < y ? -1 : 1) * (descending ? -1 : 1);
    if (key === 'default') return (a.due || '9999-99-99').localeCompare(b.due || '9999-99-99');
    return 0;
  });
}

function subtaskProgress(task) {
  const children = task.subtasks;
  if (!children?.length) return null;
  const done = children.filter((child) => child.done).length;
  const total = children.length;
  return { done, total, label: '子任务已完成 ' + done + ' / ' + total };
}


const defaults = {
  listOrder: 'manual',
  technicalFolder: '',
  profileImage: '',
  todoLists: initialLists,
  schema: 1,
  accent: 'emerald',
  personalTodos: [],
  events: [],
  light: false,
  wide: false,
  compact: false,
  pause: false,
  todoOrder: 'default',
  heatMode: 0,
  durationDays: 30,
  showUsed: false,
  usageSummary: null,
};
function workbenchData(input) {
  if (!input || input.schema !== 1 || !Array.isArray(input.personalTodos) || !Array.isArray(input.events))
    throw Error('Invalid workbench data');
  const s = { ...defaults };
  s.todoLists = readLists(input.todoLists);
  if (typeof input.technicalFolder === 'string' && !input.technicalFolder.includes('/'))
    s.technicalFolder = input.technicalFolder;
  s.profileImage = safeProfileImage(input.profileImage);
  if (typeof input.accent === 'string' && Object.hasOwn(accents, input.accent)) s.accent = input.accent;
  for (const k of ['light', 'wide', 'compact', 'pause']) {
    if (typeof input[k] === 'boolean') s[k] = input[k];
  }
  if (taskOrders.has(input.todoOrder)) s.todoOrder = input.todoOrder;
  if (taskOrders.has(input.listOrder) || input.listOrder === 'star') s.listOrder = input.listOrder;
  if ([1, 7, 30].includes(input.durationDays)) s.durationDays = input.durationDays;
  if ([0, 1, 2].includes(input.heatMode)) s.heatMode = input.heatMode;
  s.showUsed = input.showUsed === true;
  s.usageSummary = cleanSummary(input.usageSummary);
  const fields = [
    'id',
    'created',
    'done',
    'status',
    'finished',
    'name',
    'assignee',
    'priority',
    'start',
    'due',
    'note',
    'important',
    'previous',
  ];
  s.personalTodos = input.personalTodos.map((t) => {
    if (!t || typeof t.name !== 'string' || typeof t.id !== 'string' || !/^[a-z0-9-]+$/i.test(t.id))
      throw Error('Invalid todo');
    return taskFields(t, fields);
  });
  if (new Set(s.personalTodos.map((t) => t.id)).size !== s.personalTodos.length)
    throw Error('Duplicate todo id');
  s.events = input.events
    .filter(
      (e) =>
        typeof e?.path === 'string' &&
        e.path.endsWith('.md') &&
        !/^(?:\/|[a-z]+:|\\)/i.test(e.path) &&
        !e.path.split('/').includes('..') &&
        Number.isFinite(e.time),
    )
    .slice(0, 5000)
    .map(({ path, time }) => ({ path, time }));
  return s;
}

// Incoming vault changes may arrive between a click and its queued save.
// Keep independent edits, including deletions. Never guess which conflicting edit wins.
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
function mergeData(base, local, remote) {
  const choose = (a, b, c) => {
    if (same(a, b)) return c;
    if (same(a, c) || same(b, c)) return b;
    throw Error('Concurrent edit');
  };
  const merged = {};
  for (const key of Object.keys(defaults)) {
    if (key === 'personalTodos') {
      const [a, b, c] = [base, local, remote].map((s) => new Map(s.personalTodos.map((t) => [t.id, t])));
      merged[key] = [...new Set([...b.keys(), ...c.keys()])]
        .map((id) => choose(a.get(id), b.get(id), c.get(id)))
        .filter(Boolean);
    } else if (key === 'events' && !same(base.events, local.events) && !same(base.events, remote.events)) {
      const visits = new Map([...local.events, ...remote.events].map((e) => [JSON.stringify(e), e]));
      merged.events = [...visits.values()]
        .filter((e) => Date.now() - e.time < 183 * 86400000)
        .sort((a, b) => b.time - a.time)
        .slice(0, 5000);
    } else if (key === 'usageSummary') {
      merged[key] = newerSummary(local[key], remote[key]);
    } else merged[key] = choose(base[key], local[key], remote[key]);
  }
  return workbenchData(merged);
}

// Only numeric totals and reset windows can cross the device boundary.
function cleanSummary(value) {
  if (!Number.isSafeInteger(value?.latest) || value.latest <= 0 || !value.days) return null;
  const days = {},
    limits = {};
  for (const [day, n] of Object.entries(value.days).sort().slice(-183)) {
    if (/^\d{4}-\d\d-\d\d$/.test(day) && Number.isSafeInteger(n) && n >= 0) days[day] = n;
  }
  for (const key of ['primary', 'secondary']) {
    const l = value.limits?.[key];
    if (!l) continue;
    const { used_percent, window_minutes, resets_at } = l;
    if ([used_percent, window_minutes, resets_at].every(Number.isFinite))
      limits[key] = { used_percent, window_minutes, resets_at };
  }
  return { latest: value.latest, days, limits };
}
function newerSummary(a, b) {
  if (!a || !b) return a || b || null;
  const [old, current] = a.latest > b.latest ? [b, a] : [a, b];
  return cleanSummary({ ...current, days: { ...old.days, ...current.days } });
}

const DEFAULT_TARGET = '';
function githubTarget(url, branch) {
  const m =
    /^(?:git@github\.com:|https:\/\/github\.com\/|ssh:\/\/git@github\.com\/)([\w.-]+\/[\w.-]+?)(?:\.git)?$/i.exec(
      url,
    );
  if (!m || m[1].toLowerCase() === 'zackie-d/obsidian-extend-zackie-hub') return '';
  return m[1].toLowerCase() + '@' + branch;
}
function gitCheck(ok, message = '请检查 Git 仓库和上游分支') {
  if (!ok) throw new SyncWarning(message);
}
class SyncWarning extends Error {}
async function vaultTarget(git, file) {
  // Bind to the tracked workbench data, branch and destination. Re-check on every run.
  gitCheck(/^[\w.-]+\/plugins\/zackie-workbench\/data\.json$/.test(file) && !file.startsWith('..'));
  gitCheck(!(await git('rev-parse', '--show-prefix')));
  const branch = await git('branch', '--show-current');
  gitCheck(/^[a-zA-Z0-9_][\w./-]*$/.test(branch));
  const remote = await git('config', '--get', 'branch.' + branch + '.remote');
  gitCheck(/^[\w][\w.-]*$/.test(remote));
  const ref = 'refs/heads/' + branch;
  gitCheck((await git('config', '--get', 'branch.' + branch + '.merge')) === ref);
  const url = await git('remote', 'get-url', '--all', remote);
  const target = githubTarget(url, branch);
  gitCheck(
    target && (await git('remote', 'get-url', '--push', '--all', remote)) === url,
    '请检查知识库 GitHub 地址',
  );
  gitCheck((await git('ls-files', '--', file)) === file, '请先在私有知识库中跟踪 data.json');
  return { target, remote, ref };
}

async function syncFile(git, file, expected, active, prepare = () => {}, validatePlan = () => {}, validateMaps = () => {}) {
  const { target, remote, ref } = await vaultTarget(git, file);
  gitCheck(target === expected, '仓库或分支已变更，请重新确认同步目标');
  const pending = '请先用 Git 完成知识库同步';
  const plan = file.slice(0, -'data.json'.length) + 'planning.json';
  const maps = file.slice(0, -'data.json'.length) + 'mindmaps.json';
  const files = [file];
  // Never start tracking a private file on the user's behalf.
  if ((await git('ls-files', '--', plan)) === plan) files.push(plan);
  if ((await git('ls-files', '--', maps)) === maps) files.push(maps);
  const onlyData = (paths) => paths.split('\n').every((p) => !p || files.includes(p));
  const safeTree = async () => {
    gitCheck(active(), '本机同步已暂停');
    gitCheck(!(await git('ls-files', '--unmerged')), '请先处理 Git 冲突');
    gitCheck(
      !(await git('diff', '--cached', '--name-only', '--', ...files)),
      '工作台数据已暂存，请先完成提交',
    );
    gitCheck(
      await git('ls-files', '--stage', '--', ...files).then((s) => {
        const rows = s.split('\n');
        return rows.length === files.length && rows.every((line) => line.startsWith('100644 '));
      }),
      '请检查数据文件类型',
    );
  };
  await safeTree();
  const tip = async () => (await git('ls-remote', '--exit-code', '--heads', remote, ref)).split(/\s/)[0];
  const upstream = await tip();
  gitCheck(/^[a-f0-9]{40,64}$/.test(upstream));
  const head = () => git('rev-parse', 'HEAD');
  const start = await head();
  const dirty = async () => !!(await git('diff', '--name-only', '--', ...files));
  const checkCommit = async (id) => {
    for (const path of files) {
      gitCheck((await git('ls-tree', id, '--', path)).startsWith('100644 '), pending);
      const obj = JSON.parse(await git('show', id + ':' + path));
      if (path === file) workbenchData(obj);
      else if (path === plan) planningData(obj);
      else mindmapData(obj);
    }
  };
  if (start !== upstream) {
    await git('fetch', '--no-tags', '--no-recurse-submodules', remote, ref);
    const counts = await git('rev-list', '--left-right', '--count', start + '...' + upstream);
    const [ahead, behind] = counts.split(/\s+/).map(Number);
    gitCheck(!(ahead && behind), pending);
    if (behind) {
      gitCheck(onlyData(await git('diff', '--no-renames', '--name-only', start, upstream)), pending);
      gitCheck(!(await dirty()), '两端都改过工作台，请先用 Git 合并');
      await checkCommit(upstream);
      await safeTree();
      gitCheck((await head()) === start, pending);
      await git('merge', '--ff-only', '--no-edit', '--no-autostash', upstream);
      return;
    }
  }
  // A push must never publish other pending commits, even if a retry is needed.
  const ensureScoped = async (id) => {
    const span = upstream + '..' + id;
    gitCheck(!(await git('rev-list', '--merges', span)), pending);
    const changes = await git('log', '--format=', '--no-renames', '--name-only', span);
    gitCheck(changes && onlyData(changes), pending);
  };
  if (start !== upstream) await ensureScoped(start);
  await prepare();
  if (await dirty()) {
    await safeTree();
    gitCheck((await head()) === start, pending);
    gitCheck(!(await git('diff', '--name-only', '--diff-filter=D', '--', ...files)), pending);
    if (files.includes(plan)) await validatePlan();
    if (files.includes(maps)) await validateMaps();
    await git('commit', '--only', '-m', 'Sync workbench data', '--', ...files);
  }
  const next = await head();
  if (upstream !== next) {
    await ensureScoped(next);
    await checkCommit(next);
    gitCheck(active() && (await vaultTarget(git, file)).target === expected, '本机同步已暂停');
    await git('push', '--no-follow-tags', '--recurse-submodules=no', remote, next + ':' + ref);
    gitCheck((await tip()) === next, '远端有新变化，等待复核');
  }
  gitCheck(!(await dirty()), '有新修改，等待下次同步');
}

module.exports = class Workbench extends Plugin {
  async onload() {
    this.prefix = VIEW + ':shared:' + (this.app.appId || this.app.vault.getName()) + ':';
    await this.initStore();
    this.plans = new PlanningStore(this);
    this.mindmaps = new MindmapStore(this);
    this.startSync();
    addIcon(
      CRYSTAL,
      '<g stroke="currentColor" fill="none" stroke-width="6.6" stroke-linecap="round" stroke-linejoin="round">' +
        facets +
        '</g>',
    );
    this.register(() => removeIcon(CRYSTAL));
    this.registerView(VIEW, (leaf) => new Desk(leaf, this));
    const ribbon = this.addRibbonIcon(CRYSTAL, 'Zackie 工作台', () => this.open());
    ribbon.classList.add('zackie-workbench-ribbon');
    this.ribbon = ribbon;
    this.tintRibbon();
    this.addCommand({ id: 'home', name: '打开工作台', callback: () => this.open() });
    this.addCommand({
      id: 'refresh',
      name: '刷新工作台',
      callback: async () => {
        const leaf = await this.open();
        await this.onExternalSettingsChange();
        await leaf.view.refresh();
      },
    });
    this.registerObsidianProtocolHandler('zackie-mindmap', async ({ map, node }) => {
      const leaf = await this.open();
      if (!leaf || this.gone) return;
      if (leaf.view.ui) leaf.view.ui.openMindmap({ map, node });
      else leaf.view.mapRequest = { map, node };
    });
    this.registerObsidianProtocolHandler('zackie-home', () => this.open());
    const ws = this.app.workspace;
    this.app.workspace.onLayoutReady(() => {
      if (!this.gone) this.open();
    });
    this.registerEvent(
      ws.on('file-open', (f) => {
        if (f?.extension === 'md') this.record(f.path);
      }),
    );
    const invalidate = (file, oldPath) => {
      if (
        file &&
        !oldPath &&
        file.extension !== 'md' &&
        !deckAsset(file.extension) &&
        file.children === undefined
      )
        return;
      clearTimeout(this.update);
      this.update = setTimeout(() => {
        for (const l of ws.getLeavesOfType(VIEW)) l.view.ui?.stale();
      }, 1300);
    };
    for (const event of ['create', 'modify', 'delete', 'rename'])
      this.registerEvent(this.app.vault.on(event, invalidate));
    this.registerEvent(
      this.app.metadataCache.on('resolved', () => {
        if (this.incomplete) {
          this.incomplete = false;
          invalidate();
        }
      }),
    );
    this.incomplete = this.app.vault.getMarkdownFiles().some((f) => !this.app.metadataCache.getFileCache(f));
    this.registerInterval(
      window.setInterval(() => {
        for (const l of ws.getLeavesOfType(VIEW)) l.view.ui?.tick();
      }, 120000),
    );
  }

  dataFile() {
    return this.manifest.dir + '/data.json';
  }
  target() {
    if (mobile || !this.app.plugins) return '';
    try {
      return localStorage.getItem(this.prefix + 'gitTarget') ?? DEFAULT_TARGET;
    } catch {
      return '';
    }
  }
  syncLabel() {
    if (this.blocked) return '请检查数据冲突';
    if (mobile) return this.readUnavailable ? '等待数据文件' : this.shared.personalTodos.length + ' 条待办';
    if (!this.target()) return '未开启快速同步';
    return this.syncState || '等待检查';
  }
  status(message) {
    this.syncState = message;
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW)) leaf.view.ui?.syncChanged?.();
  }
  scheduleSync(delay = 20000) {
    if (this.gone || this.blocked || !this.target()) return;
    clearTimeout(this.syncTimer);
    this.status('等待同步');
    this.syncTimer = window.setTimeout(() => this.syncNow(), delay);
  }
  startSync() {
    this.addCommand({ id: 'sync-data', name: '同步工作台数据', callback: () => this.syncNow(true) });
    this.registerInterval(
      window.setInterval(() => {
        if (!this.gone && !window.document?.hidden) this.onExternalSettingsChange();
      }, 15000),
    );
    if (mobile) {
      this.watchMobileMirror();
      return;
    }
    this.registerInterval(
      window.setInterval(() => {
        if (this.target() && !this.gone && !window.document?.hidden) this.syncNow();
      }, 300000),
    );
    this.app.workspace.onLayoutReady(() => this.scheduleSync(8000));
  }
  gitClient() {
    const g = this.app.plugins?.plugins?.['obsidian-git'];
    gitCheck(g?.gitManager?.git?.raw && g.promiseQueue?.addTask, '需要桌面版 Obsidian Git');
    const git = async (...args) => (await g.gitManager.git.raw(args)).trim();
    return { g, git };
  }
  async syncNow(manual = false) {
    if (this.gone || this.syncing) return;
    clearTimeout(this.syncTimer);
    this.syncing = true;
    try {
      await this.onExternalSettingsChange();
      gitCheck(!this.blocked, '请先解决工作台数据冲突');
      gitCheck(!this.mindmaps.conflict && !this.mindmaps.unavailable, '请检查思维导图文件');
      gitCheck(!this.plans.conflict && !this.plans.unavailable, '请检查工作规划文件');
      const expected = this.target();
      if (mobile) {
        if (manual)
          new Notice(
            this.readUnavailable
              ? '数据文件不可用，请确认镜像已完成'
              : '已从知识库重读 ' + this.shared.personalTodos.length + ' 条待办',
          );
        return;
      }
      gitCheck(expected, '请先在设置中心开启快速同步');
      const { g, git } = this.gitClient();
      this.status('正在同步…');
      await new Promise((resolve, reject) =>
        g.promiseQueue.addTask(async () => {
          try {
            const active = () =>
              !this.gone &&
              !this.blocked &&
              this.target() === expected &&
              !g.localStorage?.getPausedAutomatics?.() &&
              !g.localStorage?.getConflict?.() &&
              !g.settings?.disablePush;
            gitCheck(active(), '请检查 Git 暂停、冲突或推送设置');
            await this.saving;
            await syncFile(git, this.dataFile(), expected, active, async () => {
              // A background sample must not turn a clean checkout into a pull conflict.
              if (this.pendingSummary && active()) {
                const value = newerSummary(this.get('usageSummary'), this.pendingSummary);
                this.pendingSummary = null;
                if (!same(this.get('usageSummary'), value)) this.put('usageSummary', value);
              }
              await this.saving;
            }, async () => {
              this.plans.parse(await this.app.vault.adapter.read(this.plans.path));
            }, async () => {
              this.mindmaps.parse(await this.app.vault.adapter.read(this.mindmaps.path));
            });
            resolve();
          } catch (e) {
            reject(e);
          }
        }),
      );
      await this.onExternalSettingsChange();
      gitCheck(!this.blocked, '请检查工作台数据冲突');
      this.status('已同步 · ' + new Date().toTimeString().slice(0, 5));
      this.lastWarning = '';
      if (this.pendingSummary) this.scheduleSync();
      if (manual) new Notice('工作台数据已与知识库 GitHub 核对');
    } catch (e) {
      const message = e instanceof SyncWarning ? e.message : '同步未完成，请检查 Git 连接';
      this.status(message);
      if (!this.gone && (manual || (!mobile && this.target() && this.lastWarning !== message)))
        new Notice('工作台 · ' + message, 7500);
      this.lastWarning = message;
    } finally {
      this.syncing = false;
    }
  }
  refreshViews() {
    this.tintRibbon();
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW)) leaf.view.ui?.restore();
  }

  tintRibbon() {
    this.ribbon?.style.setProperty('color', accents[this.get('accent')][2], 'important');
  }
  // A mirror can replace the entire vault directory while Android has suspended the view.
  // Reopen the file by path for every read, including the guard before a queued write.
  async readStore() {
    const adapter = this.app.vault.adapter;
    if (mobile && adapter.read) {
      const raw = await adapter.read(this.dataFile());
      return workbenchData(JSON.parse(raw.replace(/^\uFEFF/, '')));
    }
    return workbenchData(await this.loadData());
  }
  waitForMirror() {
    if (this.readUnavailable) return;
    this.readUnavailable = true;
    this.status('等待数据文件');
    new Notice('工作台数据暂时无法读取，已暂停写入。请检查镜像是否完成，文件恢复后将自动重读。', 8000);
  }
  watchMobileMirror() {
    const resume = () => {
      if (this.gone || window.document?.hidden) return;
      void this.onExternalSettingsChange();
      clearTimeout(this.mirrorRetry);
      this.mirrorRetry = window.setTimeout(() => {
        if (!this.gone && !window.document?.hidden) void this.onExternalSettingsChange();
      }, 1200);
    };
    // Android WebView may deliver only one of these when switching back from Termux.
    for (const [target, event] of [
      [window.document, 'visibilitychange'],
      [window.document, 'resume'],
      [window, 'pageshow'],
      [window, 'focus'],
    ]) {
      if (!target?.addEventListener) continue;
      target.addEventListener(event, resume);
      this.register(() => target.removeEventListener(event, resume));
    }
    this.register(() => clearTimeout(this.mirrorRetry));
  }
  async initStore() {
    this.saving = Promise.resolve();
    this.shared = { ...defaults };
    try {
      const adapter = this.app.vault.adapter;
      let exists = await adapter.exists(this.dataFile());
      if (mobile && !exists && adapter.read) {
        if (!(await adapter.exists(this.manifest.dir + '/manifest.json'))) {
          this.waitForMirror();
          return;
        }
        // The mirror may have been mounted between the two existence checks.
        exists = await adapter.exists(this.dataFile());
      }
      if (exists) {
        // A restored vault takes precedence over any old device-local snapshot.
        this.shared = await this.readStore();
      } else {
        this.shared = workbenchData(defaults);
        await this.saveData(this.shared);
      }
      this.persisted = JSON.stringify(this.shared);
    } catch {
      if (mobile) {
        this.waitForMirror();
        return;
      }
      this.blockStore('工作台数据读取或迁移失败，请检查 data.json 和 Git 合并状态后重新加载插件。');
    }
  }
  blockStore(message) {
    if (this.blocked) return;
    this.blocked = true;
    new Notice(message, 12000);
  }
  get(key, fallback) {
    if (key === 'usage' || key === 'shareSummary') {
      try {
        return JSON.parse(localStorage.getItem(this.prefix + key)) ?? fallback;
      } catch {
        return fallback;
      }
    }
    return this.shared[key] ?? fallback;
  }
  put(key, value, lists) {
    if (key === 'usage' || key === 'shareSummary') {
      if (!value) this.pendingSummary = null;
      try {
        localStorage.setItem(this.prefix + key, JSON.stringify(value));
        return true;
      } catch {
        return false;
      }
    }
    if (this.blocked || this.readUnavailable || key === 'schema' || !Object.hasOwn(defaults, key))
      return false;
    if (this.shared[key] === value && lists === undefined) return true;
    // Save a list change and its task assignments in one guarded disk write.
    const before = this.shared,
      next = workbenchData({
        ...before,
        [key]: value,
        ...(key === 'personalTodos' && lists ? { todoLists: lists } : {}),
      });
    this.shared = next;
    // Serialize writes. A pull or an unresolved Git conflict must not be
    // overwritten by an event from a tab that still has the previous state.
    this.saving = this.saving
      .then(async () => {
        if (this.blocked) return;
        const disk = await this.readStore();
        this.readUnavailable = false;
        const merged = same(before, disk) ? next : mergeData(before, next, disk);
        if (!same(merged, disk)) await this.saveData(merged);
        this.persisted = JSON.stringify(merged);
        if (this.shared === next && !same(merged, next)) {
          this.shared = merged;
          this.refreshViews();
        }
        if (key !== 'usageSummary') this.scheduleSync();
      })
      .catch(() => {
        let saved = false;
        try {
          localStorage.setItem(this.prefix + 'recovery', JSON.stringify(this.shared));
          saved = true;
        } catch {}
        this.blockStore(
          '工作台写入失败或遇到同步冲突。' +
            (saved ? '已在本机暂存修改。' : '请先备份修改。') +
            '请检查 data.json 后重新加载插件。',
        );
      });
    return true;
  }
  onExternalSettingsChange() {
    if ((!this.persisted && !this.readUnavailable) || this.blocked || this.gone) return;
    this.saving = this.saving
      .then(async () => {
        if (this.blocked || this.gone) return;
        let next;
        try {
          next = await this.readStore();
        } catch (e) {
          if (!mobile) throw e;
          // A directory rename may briefly remove the file. Keep the last good view;
          // never create empty data or clear a real write conflict during recovery.
          this.waitForMirror();
          return;
        }
        if (this.gone) return;
        // A queued local edit must reconcile with the new file before the view changes.
        if (this.persisted && JSON.stringify(this.shared) !== this.persisted) return;
        const json = JSON.stringify(next);
        if (json === this.persisted && !this.readUnavailable) return;
        this.readUnavailable = false;
        this.shared = next;
        this.persisted = json;
        this.refreshViews();
      })
      .catch(() => this.blockStore('工作台数据存在冲突，已暂停写入。请检查 data.json 后重新加载插件。'));
    if (this.plans.listeners.size) this.plans.reload();
    if (this.mindmaps.listeners.size) this.mindmaps.reload();
    return this.saving;
  }

  record(path) {
    const events = this.get('events', []),
      now = Date.now();
    if (events[0]?.path === path && now - events[0].time < 60000) return;
    if (
      this.put(
        'events',
        [{ path, time: now }, ...events.filter((e) => now - e.time < 183 * 86400000)].slice(0, 5000),
      )
    ) {
      for (const leaf of this.app.workspace.getLeavesOfType(VIEW)) leaf.view.ui?.readingChanged();
    }
  }
  async open() {
    if (this.opening) return this.opening;
    const ws = this.app.workspace;
    this.opening = (async () => {
      let leaf = ws.getLeavesOfType(VIEW)[0];
      if (!leaf) {
        const current = ws.getMostRecentLeaf();
        leaf = current?.view.getViewType() === 'empty' ? current : ws.getLeaf('tab');
        await leaf.setViewState({ type: VIEW, active: true });
      }
      await ws.revealLeaf(leaf);
      ws.setActiveLeaf(leaf, { focus: true });
      return leaf;
    })();
    try {
      return await this.opening;
    } finally {
      this.opening = null;
    }
  }
  onunload() {
    clearTimeout(this.syncTimer);
    clearTimeout(this.update);
    this.gone = true;
    usageFiles.clear();
  }
};

function mount(window, document, data, plugin, desk) {
  'use strict';
  const $ = (s) => document.querySelector(s);
  const $$ = (s) => [...document.querySelectorAll(s)];
  const escapeHTML = (v) =>
    String(v).replace(
      /[&<>"']/g,
      (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
    );
  const displayPath = (p) => p;
  const nav = [
    ['home', 'home', '工作台'],
    ['projects', 'list-checks', '待办清单'],
    ['planning', 'chart-no-axes-gantt', '工作规划'],
    ['mindmaps', 'git-fork', '思维导图'],
    ['library', 'folder', '工作文档'],
    ['technical', 'book-open-text', '技术文档'],
    ['galaxy', 'orbit', '星系视图'],
    ['inbox', 'book-open', '待读清单'],
    ['settings', 'gear', '设置中心'],
  ];
  let pageController;
  let page = 'home',
    light = false;
  document.documentElement.classList.toggle('handheld', mobile);
  if (mobile) {
    const dock = document.createElement('nav');
    dock.id = 'mobileDock';
    dock.setAttribute('aria-label', '快捷导航');
    const labels = { home: '工作台', projects: '待办', library: '文档', inbox: '待读' };
    dock.innerHTML =
      nav
        .filter(([key]) => labels[key])
        .map(([key, ic]) => `<button data-nav="${key}">${iconMarkup(ic)}<span>${labels[key]}</span></button>`)
        .join('') + `<button data-action="more-mobile">${iconMarkup('more')}<span>更多</span></button>`;
    document.body.append(dock);
    const deckCaption = document.createElement('button');
    deckCaption.id = 'deckCaption';
    deckCaption.dataset.project = '0';
    $('.stage').after(deckCaption);
  }
  let now = new Date();
  const shift = (n) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + n);
  const pad = (n) => String(n).padStart(2, '0');
  const dateKey = (d) => [d.getFullYear(), pad(d.getMonth() + 1), pad(d.getDate())].join('-');
  const short = (n) => `${shift(n).getMonth() + 1}.${pad(shift(n).getDate())}`;
  const dayName = (n) => ({ '-1': '昨天', 0: '今天', 1: '明天' })[n] || short(n);
  function renderNav() {
    if (mobile) {
      const key = page === 'map' ? 'library' : page;
      const current = $('#mobileDock [data-nav="' + key + '"]') || $('#mobileDock [data-action=more-mobile]');
      $$('#mobileDock button').forEach((b) =>
        b.setAttribute('aria-current', b === current ? 'page' : 'false'),
      );
    }
    $('#nav').innerHTML = nav
      .map(
        ([key, ic, name]) =>
          `<button class="entry ${key === page || (key === 'library' && page === 'map') ? 'active' : ''}" data-nav="${key}" title="${name}" aria-label="${name}">${icon(ic)}<span>${name}</span>${key === page || (key === 'library' && page === 'map') ? '<i class="end">' + icon('right') + '</i>' : ''}</button>`,
      )
      .join('');
  }
  const modal = $('dialog'),
    popup = $('#popup'),
    paletteButton = $('[data-action=palette]');
  function hidePopup() {
    if (popup.hidden) return;
    popup.hidden = true;
    popup.classList.remove('appearance');
    paletteButton.setAttribute('aria-expanded', 'false');
  }
  const narrow = () => mobile || matchMedia('(max-width: 1030px)').matches;
  function show(title, content, kind = '') {
    if (disposeFolio) disposeFolio();
    if (picking) cancelPick();
    hidePopup();
    modal.className = 'glass ' + kind;
    $('#dialog-title').textContent = title;
    $('#content').innerHTML = content;
    if (!modal.open) modal.showModal();
    modal.scrollTop = 0;
  }
  function toast(message) {
    $('#toast').textContent = message;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => ($('#toast').textContent = ''), 2200);
  }
  function closePanel() {
    $('#app').classList.remove('nav-open', 'detail-open');
    $('.shade').hidden = true;
  }
  function panel(name) {
    closePanel();
    $('#app').classList.add(name + '-open');
    $('.shade').hidden = false;
  }
  function menu(anchor, items, current) {
    hidePopup();
    popup.innerHTML = items
      .map(
        ([id, label]) =>
          `<button data-choice="${id}">${label}${id === current ? icon('check') : ''}</button>`,
      )
      .join('');
    popup.hidden = false;
    const box = anchor.getBoundingClientRect();
    popup.style.left = Math.max(9, Math.min(window.innerWidth - popup.offsetWidth - 9, box.left)) + 'px';
    popup.style.top =
      (box.bottom + popup.offsetHeight + 13 > window.innerHeight
        ? Math.max(9, box.top - popup.offsetHeight - 6)
        : box.bottom + 6) + 'px';
    popup.querySelector('button').focus({ preventScroll: true });
  }
  function option(attr, iconName, name, meta = '') {
    return `<button class="option" ${attr}>${icon(iconName)}<span>${escapeHTML(name)}</span><small>${meta}</small>${icon('right')}</button>`;
  }
  const toolbarBtn = (label, action, ic) =>
    `<button class="tool" data-action="${action}" aria-label="${label}">${ic ? icon(ic) : ''}${label}</button>`;

  const esc = escapeHTML,
    icon = iconMarkup,
    app = plugin.app;
  const matchMedia = window.matchMedia.bind(window),
    ResizeObserver = window.ResizeObserver;
  const host = desk.contentEl.ownerDocument.defaultView;
  const vaultName = app.vault.getName();
  function updateReport() {
    const label = data.report ? '周报' : '最近更新';
    $('[data-action=report] span').textContent = label;
    $('[data-action=report]').title = label;
  }
  updateReport();
  const requestAnimationFrame = host.requestAnimationFrame.bind(host),
    cancelAnimationFrame = host.cancelAnimationFrame.bind(host);
  const setTimeout = host.setTimeout.bind(host),
    clearTimeout = host.clearTimeout.bind(host);
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  function documentCatalog(docs, root) {
    const prefix = root ? root + '/' : '';
    const files = root == null ? [] : docs.filter((d) => d.path.startsWith(prefix));
    const counts = new Map([['', files.length]]);
    for (const file of files) {
      const parts = file.path.slice(prefix.length).split('/');
      for (let i = 1; i < parts.length; i++) {
        const key = parts.slice(0, i).join('/');
        counts.set(key, (counts.get(key) || 0) + 1);
      }
    }
    const folders = [...counts.keys()].sort((a, b) => a.localeCompare(b, 'zh', { numeric: true }));
    return { root, prefix, files, folders, counts };
  }

  function documentLibraries(docs) {
    const library = documentCatalog(docs, '');
    const roots = library.folders.filter((path) => path && !path.includes('/'));
    const preferred = plugin.get('technicalFolder', '');
    const detected = roots.find((name) =>
      /^(技术文档|技术资料|技术笔记|知识库|知识文库|knowledge([-_ ]?(hub|base))?|tech(nical)?([-_ ]?docs)?|wiki)$/i.test(name),
    );
    const technical = documentCatalog(docs, roots.includes(preferred) ? preferred : detected);
    return { library, technical, roots, preference: preferred };
  }
  function technicalPicker() {
    const current = plugin.get('technicalFolder', '');
    const { roots, technical } = libraries;
    const options = roots.map((root, i) =>
      `<option value="${i}" ${current === root ? 'selected' : ''}>${esc(root)}</option>`,
    );
    const automatic = !roots.includes(current) && technical.root ? '自动 · ' + esc(technical.root) : '自动识别';
    return `<select class="technical-picker" aria-label="技术文档根目录" title="选择技术文档根目录">
      <option value="">${automatic}</option>${options.join('')}</select>`;
  }

  function indexFor(data) {
    const { docs, routes, reviews } = data,
      pending = docs.filter((d) => d.todo);
    const libraries = documentLibraries(docs);
    const cats = [...new Set(pending.map((d) => d.category))].sort((a, b) => a.localeCompare(b, 'zh'));
    // Keep each set of subfolders beside its parent. For compact vaults, fill
    // any remaining slots with the existing smart collections.
    const projects = [];
    function add(name, path, files, kind = 'filter') {
      projects.push({ name, path, count: files.length, files, kind });
    }
    add('全部文档', '', docs, 'folder');
    const roots = new Map();
    const rootFor = (path) => {
      if (!roots.has(path)) roots.set(path, { files: [], children: [] });
      return roots.get(path);
    };
    for (const d of docs) if (d.dir) rootFor(d.dir.split('/')[0]).files.push(d);
    for (const card of data.subfolders) rootFor(card.parent).children.push(card);
    const ordered = [...roots.entries()].sort(
      ([a, x], [b, y]) => y.files.length - x.files.length || a.localeCompare(b, 'zh', { numeric: true }),
    );
    for (const [name, { files, children }] of ordered) {
      if (files.length) add(name, name + '/', files, 'folder');
      projects.push(...children);
    }
    const filters = [
      ['最近更新', (d) => d.id < 30],
      ['根目录', (d) => !d.dir],
      ['有标签', (d) => d.tags.length],
      ['有出链', (d) => d.links.length],
      ['有反链', (d) => d.back.length],
      ['独立笔记', (d) => !d.back.length && !d.links.length],
      ['未加标签', (d) => !d.tags.length],
      ['本周更新', (d) => d.mtime >= Date.now() - 7 * 86400000],
    ];
    for (const [name, test] of filters) {
      if (projects.length >= 9) break;
      add(name, '自动分类 / ' + name, docs.filter(test));
    }
    add('待读清单', '待读清单', pending, 'reading');
    return { docs, routes, reviews, pending, projects, cats, libraries };
  }
  let { docs, routes, reviews, pending, projects, cats, libraries } = indexFor(data);
  let dirty = false;

  // Personal tracking stays separate from the vault index.
  let active = libraries.library.folders.length > 1 ? 1 : 0,
    range = mobile || window.innerWidth < 1380 ? 7 : 14,
    offset = 0;
  let pause = plugin.get('pause', false) || reduced.matches,
    timer,
    toastTimer;
  const priorities = ['P0', 'P1', 'P2'],
    defaultOwner = '我';
  const states = {
    all: '全部',
    open: '未完成',
    pending: '待开始',
    doing: '进行中',
    done: '已完成',
    late: '已逾期',
    today: '今天',
    undated: '未排期',
  };
  let lastTodos = '',
    todoView = 'open',
    todoOrder = plugin.get('todoOrder', 'default'),
    boardPriority = 'all';
  const todayKey = () => dateKey(new Date());
  const validDate = (s) => (typeof s === 'string' && s.length === 10 && parseDate(s) ? s : '');
  const doneOn = (t) =>
    t.done && t.finished && Number.isFinite(+t.finished) ? dateKey(new Date(+t.finished)) : '';
  const isLate = (t) => !t.done && !!t.due && t.due < todayKey();
  const priorityOf = (t) => (priorities.includes(t.priority) ? t.priority : t.important ? 'P0' : 'P1');
  const ownerOf = (t) => String(t.assignee || '').trim() || defaultOwner;
  const readTodos = () => {
    const raw = plugin.get('personalTodos', []);
    if (!Array.isArray(raw)) return [];
    return raw
      .filter((t) => t && typeof t.name === 'string' && /^[a-z0-9-]+$/i.test(t.id))
      .map((t) => ({
        ...t,
        priority: priorityOf(t),
        assignee: ownerOf(t),
        start: validDate(t.start),
        due: validDate(t.due),
        done: !!t.done,
        status: t.done ? 'done' : t.status === 'doing' ? 'doing' : 'pending',
        note: String(t.note || ''),
      }));
  };
  const ownersOf = (items) => [...new Set([defaultOwner, ...items.map((t) => t.assignee)])];
  const ownerList = (items) =>
    ownersOf(items)
      .map((x) => `<option value="${esc(x)}"></option>`)
      .join('');
  const badge = (t) => `<span class="level ${t.priority}">${t.priority}</span>`;
  const dateLabel = (s) =>
    !s
      ? '未设置'
      : s === todayKey()
        ? '今天'
        : s === dateKey(shift(1))
          ? '明天'
          : s.slice(0, 4) === todayKey().slice(0, 4)
            ? s.slice(5).replace('-', '/')
            : s;
  const dueLabel = (t) =>
    isLate(t)
      ? '逾期 ' + -dayOffset(t.due) + ' 天'
      : t.due
        ? dateLabel(t.due)
        : doneOn(t)
          ? dateLabel(doneOn(t)) + ' 完成'
          : t.start
            ? dateLabel(t.start) + ' 开始'
            : '未排期';
  function matches(t, k) {
    if (k === 'all') return true;
    if (k === 'today') return !t.done && t.due === todayKey();
    if (k === 'late') return isLate(t);
    if (k === 'open') return !t.done;
    if (k === 'undated') return !t.done && !t.start && !t.due;
    return t.status === k;
  }
  function sortTodos(list, order) {
    // Alerts keep open tasks first. User-selected dates sort strictly.
    return orderedTasks(list, order ?? todoOrder, order === 'due' || (!order && todoOrder === 'default'));
  }
  const todoCheck = (t) =>
    `<button class="todo-toggle" role="checkbox" aria-checked="${t.done}" data-toggle="${t.id}" aria-label="${t.done ? '恢复' : '完成'} ${esc(t.name)}">${icon(t.done ? 'circle-check' : 'circle')}</button>`;
  const priorityOptions = (chosen) =>
    priorities.map((p) => `<option ${chosen === p ? 'selected' : ''}>${p}</option>`).join('');
  const stateOptions = (choices, current) =>
    choices
      .map((k) => `<option value="${k}" ${k === current ? 'selected' : ''}>${states[k]}</option>`)
      .join('');

  function updateMetrics(items) {
    const count = (k) => items.filter((t) => matches(t, k)).length;
    const all = items.length,
      finished = count('done'),
      open = count('open'),
      doing = count('doing'),
      due = count('today'),
      late = count('late');
    const urgent = items.filter((t) => matches(t, 'today') && t.priority === 'P0').length;
    const longest = items.reduce((days, t) => (isLate(t) ? Math.max(days, -dayOffset(t.due)) : days), 0);
    const percent = all ? Math.round((finished * 100) / all) : 0;
    const stat = (key, name, value, note, ic) =>
      `<div class="summary-slot ${key} ${key === 'late' && late ? 'warning' : ''}"><button class="metric-main" data-openview="${key}" aria-label="${name} ${value} 项"><span>${name}</span><strong>${value}</strong><i>${icon(ic)}</i></button>${note}</div>`;
    $('#stats').innerHTML =
      `<button class="summary-slot completion" data-openview="done" aria-label="已完成 ${finished} 项，共 ${all} 项，完成率 ${percent}%">
 <span class="progress-circle"><svg viewBox="0 0 80 80" aria-hidden="true"><circle cx="40" cy="40" r="34"/><circle cx="40" cy="40" r="34" pathLength="100" stroke-dasharray="${percent} 100"/></svg><b>${percent}%</b></span>
 <span class="completion-copy"><span>已完成</span><strong>${finished}<small> / ${all}</small></strong></span></button>` +
      stat(
        'open',
        '未完成',
        open,
        `<button class="metric-note" data-openview="doing">其中 ${doing} 项进行中${icon('right')}</button>`,
        'clip',
      ) +
      stat(
        'today',
        '今天到期',
        due,
        `<span class="metric-note">${urgent ? '含 ' + urgent + ' 项 P0' : due ? '无 P0 待办' : '今天无到期'}</span>`,
        'calendar',
      ) +
      stat(
        'late',
        '已逾期',
        late,
        `<span class="metric-note">${late ? '最长 ' + longest + ' 天' : '暂无逾期'}</span>`,
        'alert',
      );
    $('[data-action=alerts]').classList.toggle('ping', !!(late + due));
  }
  function weeklyReading(index = 0) {
    const week = Math.max(0, Math.min(25, index)),
      days = readingDays(),
      end = -7 * week;
    const list = Array.from({ length: 7 }, (_, i) => ({
      n: end - 6 + i,
      times: days[dated(end - 6 + i)] || 0,
    }));
    const total = list.reduce((acc, d) => acc + d.times, 0),
      peak = Math.max(1, ...list.map((d) => d.times));
    show(
      '阅读频率',
      `<div class="week-ctrl"><button aria-label="前七天" data-week="${week + 1}" ${week === 25 ? 'disabled' : ''}>${icon('left')}</button><span>${short(end - 6)} 至 ${short(end)}<small>共阅读 ${total} 次</small></span><button aria-label="后七天" data-week="${week - 1}" ${week === 0 ? 'disabled' : ''}>${icon('right')}</button></div>` +
        list
          .map(
            ({ n, times }) =>
              `<button class="week-row" data-datum="${n}" data-kind="read" data-value="${times}"><span>${n ? '周' + '日一二三四五六'[shift(n).getDay()] : '今天'}</span><small>${short(n)}</small><i><b style="width:${(times * 100) / peak}%"></b></i><strong>${times} 次</strong>${icon('right')}</button>`,
          )
          .join(''),
      'week-sheet',
    );
  }

  function renderTodos() {
    const all = readTodos();
    lastTodos = JSON.stringify(all);
    const list = sortTodos(
      all.filter((t) => matches(t, todoView) && (boardPriority === 'all' || t.priority === boardPriority)),
    );
    $('#myCount').textContent = list.length;
    $('#tabs').innerHTML = ['open', 'today', 'done', 'all']
      .map(
        (k) =>
          `<button data-tview="${k}" aria-pressed="${k === todoView}" class="${k === todoView ? 'active' : ''}">${states[k]}</button>`,
      )
      .join('');
    $('#priorityFilter').classList.toggle('active', boardPriority !== 'all');
    $('#priorityName').textContent = boardPriority === 'all' ? '全部优先级' : boardPriority;
    $('#sortName').textContent = taskFieldsByOrder[taskOrder(todoOrder).key];
    $('[data-action=sort]').title = orderLabel(todoOrder);
    $('#ownerSuggestions').innerHTML = ownerList(all);
    const empty =
      boardPriority !== 'all'
        ? '没有符合条件的待办'
        : todoView === 'today'
          ? '今天没有到期的待办'
          : todoView === 'done'
            ? '还没有已完成的待办'
            : all.length
              ? '待办已清空'
              : '记录第一条待办';
    $('#todoList').innerHTML =
      list
        .map(
          (t) => `<div class="todo-line ${t.done ? 'finished' : ''}">
 ${todoCheck(t)}<button class="todo-open" data-edit="${t.id}" title="${esc(t.name + ' · ' + t.assignee)}">
 <span class="todo-title">${esc(t.name)}</span>
 <span class="todo-meta">${badge(t)}<span class="responsible trunc">${icon('user-round')}${esc(t.assignee)}</span>
 <span class="due-stamp ${isLate(t) ? 'past' : ''}">${dueLabel(t)}</span></span></button>
 <button class="next-stage ${t.status}" data-stepid="${t.id}" title="${states[t.status]} · ${t.done ? '恢复待办' : t.status === 'doing' ? '标记完成' : '开始执行'}" aria-label="${states[t.status]}，切换状态">${icon(t.done ? 'rotate-ccw' : t.status === 'doing' ? 'activity' : 'play')}</button></div>`,
        )
        .join('') ||
      `<div class="todo-blank"><svg viewBox="0 0 100 100" aria-hidden="true"><defs><linearGradient id="slip" x2="1" y2="1"><stop stop-color="currentColor" stop-opacity=".33"/><stop offset="1" stop-color="currentColor" stop-opacity=".035"/></linearGradient></defs><g fill="url(#slip)" stroke="currentColor" stroke-linejoin="round"><rect x="19" y="17" width="51" height="61" rx="10" transform="rotate(-14 44 48)" opacity=".43"/><rect x="28" y="20" width="52" height="62" rx="10" transform="rotate(9 54 51)" opacity=".85"/><path d="m38 36 3 4 7-7 M54 39l15 2 M36 51l3 4 7-7 M52 54l15 2 M34 66l3 4 7-7 M50 69l11 2" fill="none" stroke-width="2.4" stroke-linecap="round"/></g></svg><strong>${empty}</strong>${boardPriority !== 'all' ? '<button class="flat" data-boardp="all">清除筛选</button>' : '<button class="flat" data-action="compose">' + icon('plus') + '新增待办</button>'}</div>`;
    $('#quickTitle').placeholder =
      todoView === 'today' ? '添加今天的待办' : mobile ? '添加待办' : '添加待办，回车保存';
    updateMetrics(all);
    timeline(all);
    if (page === 'projects') overview(true);
  }
  function saveTodos(items, lists) {
    const before = taskSnapshot();
    if (plugin.put('personalTodos', items, lists) === false) {
      const msg = '无法保存待办，请检查工作台数据文件和 Git 合并状态。';
      if ($('#todoError') && modal.open) $('#todoError').textContent = msg;
      else toast(msg);
      return false;
    }
    if (page === 'projects') rememberTasks(before);
    return true;
  }
  function setStatus(t, status) {
    if (status === 'done' && !t.done) {
      t.previous = t.status || 'pending';
      t.finished = Date.now();
    }
    if (status !== 'done') t.finished = 0;
    t.status = status;
    t.done = status === 'done';
  }
  function changeTodo(id, next = 'toggle') {
    const all = readTodos(),
      item = all.find((t) => t.id === id);
    if (!item) return;
    const status =
      next === 'toggle'
        ? item.done
          ? item.previous === 'doing'
            ? 'doing'
            : 'pending'
          : 'done'
        : next === 'step'
          ? item.done
            ? 'pending'
            : item.status === 'doing'
              ? 'done'
              : 'doing'
          : next;
    setStatus(item, status);
    if (!saveTodos(all)) return;
    renderTodos();
    taskNotice(
      status === 'done'
        ? '已完成，可在「已完成」中恢复'
        : status === 'doing'
          ? '已开始执行'
          : '已恢复到待开始',
    );
  }

  function commitTodo(id, fields, quick = false) {
    const all = readTodos(),
      existing = all.find((t) => t.id === id);
    if (id && !existing) {
      $('#todoError').textContent = '该待办已移除';
      return;
    }
    const item = existing || {
      id: Array.from(host.crypto.getRandomValues(new Uint32Array(4)), (n) => n.toString(16)).join('-'),
      created: Date.now(),
      done: false,
      status: 'pending',
    };
    const { status, ...values } = fields;
    setStatus(item, status);
    Object.assign(item, values, { important: values.priority === 'P0' });
    if (!existing) all.unshift(item);
    if (!saveTodos(all)) return;
    if (page === 'projects') {
      if (tlQuick?.id === item.listId) tlQuick = null;
      if (item.done) openCompleted.add(listFor(item).id);
      if (mode === 'star' && !item.starred) mode = 'list';
      selectedList = listFor(item).id;
    }
    if (boardPriority !== 'all' && boardPriority !== item.priority) boardPriority = 'all';
    if (!matches(item, todoView)) todoView = 'all';
    if (page === 'projects' && !inOverview(item)) {
      scope = 'all';
      overviewP = 'all';
      ownerFilter = '';
    }
    if (!existing && page === 'home') $('#quickTitle').value = '';
    if (!quick) modal.close();
    renderTodos();
    const line = $(
      page === 'projects' ? '#page [data-edit="' + item.id + '"]' : '#todoList [data-edit="' + item.id + '"]',
    )?.closest('.todo-line,.tl-task,.plan-line');
    line?.scrollIntoView({ block: 'nearest' });
    if (line && !reduced.matches)
      line.animate(
        [
          { backgroundColor: 'var(--tint)', transform: 'translateY(-4px)' },
          { backgroundColor: 'transparent', transform: 'none' },
        ],
        { duration: 420 },
      );
    if (page === 'projects') taskNotice(existing ? '待办已更新' : '待办已添加');
    else if (quick) $('#quickTitle').focus();
  }
  function quickAdd() {
    const name = $('#quickTitle').value.trim(),
      assignee = $('#quickOwner').value.trim();
    if (!name) {
      composeTodo();
      return;
    }
    if (!assignee) {
      $('#quickOwner').focus();
      toast('请填写执行人');
      return;
    }
    commitTodo(
      null,
      {
        name,
        assignee,
        priority: $('#quickPriority').value,
        due: todoView === 'today' ? todayKey() : '',
        start: '',
        note: '',
        status: 'pending',
      },
      true,
    );
  }
  $('#quickOwner').addEventListener('focus', (e) => e.target.select());
  $('#quickTitle').onkeydown = $('#quickOwner').onkeydown = (e) => {
    if (!e.isComposing && e.key === 'Enter') {
      e.preventDefault();
      quickAdd();
    }
  };
  function composeTodo(id = null, listId = '', draftTitle = '') {
    const items = readTodos(),
      t = items.find((t) => t.id === id),
      inHome = page === 'home';
    if (id && !t) return;
    const chosen =
      t?.priority || (inHome ? $('#quickPriority').value : overviewP === 'all' ? 'P1' : overviewP);
    const assignee = t?.assignee || (inHome ? $('#quickOwner').value.trim() : ownerFilter) || defaultOwner;
    const title = t?.name ?? (inHome ? $('#quickTitle').value : draftTitle);
    const due = t?.due ?? ((inHome ? todoView : scope) === 'today' ? todayKey() : '');
    const originalLists = taskLists();
    show(
      t ? '编辑待办' : '新增待办',
      `<div class="todo-editor">
 <div class="full task-title-field"><label>待办内容<input id="todoName" type="text" placeholder="接下来要做什么？" maxlength="300" value="${esc(title)}"></label>${taskStar(t)}</div>
 <label>执行人<input id="todoOwner" required list="editOwners" autocomplete="off" placeholder="输入执行人姓名" value="${esc(assignee)}" maxlength="60"></label><datalist id="editOwners">${ownerList(items)}</datalist>
 ${taskListField(t, listId)}
 <label>优先级<select id="todoPriority">${priorityOptions(chosen)}</select></label>
 <label>跟进状态<select id="todoStatus">${stateOptions(['pending', 'doing', 'done'], t?.status || 'pending')}</select></label>
 <label>开始日期<input type="date" id="todoStart" value="${t?.start || ''}"></label>
 <label>截止日期<input type="date" id="todoDue" value="${due}"></label>
 <label class="full">跟进记录<textarea id="todoNote" placeholder="记录进展、阻塞或下一步" rows="2" maxlength="12000">${esc(t?.note || '')}</textarea></label>
 ${subtaskFields(t)}
 ${doneOn(t || {}) ? `<small class="full">完成于 ${doneOn(t)}</small>` : ''}</div>
 <footer><small id="todoError" role="alert"></small>${t ? '<button class="tool" id="removeTodo">删除</button>' : ''}<span class="spacer"></span><button class="tool" data-action="close">取消</button><button id="commitTodo" class="tool solid-cta">${t ? '保存' : '添加'}</button></footer>`,
      'edit-todo',
    );
    const input = $('#todoName'),
      owner = $('#todoOwner'),
      begin = $('#todoStart'),
      end = $('#todoDue');
    $('.edit-todo .todo-editor').oninput = () => {
      $('#todoError').textContent = '';
      const remove = $('#removeTodo');
      if (remove?.dataset.armed) {
        delete remove.dataset.armed;
        remove.textContent = '删除';
      }
    };
    input.focus();
    owner.onfocus = () => owner.select();
    const warn = (s, el) => {
      $('#todoError').textContent = s;
      $('#todoError').classList.add('past');
      el.focus();
    };
    function commit() {
      if (!input.value.trim()) return warn('请填写待办内容', input);
      if (!owner.value.trim()) return warn('请填写执行人', owner);
      for (const el of [begin, end])
        if (!el.validity.valid || (el.value && !validDate(el.value))) return warn('请检查日期', el);
      if (begin.value && end.value && begin.value > end.value) return warn('截止日期不能早于开始日期', end);
      if (
        !same(originalLists, taskLists()) ||
        (t &&
          !same(
            t,
            readTodos().find((v) => v.id === id),
          ))
      )
        return warn('这条待办或清单已经更新，请重新打开', input);
      commitTodo(id, {
        ...readTaskExtra(),
        name: input.value.trim(),
        assignee: owner.value.trim(),
        priority: $('#todoPriority').value,
        status: $('#todoStatus').value,
        start: begin.value,
        due: end.value,
        note: $('#todoNote').value.trim(),
      });
    }
    $('#commitTodo').onclick = commit;
    input.onkeydown = (e) => {
      if (!e.isComposing && e.key === 'Enter') {
        e.preventDefault();
        commit();
      }
    };
    if (t)
      $('#removeTodo').onclick = (e) => {
        const b = e.currentTarget;
        if (!b.dataset.armed) {
          b.dataset.armed = '1';
          b.textContent = '确认删除';
          return;
        }
        if (
          !same(
            t,
            readTodos().find((v) => v.id === id),
          )
        )
          return warn('这条待办已经更新，请重新打开', input);
        if (saveTodos(readTodos().filter((o) => o.id !== id))) {
          modal.close();
          renderTodos();
          if (page === 'projects') taskNotice('待办已删除');
        }
      };
  }
  function alerts() {
    const items = sortTodos(
      readTodos().filter((t) => matches(t, 'today') || isLate(t)),
      'due',
    );
    show(
      '待办提醒',
      items
        .map((t) =>
          option(
            'data-edit="' + t.id + '"',
            'clock',
            t.name,
            esc(t.priority + ' · ' + t.assignee + ' · ' + dueLabel(t)),
          ),
        )
        .join('') || '<p>没有逾期或今天到期的待办。</p>',
    );
  }

  // Keep Galaxy View's WebGL and native controls in the Obsidian document. The
  // reserved rectangle in the sandbox tracks the workbench grid and side rail.
  let galaxy = null,
    galaxyPrefs = null,
    panelCollapsed = true;
  function closeGalaxy() {
    const state = galaxy;
    galaxy = null;
    if (!state) return;
    host.clearInterval(state.timer);
    state.resize?.disconnect();
    state.observer?.disconnect();
    window.removeEventListener('resize', state.sync);
    document.removeEventListener('scroll', state.sync, true);
    const body = state.layer?.querySelector('.galaxy-panel-body');
    if (body) panelCollapsed = body.classList.contains('is-hidden');
    state.layer?.remove();
    const view = state.view;
    if (view) {
      try {
        Promise.resolve(view.close()).catch((e) => console.error(VIEW, e));
      } catch (e) {
        console.error(VIEW, e);
      }
    }
  }
  function galaxyUnavailable(message) {
    closeGalaxy();
    if (page !== 'galaxy') return;
    $('#page').innerHTML =
      `<div class="glass galaxy-empty">${icon('orbit')}<h2>星系视图</h2><p>${esc(message)}</p>${toolbarBtn('重新加载', 'galaxy-retry', 'refresh')}</div>`;
  }
  function nativeGalaxySource() {
    return app.plugins?.enabledPlugins?.has('galaxy-view') ? app.plugins.plugins?.['galaxy-view'] : null;
  }
  function renderGalaxy() {
    closeGalaxy();
    const source = nativeGalaxySource();
    if (!source) {
      galaxyUnavailable('请在 Obsidian 第三方插件中启用 Galaxy View。');
      return;
    }
    const create = app.viewRegistry?.getViewCreatorByType?.('galaxy-view');
    if (!create) {
      galaxyUnavailable('Galaxy View 的视图还没有准备好。');
      return;
    }
    $('#page').innerHTML =
      `<div class="section-tools galaxy-tools"><small id="galaxyCount" aria-live="polite">正在加载星系…</small><div class="spacer"></div>${toolbarBtn('查找节点', 'galaxy-find', 'search')}${toolbarBtn('回到中心', 'galaxy-reset', 'focus')}</div>
 <section id="galaxySlot" class="glass" aria-label="Galaxy View 星系视图"><div class="galaxy-start">${icon('orbit')}</div></section>`;
    const slot = $('#galaxySlot');
    const state = (galaxy = { view: null, ready: false });
    const fail = (e) => {
      if (galaxy !== state) return;
      console.error(VIEW, 'Galaxy View', e);
      galaxyUnavailable('星系视图无法加载，请检查 Galaxy View 是否正常运行。');
    };
    try {
      const root = desk.contentEl;
      const layer = (state.layer = root.ownerDocument.createElement('div'));
      layer.className = 'zackie-galaxy-host';
      layer.setAttribute('role', 'region');
      layer.setAttribute('aria-label', '星系视图');
      layer.style.cssText =
        'position:absolute;overflow:hidden;isolation:isolate;z-index:1;box-sizing:border-box;pointer-events:auto;background:transparent;';
      root.appendChild(layer);
      // ItemView appends a full workspace pane to leaf.containerEl during
      // construction. Give it an offscreen parent and mount only its content.
      const containerEl = root.ownerDocument.createElement('div');
      const embeddedLeaf = Object.create(desk.leaf, { containerEl: { value: containerEl } });
      const view = (state.view = create(embeddedLeaf));
      if (view?.getViewType?.() !== 'galaxy-view' || !view.contentEl || view.host !== source)
        throw Error('Galaxy View interface unavailable');
      // The embedded copy has its own controls. Do not change the user's other
      // Galaxy View tab, cut its DOM out of the workspace or save its settings.
      if (!galaxyPrefs) galaxyPrefs = JSON.parse(JSON.stringify(source.settings));
      view.host = { settings: galaxyPrefs, saveSettings: async () => {} };
      // Only this view's requests to open a node go to the read-only reader.
      const openNode = async (target) => {
        if (galaxy !== state || typeof target !== 'string') return;
        const [path, ...fragment] = target.split('#');
        const d =
          data.byPath.get(path) ||
          data.byPath.get(path + '.md') ||
          data.byPath.get(app.metadataCache.getFirstLinkpathDest(path, '')?.path);
        if (!d) {
          new Notice('此节点没有可阅读的 Markdown 笔记。');
          return;
        }
        readNote(d.id, fragment.join('#'));
      };
      const workspace = Object.create(app.workspace, { openLinkText: { value: openNode } });
      view.app = Object.create(app, { workspace: { value: workspace } });
      const content = view.contentEl;
      content.style.cssText =
        'width:100%;height:100%;position:relative;display:block;overflow:hidden;box-sizing:border-box;padding:0;margin:0;';
      layer.appendChild(content);
      layer.addEventListener(
        'keydown',
        (e) => {
          if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
            e.preventDefault();
            e.stopPropagation();
            search();
          }
        },
        true,
      );
      const sync = (state.sync = () => {
        if (galaxy !== state || !slot.isConnected) return;
        const rect = slot.getBoundingClientRect();
        const hidden =
          modal.open || !popup.hidden || !$('.shade').hidden || rect.width < 12 || rect.height < 12;
        if (hidden) {
          layer.style.display = 'none';
          return;
        }
        const visible = layer.style.display !== 'none';
        layer.style.display = 'block';
        const inset = 1;
        Object.assign(layer.style, {
          left: desk.frame.offsetLeft + rect.x + inset + 'px',
          top: desk.frame.offsetTop + rect.y + inset + 'px',
          width: rect.width - 2 * inset + 'px',
          height: rect.height - 2 * inset + 'px',
          borderRadius: window.getComputedStyle(slot).borderRadius,
        });
        if (state.opened && (!visible || state.width !== rect.width || state.height !== rect.height))
          view.onResize();
        state.width = rect.width;
        state.height = rect.height;
      });
      state.resize = new host.ResizeObserver(sync);
      for (const el of [slot, desk.frame, root]) state.resize.observe(el);
      state.observer = new host.MutationObserver(sync);
      for (const el of [modal, popup, $('.shade'), $('#app')])
        state.observer.observe(el, { attributes: true, attributeFilter: ['open', 'hidden', 'class'] });
      document.addEventListener('scroll', sync, true);
      window.addEventListener('resize', sync);
      sync();
      view.load();
      state.opened = true;
      Promise.resolve(view.onOpen())
        .then(() => {
          if (galaxy === state) {
            sync();
            view.onResize();
          }
        })
        .catch(fail);
      let attempts = 0;
      function refreshCount() {
        if (galaxy !== state) return;
        if (nativeGalaxySource() !== source) {
          galaxyUnavailable('Galaxy View 已停用或重新加载。');
          return;
        }
        const counts = view.counts;
        const canvas = content.querySelector('canvas');
        if (canvas && counts) {
          const text =
            counts.nodes.toLocaleString() + ' 个节点　·　' + counts.links.toLocaleString() + ' 条连接';
          if ($('#galaxyCount').textContent !== text) $('#galaxyCount').textContent = text;
          if (!state.ready) {
            const body = content.querySelector('.galaxy-panel-body');
            if (body && body.classList.contains('is-hidden') !== panelCollapsed)
              content.querySelector('.galaxy-panel-collapse')?.click();
            state.ready = true;
            slot.classList.add('ready');
            host.clearInterval(state.timer);
            state.timer = host.setInterval(refreshCount, 1600);
          }
        } else if (!state.ready && layer.offsetWidth && ++attempts > 100) {
          galaxyUnavailable('未能初始化星系画布，可重新加载后再试。');
        }
      }
      state.timer = host.setInterval(refreshCount, 240);
    } catch (e) {
      fail(e);
    }
  }
  function galaxyAction(key) {
    const controller = galaxy?.view?.controller;
    if (!controller?.renderer) {
      new Notice('星系正在加载，请稍候。');
      return;
    }
    if (key === 'galaxy-find') controller.openSearch();
    else controller.recenter();
  }

  // Continuous position keeps dragging and inertial scrolling on the same track.
  const stage = $('.stage'),
    mod = (v, n = projects.length) => ((v % n) + n) % n;
  const slots = [
    [-72, 53, 155, 263, -39, 20],
    [7, 61, 151, 275, -45, 20],
    [89, 67, 150, 279, -50, 20],
    [169, 74, 151, 283, -57, 20],
    [249, 80, 158, 287, -62, 21],
    [333, 78, 220, 310, -70, 38],
    [501, 109, 164, 282, -79, 14],
    [593, 117, 146, 276, -80, 11],
    [677, 123, 135, 273, -84, 9],
    [755, 130, 121, 268, -87, 6],
    [832, 138, 101, 263, -91, 4],
    [928, 142, 91, 260, -90, 2],
  ];
  function folderTitle(p) {
    return (p.parent ? p.parent + ' / ' : '') + p.name;
  }
  function labelFolder(el, p) {
    const title = folderTitle(p) + ' · ' + p.count + ' ' + (p.unit || '篇');
    el.setAttribute('aria-label', title);
    el.title = title;
    el.querySelector('.engraving').innerHTML =
      `<i>${icon('files')} ${p.count}</i><span class="trunc"${p.name.length > 10 ? ' style="font-size:.89em;transform-origin:left;transform:scaleX(calc(.73 + .16 * var(--lit,1)))"' : ''}>${esc(p.name)}</span>`;
  }
  let disposeFolio = null;
  const rack = $('#rack');
  let folders = [],
    visibleFolders = [];
  function rebuildDeck() {
    rack.replaceChildren();
    visibleFolders = [];
    folders = projects.map((p, i) => {
      const el = document.createElement('button');
      el.className = 'folder';
      el.dataset.project = i;
      el.hidden = true;
      const layers = '<span class="paper"></span><span class="pocket"></span>';
      el.innerHTML = `<span class="pane silver">${layers}</span><span class="pane jewel">${layers}</span><span class="engraving"></span>`;
      labelFolder(el, p);
      rack.append(el);
      return el;
    });
  }
  rebuildDeck();
  let pos = active,
    goal = active,
    drag = null,
    moving = 0,
    wheelTimer,
    velocity = 0,
    swiped = false;
  function paintDeck() {
    const center = Math.round(pos);
    active = mod(center);
    if (mobile) {
      const p = projects[active],
        caption = $('#deckCaption');
      caption.dataset.project = active;
      const label = p.name + ' · ' + p.count + ' ' + (p.unit || '篇');
      if (caption.textContent !== label) caption.textContent = label;
    }
    // Only ten physical positions are visible, even when the collection is larger.
    const next = [];
    for (let slot = 0; slot < 10; slot++) {
      const i = mod(center + slot - 4),
        el = folders[i];
      const raw = slot + (center - pos),
        k = Math.floor(raw),
        u = raw - k;
      const [x, y, w, h, dy, dx] = slots[k + 1].map((v, j) => v + (slots[k + 2][j] - v) * u);
      const wt = Math.max(0, 1 - Math.abs(raw - 4)),
        edge = Math.min(1, 1 + 2 * raw, 19 - 2 * raw);
      next.push(el);
      el.hidden = false;
      el.style.cssText = `transform:matrix(${w / 224},${dy / 224},${dx / 296},${h / 296},${x},${y});z-index:${k + 2};opacity:${edge};--lit:${wt};--fit:${raw < 3.8 ? 0.87 : 1}`;
      el.classList.toggle('chosen', i === active);
      el.classList.toggle('back', raw < 3.55);
      el.setAttribute('aria-pressed', i === active);
    }
    for (const el of visibleFolders)
      if (!next.includes(el)) {
        el.hidden = true;
        el.classList.remove('chosen');
        el.setAttribute('aria-pressed', 'false');
      }
    visibleFolders = next;
  }
  function refreshDeck(previous) {
    if (previous.length !== projects.length || projects.some((p, i) => p.path !== previous[i].path)) {
      const selected = previous[active];
      cancelPick();
      clearTimeout(wheelTimer);
      cancelAnimationFrame(moving);
      moving = lastTick = 0;
      drag = null;
      const index = projects.findIndex((p) => p.path === selected?.path);
      pos = goal = index >= 0 ? index : Math.min(active, projects.length - 1);
      rebuildDeck();
      schedule();
    } else {
      for (const [i, p] of projects.entries()) {
        if (previous[i].count !== p.count || previous[i].name !== p.name || previous[i].unit !== p.unit)
          labelFolder(folders[i], p);
      }
    }
    paintDeck();
  }

  let lastTick = 0;
  function glide(time) {
    const dt = Math.min(50, time - lastTick || 16);
    lastTick = time;
    pos += (goal - pos) * (1 - Math.exp(-dt / 93));
    if (reduced.matches || Math.abs(goal - pos) < 0.001) {
      pos = goal;
      moving = 0;
      lastTick = 0;
    } else moving = requestAnimationFrame(glide);
    paintDeck();
  }
  function moveTo(v) {
    cancelPick();
    goal = v;
    if (document.hidden) {
      pos = goal;
      paintDeck();
      return;
    }
    if (!moving) moving = requestAnimationFrame(glide);
  }
  function schedule() {
    clearTimeout(timer);
    if (pause || document.hidden || page !== 'home' || drag) return;
    timer = setTimeout(() => {
      if (
        !(matchMedia('(hover:hover)').matches && stage.matches(':hover')) &&
        !stage.matches(':focus-visible,:has(:focus-visible)') &&
        !modal.open &&
        popup.hidden &&
        !$('.board').classList.contains('wide')
      )
        moveTo(Math.round(goal) + 1);
      schedule();
    }, 5200);
  }
  function settle(boost = 0) {
    clearTimeout(wheelTimer);
    moveTo(Math.round(goal + Math.max(-3, Math.min(3, boost))));
    schedule();
  }
  const unit = () => Math.max(38, stage.clientWidth / (mobile ? 9 : 12));
  stage.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || (mobile && e.isPrimary === false)) return;
    cancelPick();
    clearTimeout(timer);
    clearTimeout(wheelTimer);
    drag = { x: e.clientX, origin: e.clientX, time: e.timeStamp };
    swiped = false;
    velocity = 0;
  });
  stage.addEventListener('pointermove', (e) => {
    if (!drag) return;
    if (!swiped && Math.abs(e.clientX - drag.origin) < 5) return;
    if (!swiped) {
      swiped = true;
      stage.setPointerCapture(e.pointerId);
      cancelAnimationFrame(moving);
      moving = 0;
      goal = pos;
    }
    const delta = (drag.x - e.clientX) / unit();
    velocity = velocity * 0.55 + (0.45 * delta) / Math.max(8, e.timeStamp - drag.time);
    drag.x = e.clientX;
    drag.time = e.timeStamp;
    goal = pos += delta;
    paintDeck();
  });
  function stop(e) {
    if (!drag) return;
    const speed = swiped && e.timeStamp - drag.time < 90 ? velocity * 135 : 0;
    drag = null;
    if (swiped) settle(speed);
    else schedule();
  }
  window.addEventListener('pointerup', stop);
  window.addEventListener('pointercancel', stop);
  stage.addEventListener(
    'click',
    (e) => {
      if (swiped && e.detail) {
        e.stopPropagation();
        swiped = false;
      }
    },
    true,
  );
  stage.addEventListener(
    'wheel',
    (e) => {
      if (e.ctrlKey || drag) return;
      const d = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
      if (!d) return;
      e.preventDefault();
      clearTimeout(timer);
      clearTimeout(wheelTimer);
      moveTo(goal + Math.max(-2, Math.min(2, (d * (e.deltaMode ? 18 : 1)) / unit())));
      wheelTimer = setTimeout(() => settle(), 115);
    },
    { passive: false },
  );
  stage.addEventListener('keydown', (e) => {
    if (['ArrowLeft', 'ArrowRight'].includes(e.key)) {
      e.preventDefault();
      moveTo(Math.round(goal) + (e.key === 'ArrowLeft' ? -1 : 1));
      schedule();
    }
    if (e.target === stage && e.key === 'Enter') lift(active);
  });
  stage.addEventListener('pointerleave', schedule);
  document.addEventListener('visibilitychange', schedule);
  reduced.addEventListener('change', () => {
    pause = reduced.matches;
    schedule();
  });
  new ResizeObserver(() => {
    const scaleX = stage.clientWidth / 946;
    const scaleY = stage.clientHeight / 415;
    stage.style.setProperty('--scaleX', Math.max(0.05, Math.min(scaleX, scaleY * 1.14)));
    stage.style.setProperty('--scaleY', Math.max(0.05, Math.min(scaleY, scaleX * 1.19)));
  }).observe(stage);
  let picking = null;
  function cancelPick() {
    if (!picking) return;
    cancelAnimationFrame(picking.frame);
    clearTimeout(picking.hold);
    picking = null;
    stage.classList.remove('locating');
    goal = pos;
  }
  function lift(i) {
    if (!projects[i] || modal.open) return;
    cancelPick();
    clearTimeout(timer);
    clearTimeout(wheelTimer);
    cancelAnimationFrame(moving);
    moving = 0;
    lastTick = 0;
    drag = null;
    const start = pos,
      dist = mod(i - pos + 4.5) - 4.5;
    const ms = Math.abs(dist) < 0.01 ? 0 : 235 + Math.abs(dist) * 34;
    const t0 = host.performance.now();
    goal = start + dist;
    const job = (picking = {});
    stage.classList.add('locating');
    function frame(t) {
      if (job !== picking || closedView) return;
      const k = !ms || reduced.matches ? 1 : Math.max(0, Math.min(1, (t - t0) / ms));
      pos = start + dist * (1 - (1 - k) ** 3);
      paintDeck();
      if (k < 1) {
        job.frame = requestAnimationFrame(frame);
        return;
      }
      const present = () => {
        if (job !== picking || closedView) return;
        picking = null;
        if (!modal.open && page === 'home') openFolio(i);
        stage.classList.remove('locating');
      };
      if (reduced.matches) present();
      else job.hold = setTimeout(present, 95);
    }
    frame(t0);
  }
  function flyFromShelf(src, box) {
    if (reduced.matches || !box.width || !src.animate) return;
    const target = modal.getBoundingClientRect();
    const mx = box.x + box.width / 2 - target.x,
      my = box.y + box.height / 2 - target.y;
    const dx = mx - target.width / 2,
      dy = my - target.height / 2;
    const m = new window.DOMMatrix(window.getComputedStyle(src.closest('.scene')).transform).multiply(
      new window.DOMMatrix(window.getComputedStyle(src).transform),
    );
    const flyer = src.cloneNode(true);
    flyer.removeAttribute('data-project');
    flyer.tabIndex = -1;
    flyer.setAttribute('aria-hidden', 'true');
    flyer.classList.add('fly-piece');
    flyer.style.cssText = `left:${mx - 112}px;top:${my - 148}px;--fit:1;--lit:1;transform-origin:center;pointer-events:none;z-index:8`;
    modal.append(flyer);
    src.classList.add('under-flight');
    const duration = 440,
      scale = Math.min(0.94, Math.max(0.54, box.width / 157));
    const out = flyer.animate(
      [
        { transform: `matrix(${m.a},${m.b},${m.c},${m.d},0,0)`, opacity: 1 },
        { transform: `translate(0,-56px) rotate(-6deg) scale(${scale})`, opacity: 1, offset: 0.53 },
        { transform: `translate(0,-48px) scale(${scale * 1.18},${scale})`, opacity: 0 },
      ],
      { duration, easing: 'cubic-bezier(.35,.05,.24,1)', fill: 'both' },
    );
    out.finished.then(
      () => flyer.remove(),
      () => flyer.remove(),
    );
    $('.folio').animate(
      [
        {
          transform: `translate(${dx}px,${dy - 53}px) scale(${Math.max(0.18, box.width / target.width)},.36)`,
          opacity: 0,
        },
        { opacity: 1, offset: 0.32 },
        { transform: 'none', opacity: 1 },
      ],
      { delay: 205, duration: 365, easing: 'cubic-bezier(.18,.8,.2,1)', fill: 'backwards' },
    );
    $$('.folio > *').forEach((e) =>
      e.animate(
        [
          { opacity: 0, transform: 'translateY(5px)' },
          { opacity: 1, transform: 'none' },
        ],
        { delay: 275, duration: 235, easing: 'ease-out', fill: 'backwards' },
      ),
    );
  }
  function openFolio(i) {
    const src = folders[i],
      box = src.getBoundingClientRect();
    let group = i,
      at = 0,
      limit = 4,
      collapsed = false,
      readTimer;
    const ordered = projects.map((p) =>
      [...p.files].sort(
        (a, b) =>
          Number(!!a.asset) - Number(!!b.asset) ||
          Number(b.dir + '/' === p.path) - Number(a.dir + '/' === p.path) ||
          b.mtime - a.mtime,
      ),
    );
    const small = matchMedia('(max-width:619px)');
    const tool = (attr, label, ic, cls = '') =>
      `<button class="fl-icon ${cls}" ${attr} aria-label="${label}" title="${label}">${icon(ic)}</button>`;
    modal.setAttribute('tabindex', '-1');
    show(
      projects[i].name + ' · 工作文档',
      `<div class="folio">
 <div class="fl-side">
 <div class="fl-side-top">${icon('folder')}工作文档<span>${projects.length}</span>${tool('data-side', '收起目录', 'x', 'fl-back')}</div>
 <label class="fl-filter">${icon('search')}<input type="search" placeholder="查找文件夹或文档" aria-label="查找文件夹或文档"></label>
 <nav class="fl-tree" aria-label="文件夹与文档"></nav>
 </div>
 <button class="fl-shade" data-side aria-label="收起目录" tabindex="-1"></button>
 <div class="fl-page">
 <div class="fl-tools">${tool('data-side', '切换目录', 'panel', 'fl-toggle')}<div class="fl-crumb"></div>
 <div class="fl-skip">${tool('data-step="-1"', '上一篇', 'left')}${tool('data-step="1"', '下一篇', 'right')}</div>
 ${tool('data-action="open-tab"', '在新标签页打开', 'external-link', 'fl-tab')}${tool('data-action="close"', '关闭文档', 'x', 'fl-close')}</div>
 <div class="fl-scroll" tabindex="0" aria-label="文档正文"><article class="fl-doc"></article></div>
 </div></div>`,
      'folio-dialog',
    );
    modal.focus({ preventScroll: true });
    modal.removeAttribute('tabindex');
    const root = $('.folio'),
      tree = $('.fl-tree'),
      field = $('.fl-filter input'),
      doc = $('.fl-doc');
    const text = (v) => String(v).toLocaleLowerCase();
    function panelState(open) {
      root.classList.toggle('show-tree', small.matches && open);
      root.classList.toggle('full-page', !small.matches && !open);
      $('.fl-page').inert = small.matches && open;
      $('.fl-side').inert = !open;
      $('.fl-toggle').setAttribute('aria-expanded', String(open));
    }
    function resetSize() {
      panelState(!small.matches);
    }
    resetSize();
    small.addEventListener('change', resetSize);
    function navTree() {
      const q = text(field.value.trim());
      tree.innerHTML =
        projects
          .map((p, j) => {
            const match = !q || text(folderTitle(p)).includes(q);
            let list = ordered[j]
              .map((d, k) => ({ d, k }))
              .filter(({ d }) => match || text(d.name).includes(q));
            if (!match && !list.length) return '';
            const sel = j === group,
              open = q ? !match || (sel && !collapsed) : sel && !collapsed;
            const rows = (q ? list : list.slice(0, limit))
              .map(
                ({ d, k }) =>
                  `<button data-fnote="${j}:${k}" title="${esc(displayPath(d.path))}" ${sel && k === at ? 'aria-current="page"' : ''}>${icon(d.asset === 'pdf' ? 'file-text' : d.asset ? 'image' : 'file')}<span>${esc(d.name)}</span></button>`,
              )
              .join('');
            return `<div class="fl-group"><button data-fgroup="${j}" title="${esc(folderTitle(p))}" ${p.parent ? 'style="padding-left:26px"' : ''} aria-expanded="${!!open}" class="${sel ? 'is-focus' : ''}">${icon('right')}${icon('folder')}<span>${esc(p.name)}</span><small>${list.length}</small></button>
   ${open ? `<div class="fl-items">${rows}${!q && limit < list.length ? `<button data-more-files>展开全部 ${list.length} ${p.unit || '篇'} ${icon('down')}</button>` : ''}</div>` : ''}</div>`;
          })
          .join('') || '<p>没有匹配的文件夹或文档</p>';
    }
    function renderNote(heading = '') {
      const list = ordered[group],
        p = projects[group],
        d = list[at];
      $('#dialog-title').textContent = p.name + ' · 工作文档';
      $('.fl-crumb').innerHTML = `<span>${esc(p.parent || '工作文档')} ${icon('right')}</span>${esc(p.name)}`;
      $('[data-step="-1"]').disabled = !at;
      $('[data-step="1"]').disabled = at >= list.length - 1;
      $('.fl-tab').disabled = !d;
      $('.fl-scroll').scrollTop = 0;
      clearTimeout(readTimer);
      if (!d) {
        doc.innerHTML = '<p>这个文件夹还没有文档</p>';
        currentRead = null;
        return;
      }
      currentRead = d.asset ? { attachment: d } : { id: d.id, heading, position: null };
      doc.innerHTML = `<h2>${esc(d.name)}</h2><div class="fl-meta">${icon('clock')}更新于 ${isoDay(new Date(d.mtime)).replaceAll('-', '.')}<i></i>第 ${at + 1} / ${list.length} ${p.unit || '篇'}</div><div class="fl-body">正在读取…</div>`;
      // Replace the mount point on every selection so a late read cannot overwrite its successor.
      const body = doc.querySelector('.fl-body');
      if (d.asset) {
        const pdf = d.asset === 'pdf';
        body.innerHTML = `<div class="reader-tools"><small>${esc(d.path)}</small></div>
    <div class="md"><button class="tool" data-action="open-tab">${icon('external-link')}在新标签页打开${pdf ? ' PDF' : '图片'}</button></div>`;
        if (!pdf) {
          const preview = document.createElement('div');
          preview.dataset.img = d.path;
          body.querySelector('.md').prepend(preview);
          imageIn(preview, null);
        }
        return;
      }
      renderBody(body, d.id, heading).then(() => {
        if (!body.isConnected || !body.querySelector('.md')) return;
        readTimer = setTimeout(() => {
          if (
            !closedView &&
            modal.open &&
            body.isConnected &&
            !document.hidden &&
            desk.frame?.offsetWidth &&
            !$('.fl-page').inert
          )
            record(d);
        }, 750);
      });
      if (!reduced.matches && modal.open)
        doc.animate(
          [
            { opacity: 0.45, transform: 'translateY(5px)' },
            { opacity: 1, transform: 'none' },
          ],
          { duration: 165, easing: 'ease-out' },
        );
    }
    function jump(j, k, heading = '') {
      group = j;
      at = k;
      collapsed = false;
      limit = k >= 4 ? ordered[group].length : 4;
      field.value = '';
      navTree();
      renderNote(heading);
      if (small.matches) {
        panelState(false);
        $('.fl-toggle').focus({ preventScroll: true });
      } else tree.querySelector('[aria-current]')?.scrollIntoView({ block: 'nearest' });
    }

    root.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      const d = b.dataset;
      if (d.doc != null) {
        const id = Number(d.doc),
          j = ordered[group].some((o) => o.id === id)
            ? group
            : ordered.findIndex((list) => list.some((o) => o.id === id));
        if (j >= 0) {
          e.stopPropagation();
          jump(
            j,
            ordered[j].findIndex((o) => o.id === id),
            d.heading || '',
          );
          return;
        }
      }
      if (d.side != null) {
        const open = $('.fl-side').inert;
        panelState(open);
        if (small.matches) (open ? $('.fl-back') : $('.fl-toggle')).focus({ preventScroll: true });
      }
      if (d.fgroup != null) {
        if (+d.fgroup === group && !field.value) {
          collapsed = !collapsed;
          navTree();
        } else jump(+d.fgroup, 0);
        if (!small.matches)
          tree.querySelector('[data-fgroup="' + group + '"]')?.focus({ preventScroll: true });
      }
      if (d.fnote != null) {
        jump(...d.fnote.split(':').map(Number));
        if (!small.matches) tree.querySelector('[aria-current]')?.focus({ preventScroll: true });
      }
      if (d.step != null && !b.disabled) jump(group, at + Number(d.step));
      if (d.moreFiles != null) {
        limit = ordered[group].length;
        navTree();
        tree.querySelectorAll('[data-fnote]')[4]?.focus({ preventScroll: true });
      }
    });
    field.addEventListener('input', () => {
      tree.scrollTop = 0;
      navTree();
    });
    field.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.isComposing)
        (tree.querySelector('[data-fnote]') || tree.querySelector('[data-fgroup]'))?.click();
    });
    function escSide(e) {
      if (root.classList.contains('show-tree')) {
        e.preventDefault();
        panelState(false);
        $('.fl-toggle').focus();
      }
    }
    modal.addEventListener('cancel', escSide);
    disposeFolio = () => {
      clearTimeout(readTimer);
      disposeFolio = null;
      small.removeEventListener('change', resetSize);
      modal.removeEventListener('cancel', escSide);
      src.classList.remove('under-flight');
      modal.querySelector('.fly-piece')?.remove();
      if (page === 'home' && !modal.open) src.focus({ preventScroll: true });
    };
    navTree();
    renderNote();
    tree.querySelector('[data-fgroup].is-focus')?.scrollIntoView({ block: 'center' });
    tree.querySelector('[aria-current]')?.scrollIntoView({ block: 'nearest' });
    flyFromShelf(src, box);
  }

  const dayOffset = (s) => (Date.parse(s) - Date.parse(dateKey(now))) / 86400000;
  const switcher = (pairs, key, active) =>
    `<div class="tabs">${pairs.map(([v, n]) => `<button class="${v === active ? 'active' : ''}" data-${key}="${v}" aria-pressed="${v === active}">${n}</button>`).join('')}</div>`;
  const planFor = (t) => {
    const l = t.start || t.due || doneOn(t),
      r = t.due || t.start || doneOn(t);
    return l
      ? {
          l: dayOffset(l),
          r: dayOffset(r),
          label:
            t.start && t.due
              ? t.start + ' 至 ' + t.due
              : t.due
                ? '截止 ' + t.due
                : t.start
                  ? '开始 ' + t.start
                  : '完成 ' + doneOn(t),
        }
      : null;
  };
  const overlaps = (p, start, n) => !!p && p.l < start + n && p.r >= start;
  function barFor(t, p, start, n, large = false) {
    const col = Math.max(0, p.l - start),
      end = Math.min(n, p.r - start + 1);
    const progress = subtaskProgress(t);
    const text = esc(t.name + ' · ' + t.assignee + ' · ' + p.label + ' · ' + states[t.status] + (progress ? ' · ' + progress.label : ''));
    const label = isLate(t)
      ? '已逾期'
      : p.l === p.r
        ? p.label.startsWith('完成')
          ? '完成'
          : t.due
            ? '截止'
            : '开始'
        : states[t.status];
    return `<button class="bar todo-bar ${t.status} ${isLate(t) ? 'expired' : ''} ${end - col === 1 ? 'point' : ''}" data-edit="${t.id}" style="grid-column:${col + 1}/${end + 1}" aria-label="${text}" title="${text}">${end - col > 1 ? '<span class="trunc">' + (large ? esc(t.assignee) : label) + '</span>' : icon(t.done ? 'check' : 'circle-dot')}${timelineMeter(progress)}</button>`;
  }
  function calendarDays(start, n, large = false) {
    return Array.from({ length: n }, (_, i) => {
      const d = shift(start + i);
      return `<span class="${start + i === 0 ? 'now' : ''}" title="${dateKey(d)}">${large ? '<small>' + '日一二三四五六'[d.getDay()] + '</small>' : ''}${d.getDate()}</span>`;
    }).join('');
  }
  function timelineCell(t, p, start) {
    if (!p) return `<button data-edit="${t.id}" class="plan-jump">未排期 · 设置日期</button>`;
    if (overlaps(p, start, range)) return barFor(t, p, start, range);
    const after = p.l >= start + range,
      at = after ? p.l : p.r;
    const label = (day) => {
      const date = dateKey(shift(day));
      return date.slice(0, 4) === String(shift(offset).getFullYear())
        ? date.slice(5).replace('-', '/')
        : date;
    };
    const dates = p.l === p.r ? label(at) : label(p.l) + ' – ' + label(p.r);
    const hint = esc('跳转到 ' + t.name + ' · ' + p.label);
    return `<button class="plan-jump${after ? ' after' : ''}" data-timeline-jump="${at}" data-task="${t.id}" aria-label="${hint}" title="${hint}">${after ? '' : icon('left')}<span class="trunc">${dates}</span>${after ? icon('right') : ''}</button>`;
  }
  function updateTimelinePosition() {
    const rows = $('#calendar .scroll-rows'),
      corner = $('#calendar .time-corner');
    if (!rows?.clientHeight) return;
    const total = Number(corner.dataset.total),
      more = total > 0 && rows.scrollHeight > rows.clientHeight + 1;
    const end = rows.scrollTop + rows.clientHeight >= rows.scrollHeight - 1;
    const height = rows.scrollHeight / (total || 1);
    const first = Math.max(0, Math.round(rows.scrollTop / height));
    const last = Math.min(total, Math.round((rows.scrollTop + rows.clientHeight) / height));
    const text = more ? `${first + 1}–${last} / ${total}` : `${total} 项待办`;
    if (corner.firstElementChild.textContent === text && corner.classList.contains('at-end') === end) return;
    corner.firstElementChild.textContent = text;
    corner.disabled = !more;
    corner.classList.toggle('at-end', end);
    corner.title = more ? (end ? '返回第一条待办' : '向下滚动或点击查看更多待办') : '';
    corner.setAttribute(
      'aria-label',
      more ? '第 ' + (first + 1) + ' 到 ' + last + ' 条，共 ' + total + ' 条待办，' + corner.title : text,
    );
  }
  const timelineResize = new ResizeObserver(updateTimelinePosition);
  // Route vertical wheel input over the whole card, including its fixed date header.
  $('.timeline').addEventListener(
    'wheel',
    (e) => {
      if (
        e.defaultPrevented ||
        e.ctrlKey ||
        e.metaKey ||
        e.shiftKey ||
        Math.abs(e.deltaY) <= Math.abs(e.deltaX)
      )
        return;
      const rows = $('#timelineRows');
      if (!rows || rows.scrollHeight <= rows.clientHeight) return;
      const unit =
        e.deltaMode === 1 ? rows.firstElementChild.offsetHeight : e.deltaMode === 2 ? rows.clientHeight : 1;
      if (e.cancelable) e.preventDefault();
      rows.scrollBy({ top: e.deltaY * unit, behavior: 'instant' });
    },
    { passive: false },
  );
  function timeline(items = readTodos(), reset = false) {
    const cal = $('#calendar'),
      start = offset - (range === 14 ? 5 : 2),
      top = reset ? 0 : $('.scroll-rows')?.scrollTop || 0;
    $('#range').textContent = range === 14 ? '双周' : '单周';
    $('#month').textContent = shift(offset).getFullYear() + '年 ' + (shift(offset).getMonth() + 1) + '月';
    cal.style.setProperty('--days', range);
    cal.style.setProperty('--today', (-start + 0.5) / range);
    // Only clip bars to the date window. Both timelines use the same task order.
    const doneCount = items.filter((t) => t.done).length;
    if (!doneCount) showHomeCompleted = false;
    const visible = showHomeCompleted ? items : items.filter((t) => !t.done);
    const list = orderedTasks(visible, listSort).map((t) => ({ t, p: planFor(t) }));
    const hasCurrent = list.some(({ p }) => p && overlaps(p, start, range));
    $('.time-tools').innerHTML = completedToggle(doneCount, true) + listSortButton(true);
    const unscheduled = items.filter((t) => matches(t, 'undated')).length;
    $('#source').textContent = unscheduled ? '未排期 ' + unscheduled : '';
    timelineResize.disconnect();
    cal.innerHTML = `<button class="time-corner" data-total="${list.length}" aria-controls="timelineRows" disabled><span>${list.length} 项待办</span>${icon('down')}</button><div class="dates">${calendarDays(start, range)}</div>
 <div id="timelineRows" class="scroll-rows" role="region" tabindex="0" aria-label="上下滚动查看全部待办排期">${list.map(({ t, p }) => `<button class="lane-name" data-edit="${t.id}" title="${esc(t.name + ' · ' + t.assignee)}">${badge(t)}<span class="trunc">${esc(t.name)}</span><small class="trunc">${esc(t.assignee)}</small></button><div class="lane">${timelineCell(t, p, start)}</div>`).join('') || (doneCount ? '<span class="no-lane">待办已全部完成</span>' : '<button class="no-lane" data-openview="all">暂无待办，查看待办清单 →</button>')}</div>
 ${start <= 0 && start + range > 0 && hasCurrent ? '<i class="now-line"></i>' : ''}`;
    const rows = $('#timelineRows'),
      corner = $('.time-corner');
    rows.scrollTop = top;
    rows.onscroll = updateTimelinePosition;
    corner.onclick = () => {
      if (!list.length) return;
      const rowHeight = rows.scrollHeight / list.length;
      const pageSize = Math.max(1, Math.floor((rows.clientHeight + 1) / rowHeight));
      rows.scrollTo({
        top: corner.classList.contains('at-end') ? 0 : rows.scrollTop + pageSize * rowHeight,
        behavior: reduced.matches ? 'instant' : 'smooth',
      });
    };
    timelineResize.observe(rows);
    updateTimelinePosition();
  }
  let scope = 'all',
    overviewP = 'all',
    ownerFilter = '',
    mode = 'list',
    zoom = mobile ? 7 : 14,
    overviewOffset = 0;
  const inOverview = (t) =>
    matches(t, scope) &&
    (overviewP === 'all' || overviewP === t.priority) &&
    (!ownerFilter || t.assignee === ownerFilter);
  function openOverview(status = 'all') {
    selectedList = '';
    tlQuick = null;
    openCompleted.clear();
    scope = status;
    overviewP = 'all';
    ownerFilter = '';
    mode = 'list';
    overviewOffset = 0;
    navigate('projects');
  }
  /* @task-lists */
  const rowName = (t) =>
    `<div class="todo-ident">${todoCheck(t)}<button data-edit="${t.id}" class="trunc overview-name" title="${esc(t.name)}"><strong class="trunc">${esc(t.name)}</strong>${t.note ? '<small class="trunc">' + esc(t.note) + '</small>' : ''}</button></div>`;
  function planRows(list) {
    // An explicit "completed" filter already requests all matching history.
    const doneCount = scope === 'all' ? list.filter((t) => t.done).length : 0;
    const rows = doneCount && !showTimelineCompleted ? list.filter((t) => !t.done) : list;
    const start = overviewOffset - Math.floor(zoom * 0.38);
    return `<div class="plan-header">${mobile ? dateKey(shift(overviewOffset)).slice(0, 7).replace("-", ".") : `${shift(overviewOffset).getFullYear()} 年 ${shift(overviewOffset).getMonth() + 1} 月`}
 <button class="bare" data-action="gprev" aria-label="上一周期">${icon('left')}</button><button class="bare" data-action="gnext" aria-label="下一周期">${icon('right')}</button>
 ${toolbarBtn('今天', 'gnow')}<div class="spacer"></div>${switcher(
   [
     [7, '周'],
     [14, '双周'],
     [30, '月'],
   ],
   'zoom',
   zoom,
 )}</div>
 <div class="overview-scroll"><div class="plan-grid" style="--days:${zoom};--min-width:${36 + zoom * 3.5}rem">
 <div class="plan-line over-head"><span>${timelineHeading(doneCount)}</span><div class="dates">${calendarDays(start, zoom, true)}</div></div>
 ${rows
   .map((t) => {
     const p = planFor(t);
     const at = p && (p.r < start ? p.r : p.l);
     return `<div class="plan-line"><div class="plan-name">${timelineBadge(t)}${rowName(t)}<small class="trunc">${esc(t.assignee)}</small></div><div class="lane">
  ${!p ? `<button data-edit="${t.id}" class="plan-jump">未排期 · 设置日期</button>` : overlaps(p, start, zoom) ? barFor(t, p, start, zoom, true) : `<button class="plan-jump ${at >= start + zoom ? 'after' : ''}" data-date="${at}">${at < start ? '‹ ' : ''}${dateKey(shift(at))}${at >= start + zoom ? ' ›' : ''}</button>`}
  </div></div>`;
   })
   .join('')}</div>
 ${rows.length ? '' : '<div class="tl-all-done">当前待办已全部完成</div>'}</div>`;
  }
  document.addEventListener('change', (e) => {
    const el = e.target,
      d = el.dataset;
    if (d.levelid && priorities.includes(el.value)) {
      patchTask(
        d.levelid,
        (t) => {
          t.priority = el.value;
          t.important = el.value === 'P0';
        },
        '优先级已更新',
      );
    }
  });

  const codexMark = `<svg class="knot" viewBox="-17 -17 34 34" fill="none" stroke="currentColor" stroke-width="1.65">${Array.from({ length: 6 }, (_, i) => `<path transform="rotate(${60 * i})" d="M-5 2.9V-7.4A7.1 7.1 0 0 1 8.3-10.8L10.4-7"/>`).join('')}</svg>`;

  let usage = { days: {} },
    busy = false,
    heatMode = 0,
    durationDays = 30,
    showUsed = false,
    amountAnimation = 0,
    closedView = false;
  const compactNum = (n) =>
    n >= 1e9
      ? (n / 1e9).toFixed(2) + 'B'
      : n >= 1e6
        ? (n / 1e6).toFixed(1) + 'M'
        : n >= 1000
          ? (n / 1000).toFixed(1) + 'K'
          : String(Math.round(n));
  const cnTime = (t) =>
    new Date(t).toLocaleString('zh-CN', {
      month: 'numeric',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
  const dated = (n) => dateKey(shift(n));
  const totalFor = (end, n) =>
    Array.from({ length: n }, (_, i) => usage.days[dated(end - i)] || 0).reduce((a, b) => a + b, 0);
  const periodUnits = { 1: '今日', 7: '近 7 天', 30: '近 30 天' };
  const windows = () => [usage.limits?.primary, usage.limits?.secondary].filter(Boolean);
  const available = (l) =>
    l && Number.isFinite(l.used_percent) && l.resets_at * 1000 > Date.now()
      ? Math.max(0, Math.min(100, 100 - l.used_percent))
      : null;
  function readingDays() {
    const days = {};
    for (const e of plugin.get('events', [])) {
      const key = isoDay(new Date(e.time));
      days[key] = (days[key] || 0) + 1;
    }
    return days;
  }
  function activity(readings) {
    const read = !!readings,
      days = readings || usage.days,
      mode = read ? 0 : heatMode;
    let acc = 0;
    const amounts = Array.from({ length: 182 }, (_, i) => {
      const n = days[dated(i - 181)] || 0;
      acc += n;
      return mode === 2 ? acc : mode === 1 ? totalFor(i - 181, 7) : n;
    });
    const max = Math.max(1, ...amounts);
    return `<section class="activity ${read ? 'reading-days' : 'token-days'}"><div class="pair"><h3>${read ? icon('book-open') + '阅读频率' : 'Token 活动'}</h3>${
      read
        ? `<button class="week-link" data-week="0" aria-label="按周查看阅读记录"><small class="reading-total">26 周 · ${acc.toLocaleString()} 次</small>${icon('right')}</button>`
        : switcher(
            [
              [0, '每天'],
              [1, '近 7 天'],
              [2, '累计'],
            ],
            'heat',
            heatMode,
          )
    }</div>
 <div class="matrix ${read ? 'reading' : ''}" aria-label="${read ? '阅读频率' : 'Token 活动'}">${amounts.map((n, i) => `<button tabindex="${i === 181 ? 0 : -1}" data-datum="${i - 181}" data-kind="${read ? 'read' : 'heat'}" data-value="${n}" aria-label="${dated(i - 181)}　${n ? (read ? n + ' 次打开' : n.toLocaleString() + ' Tokens') : '无记录'}" style="--a:${n ? 0.19 + (0.81 * n) / max : 0.09};--step:${Math.floor(i / 7)}"></button>`).join('')}</div>
 <div class="pair axis">${Array.from({ length: 6 }, (_, i) => '<span>' + short(-181 + Math.round((i * 181) / 5)) + '</span>').join('')}</div></section>`;
  }
  function updateMatrix() {
    const cell = $('.token-days');
    if (!cell) return;
    cell.outerHTML = activity();
  }
  function chartHTML() {
    const n = durationDays,
      summary = totalFor(0, n);
    const vals = Array.from({ length: n }, (_, i) => usage.days[dated(i - n + 1)] || 0),
      max = Math.max(1, ...vals);
    const bars = vals
      .map(
        (v, i) =>
          `<button class="bar-point" data-datum="${i - n + 1}" data-kind="tokens" data-value="${v}" aria-label="${dated(i - n + 1)}　${v ? v.toLocaleString() + ' Tokens' : '无记录'}" tabindex="${i === n - 1 ? 0 : -1}"><i style="--step:${i};height:${Math.max(4, (100 * v) / max)}%;opacity:${v ? 0.55 + (0.45 * v) / max : 0.13}"></i></button>`,
      )
      .join('');
    return `<div class="pair"><h3>Token 用量</h3><small id="chartSummary">${periodUnits[n]} · ${summary ? compactNum(summary) : '无记录'}</small></div>
 <div class="histogram ${n === 7 ? 'weekly' : ''}">${bars}</div><div class="pair axis"><span>${short(1 - n)}</span><span>今天</span></div>`;
  }
  function updateChart() {
    $$('.usage-row button').forEach((el) =>
      el.setAttribute('aria-pressed', String(+el.dataset.duration === durationDays)),
    );
    $('.cost').innerHTML = chartHTML();
  }
  function inspectDay(el) {
    hideTip();
    const n = +el.dataset.datum,
      key = dated(n),
      kind = el.dataset.kind,
      v = +el.dataset.value;
    if (kind === 'read') {
      const events = plugin.get('events', []).filter((e) => isoDay(new Date(e.time)) === key);
      const fromWeek = !!el.closest?.('.week-row');
      show(
        '阅读记录 · ' + key,
        (fromWeek
          ? `<button data-week="${Math.floor(-n / 7)}" class="back-week">${icon('left')} 返回本周</button>`
          : '') +
          (events
            .map((e) => {
              const d = data.byPath.get(e.path);
              return d
                ? option('data-doc="' + d.id + '"', 'file', d.name, cnTime(e.time).slice(-5))
                : '<small>笔记已移动</small>';
            })
            .join('') || '<p>这一天没有阅读记录。</p>'),
      );
      return;
    }
    const describe = (label, n) =>
      `<div><dt>${label}</dt><dd>${n ? n.toLocaleString() + ' Tokens' : '无记录'}</dd></div>`;
    const extra = kind === 'heat' && heatMode === 2 ? describe('图内累计', v) : '';
    show(
      'Token 用量 · ' + key,
      `<dl class="props">${describe('当天', usage.days[key])}${describe('截至当日 7 天', totalFor(n, 7))}${describe('截至当日 30 天', totalFor(n, 30))}${extra}</dl><p>来自 Codex 会话的用量记录，按本地日期汇总。</p>`,
    );
  }
  function hideTip() {
    $('#meterTip').hidden = true;
    $('.bar-point.lit')?.classList.remove('lit');
  }
  function showTip(el) {
    const tip = $('#meterTip');
    hideTip();
    const k = el.dataset.kind;
    const prefix =
      k === 'heat' && heatMode === 1 ? '近 7 天 · ' : k === 'heat' && heatMode === 2 ? '图内累计 · ' : '';
    tip.textContent = prefix + el.getAttribute('aria-label');
    tip.hidden = false;
    if (k === 'tokens') el.classList.add('lit');
    const r = el.getBoundingClientRect();
    tip.style.left =
      Math.max(
        6,
        Math.min(window.innerWidth - tip.offsetWidth - 6, r.left + r.width / 2 - tip.offsetWidth / 2),
      ) + 'px';
    tip.style.top = (r.top < tip.offsetHeight + 12 ? r.bottom + 7 : r.top - tip.offsetHeight - 8) + 'px';
  }
  const usageEl = $('#inspector');
  const tip = document.createElement('div');
  tip.id = 'meterTip';
  tip.hidden = true;
  document.body.append(tip);
  for (const card of [usageEl, $('#readingStats')]) {
    for (const type of ['pointerover', 'focusin'])
      card.addEventListener(type, (e) => {
        const cell = e.target.closest('[data-datum]');
        if (cell) showTip(cell);
        const quota = e.target.closest('.quota-card');
        if (quota) quotaTime(true);
      });
    for (const type of ['pointerout', 'focusout'])
      card.addEventListener(type, (e) => {
        const cell = e.target.closest('[data-datum]');
        if (cell && !cell.contains(e.relatedTarget)) hideTip();
        const quota = e.target.closest('.quota-card');
        if (quota && !quota.contains(e.relatedTarget)) quotaTime(false);
      });
    card.addEventListener('keydown', (e) => {
      const el = e.target.closest('[data-datum]');
      if (!el) return;
      const step = el.dataset.kind === 'tokens' ? 1 : 7;
      const by = { ArrowUp: -1, ArrowDown: 1, ArrowRight: step, ArrowLeft: -step }[e.key];
      if (e.key === 'Escape') {
        hideTip();
        return;
      }
      if (!by) return;
      e.preventDefault();
      const peer = el.parentElement.querySelector('[data-datum="' + (+el.dataset.datum + by) + '"]');
      if (peer) {
        el.tabIndex = -1;
        peer.tabIndex = 0;
        peer.focus({ preventScroll: true });
      }
    });
  }
  document.addEventListener('scroll', hideTip, true);
  function quotaTime(hover) {
    const target = $('#quotaTime'),
      week = windows().find((w) => w.window_minutes === 10080);
    if (!target) return;
    if (available(week) == null) {
      target.textContent = busy ? '读取中…' : '等待新记录';
      return;
    }
    const m = Math.ceil((week.resets_at * 1000 - Date.now()) / 60000);
    target.textContent = hover
      ? (m >= 1440 ? Math.floor(m / 1440) + ' 天 ' : '') +
        Math.floor((m % 1440) / 60) +
        ' 小时 ' +
        (m % 60) +
        ' 分后重置'
      : cnTime(week.resets_at * 1000) + ' 重置';
  }
  function flipQuota() {
    if (available(windows().find((w) => w.window_minutes === 10080)) == null) {
      refreshUsage(true);
      return;
    }
    showUsed = !showUsed;
    plugin.put('showUsed', showUsed);
    paintQuota();
  }
  function paintQuota(from = Number($('#percent')?.textContent) || 0) {
    const el = $('.quota-card'),
      week = windows().find((w) => w.window_minutes === 10080),
      rem = available(week);
    if (!el) return;
    quotaTime(el.matches(':hover,:focus-visible'));
    const n = rem == null ? null : showUsed ? 100 - rem : rem;
    el.setAttribute('aria-pressed', String(showUsed));
    el.setAttribute(
      'aria-label',
      n == null
        ? '刷新每周额度'
        : `每周额度${showUsed ? '已用' : '剩余'} ${n}%，点击切换${showUsed ? '剩余' : '已用'}`,
    );
    el.title = n == null ? '重新读取本机记录' : '点击切换已用与剩余';
    $('#quotaWord').textContent = showUsed ? '已用' : '剩余';
    $('#otherValue').textContent = n == null ? '刷新' : (showUsed ? '剩余 ' : '已用 ') + (100 - n) + '%';
    const num = $('#percent'),
      fill = $('#quotaFill');
    cancelAnimationFrame(amountAnimation);
    const finish = () => {
      num.textContent = n ?? '—';
      fill.style.transform = 'scaleX(' + (n || 0) / 100 + ')';
    };
    if (reduced.matches || document.hidden || n == null || from === n) {
      finish();
      return;
    }
    let start = null;
    const frame = (time) => {
      start ??= time;
      const t = Math.min(1, (time - start) / 620),
        v = from + (n - from) * (1 - (1 - t) ** 4);
      num.textContent = Math.round(v);
      fill.style.transform = 'scaleX(' + v / 100 + ')';
      if (t < 1) amountAnimation = requestAnimationFrame(frame);
      else finish();
    };
    amountAnimation = requestAnimationFrame(frame);
  }
  async function refreshUsage(manual = false) {
    if (mobile) return;
    if (busy || !plugin.get('usage', false)) return;
    busy = true;
    if (manual) usageEl.classList.add('refreshing');
    try {
      const value = await meterData();
      if (closedView || !plugin.get('usage', false)) return;
      usage = value;
      if (plugin.get('shareSummary', false)) {
        const saved = plugin.get('usageSummary');
        const fresh = cleanSummary(value),
          summary = newerSummary(saved, fresh);
        if (summary) {
          usage = { ...summary, partial: value.partial };
          // Don't write a new file for every token poll.
          if (
            fresh &&
            !same(saved, summary) &&
            (manual || !saved || summary.latest - saved.latest >= 1800000)
          ) {
            if (plugin.target()) plugin.pendingSummary = summary;
            else plugin.put('usageSummary', summary);
            if (page === 'settings') settings();
          }
        }
      }
      if (manual) toast(value.partial ? '已载入可用的本机记录' : '本机用量已刷新');
    } catch {
      if (!closedView) toast('本机用量读取失败');
    } finally {
      busy = false;
      usageEl.classList.remove('refreshing');
      if (!closedView && page === 'home') monitor();
    }
  }
  // Patch values only. Replacing this panel on a timer restarts the chart
  // animations and can remove the button under the pointer or keyboard focus.
  function patchMetrics(panel, html, reset = false) {
    if (!panel.childElementCount || reset) {
      panel.innerHTML = html;
      return;
    }
    const tpl = document.createElement('template');
    tpl.innerHTML = html;
    const labels =
      '.reading-total,.usage-row strong,.account small,.account strong,.meter-actions small,.axis span,#chartSummary';
    const texts = tpl.content.querySelectorAll(labels);
    panel.querySelectorAll(labels).forEach((el, i) => {
      const value = texts[i].textContent;
      if (el.textContent !== value) el.textContent = value;
    });
    const cells = tpl.content.querySelectorAll('[data-datum]');
    const sync = (to, from, name) => {
      const value = from.getAttribute(name);
      if (value !== to.getAttribute(name)) to.setAttribute(name, value);
    };
    panel.querySelectorAll('[data-datum]').forEach((cell, i) => {
      const fresh = cells[i];
      sync(cell, fresh, 'data-value');
      sync(cell, fresh, 'aria-label');
      if (cell.firstElementChild) sync(cell.firstElementChild, fresh.firstElementChild, 'style');
      else sync(cell, fresh, 'style');
    });
  }
  function monitor() {
    if (mobile) return;
    const enabled = plugin.get('usage', false);
    if (!enabled) {
      const links = docs.reduce((sum, d) => sum + d.links.length, 0);
      usageEl.innerHTML = `<header class="ins-head"><h2>${icon('book-open')}知识库概览</h2><span class="badge">只读</span></header>
   <div class="vault-glance">
    <button class="glass vault-total" data-nav="library"><strong>${docs.length.toLocaleString()}</strong> 篇笔记 ${icon('right')}</button>
    <div class="pair"><span>${libraries.library.folders.length - 1} 个目录</span><span>${links.toLocaleString()} 条链接</span><span>${pending.length} 篇待读</span></div>
    <h3>最近更新</h3>
    <div class="fresh-notes">${docs.slice(0, 8).map(docLink).join('') || '<p>在 Obsidian 中创建第一篇笔记后，工作台会自动显示它。</p>'}</div>
   </div><footer class="meter-actions"><small>Codex 用量已关闭</small><div class="spacer"></div><button data-action="usage-info" class="tool">设置 ${icon('gear')}</button></footer>`;
      return;
    }
    const { days, latest } = usage,
      cycle = windows().find((l) => l.window_minutes < 10080);
    const vals = Array.from({ length: 30 }, (_, i) => days[dated(i - 29)] || 0);
    const max = Math.max(...vals),
      activeDays = vals.filter(Boolean).length;
    const info = busy ? '读取中' : latest ? cnTime(latest) : '暂无额度记录';
    const from = Number($('#percent')?.textContent) || 0;
    const html = `<header class="ins-head"><h2>${codexMark} Codex</h2></header>
 <div class="meter">${
   enabled
     ? `<button class="allowance quota-card glass" data-action="quota"><span class="pair"><b>每周额度</b><small id="quotaTime"></small></span>
 <span class="pair"><span class="usage"><b id="percent">—</b><span>%</span><small id="quotaWord">剩余</small></span><small class="switch-value"><span id="otherValue"></span>${icon('arrow-left-right')}</small></span>
 <span class="track"><i id="quotaFill"></i></span></button>
 <div class="usage-row">${[1, 7, 30].map((n) => `<button data-duration="${n}" title="${n === 1 ? '查看今日用量' : periodUnits[n] + '用量趋势'}" aria-pressed="${durationDays === n}"><small>${periodUnits[n]}</small><strong>${totalFor(0, n) ? compactNum(totalFor(0, n)) : '—'}</strong></button>`).join('')}</div>
 <section class="cost">${chartHTML()}</section>
 <div class="account rim"><div><small>记录天数</small><strong>${activeDays} / 30</strong></div><div><small>${cycle?.window_minutes ? Number(cycle.window_minutes) / 60 + 'h 剩余' : '活跃日均'}</small><strong>${cycle ? (available(cycle) == null ? '—' : available(cycle) + '%') : activeDays ? compactNum(totalFor(0, 30) / activeDays) : '—'}</strong></div><div><small>${cycle ? '重置时间' : '单日峰值'}</small><strong>${cycle ? (available(cycle) == null ? '—' : cnTime(cycle.resets_at * 1000).slice(-5)) : max ? compactNum(max) : '—'}</strong></div></div>
 ${activity()}`
     : '<button data-nav="settings">在设置中开启本机用量</button>'
 }</div>
 <footer class="meter-actions"><small>${enabled ? (usage.partial ? '部分记录 ' : '额度记录 ') + info : '本机用量已关闭'}</small><div class="spacer"></div>${enabled ? `<button class="bare rim" data-action="refresh" aria-label="刷新本机用量" title="刷新本机用量">${icon('refresh')}</button>` : ''}<button class="bare rim" data-nav="settings" aria-label="设置">${icon('gear')}</button></footer>`;
    patchMetrics(usageEl, html, !!$('.quota-card') !== enabled);
    paintQuota(from);
  }

  const docLink = (d) =>
    option('data-doc="' + d.id + '"', 'file', d.name, esc(displayPath(d.path).split('/')[0]));
  function recentDocs() {
    const seen = new Set(),
      history = [];
    for (const e of [
      ...plugin.get('events', []),
      ...app.workspace.getRecentFiles().map((path) => ({ path })),
    ]) {
      const d = data.byPath.get(e.path);
      if (!d || seen.has(d.id)) continue;
      seen.add(d.id);
      history.push({ d, when: e.time ? cnTime(e.time) : displayPath(d.path).split('/')[0] });
      if (history.length >= 60) break;
    }
    return history;
  }
  let lastRecent = '',
    lastReading = '';
  function renderReading() {
    const days = readingDays(),
      key = dated(0) + JSON.stringify(days);
    if (key === lastReading) return;
    lastReading = key;
    patchMetrics($('#readingStats'), activity(days));
  }
  function renderRecent() {
    const html = `<div class="pair"><h3>${icon('clock')}最近阅读</h3><button data-action="history">全部${icon('right')}</button></div><div class="read-list">${
      recentDocs()
        .slice(0, 4)
        .map(
          ({ d, when }) =>
            `<button class="read-card rim" title="${esc(displayPath(d.path))}" data-doc="${d.id}"><i class="glyph" style="--t:var(--ink)">${icon(d.todo ? 'inbox' : d.path.startsWith('knowledge') ? 'book' : 'file')}</i><span class="trunc"><strong class="trunc">${esc(d.name)}</strong><small>${esc(when)}</small></span></button>`,
        )
        .join('') || '<small>打开笔记后显示在这里</small>'
    }</div>`;
    if (html !== lastRecent) {
      $('#recent').innerHTML = html;
      lastRecent = html;
    }
  }
  function record(d) {
    plugin.record(d.path);
  }
  function inline(s, id) {
    const pattern = /(!?)\[\[([^\]\n]+)\]\]|(!?)\[([^\]\n]*)\]\(([^)\n]+)\)|\*\*([^*\n]+)\*\*|`([^`]+)`/g;
    let out = '',
      p = 0;
    for (const m of s.matchAll(pattern)) {
      out += esc(s.slice(p, m.index));
      p = m.index + m[0].length;
      if (m[6]) {
        out += '<b>' + inline(m[6], id) + '</b>';
        continue;
      }
      if (m[7]) {
        out += '<code>' + esc(m[7]) + '</code>';
        continue;
      }
      let [target, label] = m[2] ? m[2].replaceAll('\\|', '|').split('|') : [m[5], m[4]];
      if (m[5])
        try {
          target = decodeURIComponent(target);
        } catch {}
      const [path, ...rest] = target.split('#'),
        heading = rest.join('#');
      const text = label || path.split('/').pop() || heading;
      if (/^[a-z]+:/i.test(target)) {
        out += esc(text ? text + ' (' + target + ')' : target);
        continue;
      }
      if ((m[1] || m[3]) && /\.(png|jpe?g|gif|webp)$/i.test(path)) {
        out += `<span class="localpic" data-img="${esc(path)}">${esc(path.split('/').pop())}</span>`;
        continue;
      }
      const d = data.resolve(id, path);
      out += d
        ? `<button class="wikilink" data-doc="${d.id}" data-heading="${esc(heading)}" title="${esc(displayPath(d.path) + (heading ? ' #' + heading : ''))}">${esc(text)}</button>`
        : `<span class="unresolved" title="${esc(target)}">${esc(text)}</span>`;
    }
    return out + esc(s.slice(p));
  }
  async function imageIn(span, id) {
    const path = span.dataset.img,
      f =
        id === null
          ? app.vault.getFileByPath(path)
          : app.metadataCache.getFirstLinkpathDest(path, docs[id].path);
    if (
      !f ||
      !['jpg', 'jpeg', 'png', 'gif', 'webp'].includes(f.extension.toLowerCase()) ||
      f.stat.size > 15 * 1024 * 1024
    )
      return;
    try {
      const b = await app.vault.readBinary(f);
      if (!span.isConnected) return;
      const img = document.createElement('img');
      img.alt = f.name;
      img.loading = 'lazy';
      const mime = 'image/' + f.extension.toLowerCase().replace(/^jpg$/, 'jpeg');
      img.src = await new Promise((resolve, reject) => {
        const reader = new window.FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(new window.Blob([b], { type: mime }));
      });
      if (!span.isConnected) return;
      span.replaceChildren(img);
    } catch {}
  }
  function mdHtml(lines, id) {
    let html = '',
      code = false,
      table = false;
    const row = (s) =>
      s
        .trim()
        .slice(1, -1)
        .split(/(?<!\\)\|/)
        .map((c) => '<td>' + inline(c.trim(), id) + '</td>')
        .join('');
    for (const s of lines) {
      if (table && !/^\s*\|.*\|\s*$/.test(s)) {
        html += '</table></div>';
        table = false;
      }
      if (/^```|^~~~/.test(s)) {
        html += code ? '</pre>' : '<pre>';
        code = !code;
        continue;
      }
      if (code) {
        html += esc(s) + '\n';
        continue;
      }
      if (/^\s*\|.*\|\s*$/.test(s)) {
        if (!table) {
          html += '<div class="tablebox"><table>';
          table = true;
        }
        if (!/^\s*\|[\s:|-]+$/.test(s)) html += '<tr>' + row(s) + '</tr>';
      } else if (/^#{1,6} /.test(s)) {
        html += '<h3>' + inline(s.replace(/^#+ /, ''), id) + '</h3>';
      } else if (s.trim() === '---') html += '<hr>';
      else if (s.trim())
        html +=
          '<p>' +
          inline(
            s
              .replace(/^\s*[-*] /, '• ')
              .replace(/^• \[ \]/, '☐')
              .replace(/^• \[[Xx]\]/, '☑'),
            id,
          ) +
          '</p>';
    }
    return html + (table ? '</table></div>' : '') + (code ? '</pre>' : '');
  }
  let currentRead,
    trail = [];
  async function renderBody(target, id, heading = '', position = null) {
    const d = docs[id];
    try {
      const md = await data.read(id);
      if (!target.isConnected || closedView) return;
      const lines = md
        .replace(/^---\r?\n[\s\S]*?\n---\r?\n/, '')
        .replace(/\r/g, '')
        .split('\n');
      if (
        target.classList.contains('fl-body') &&
        !heading &&
        lines[0]?.replace(/^# +/, '').trim() === d.name &&
        lines[0].startsWith('# ')
      )
        lines[0] = '';
      const anchor = heading
        ? lines.findIndex((s) => /^#+ /.test(s) && s.replace(/^#+ /, '').trim() === heading)
        : -1;
      let start = position ?? Math.max(anchor, 0);
      const jumps = lines
        .map((s, i) => (/^#{1,4} /.test(s) ? [i, s.replace(/^#+ /, '')] : null))
        .filter(Boolean);
      target.innerHTML = `<div class="reader-tools"><small>${esc(displayPath(d.path))}</small>${jumps.length ? '<select aria-label="跳转到章节"><option value="">章节目录</option>' + jumps.map(([i, name]) => '<option value="' + i + '">' + esc(name.slice(0, 80)) + '</option>').join('') + '</select>' : ''}</div><div class="md"></div>`;
      const body = target.querySelector('.md');
      if (target.classList.contains('fl-body')) target.querySelector('small').title = displayPath(d.path);
      function draw() {
        const end = Math.min(lines.length, start + 220),
          pager = `<div class="pager"><button class="tool" data-turn="-1" ${start === 0 ? 'disabled' : ''}>上一段</button><small>${start + 1} – ${end} / ${lines.length} 行</small><button class="tool" data-turn="1" ${end === lines.length ? 'disabled' : ''}>下一段</button></div>`;
        body.innerHTML =
          (heading && anchor < 0 ? '<p>原章节已变化，以下从正文开始。</p>' : '') +
          (start || end < lines.length ? pager : '') +
          mdHtml(lines.slice(start, end), id) +
          (start || end < lines.length ? pager : '') +
          `<hr><h3>关联笔记 · ${d.links.length} 条出链 / ${d.back.length} 条反链</h3>${[...new Set([...d.links, ...d.back])].map((k) => docLink(docs[k])).join('')}`;
        const scroller =
          target.closest('.fl-scroll') || target.closest('dialog') || target.closest('.paper-view');
        if (target.closest('dialog') && currentRead?.id === id) currentRead.position = start;
        if (scroller) scroller.scrollTop = 0;
        body.querySelectorAll('[data-turn]').forEach(
          (b) =>
            (b.onclick = () => {
              start = Math.max(0, start + 220 * +b.dataset.turn);
              draw();
            }),
        );
        body.querySelectorAll('[data-img]').forEach((s) => imageIn(s, id));
      }
      const sel = target.querySelector('select');
      if (sel)
        sel.onchange = () => {
          start = +sel.value;
          draw();
        };
      draw();
    } catch (err) {
      if (!target.isConnected || closedView) return;
      target.textContent = '无法读取此笔记，请刷新工作台索引。';
      console.error(VIEW, err);
    }
  }
  async function openReaderTab(button) {
    if (button.disabled || !modal.open || !currentRead) return;
    const note = currentRead.attachment || docs[currentRead.id];
    // The displayed breadcrumb may use an alias. Only open an existing vault file.
    const file = note && app.vault.getFileByPath(note.path);
    if (!file || file.extension.toLowerCase() !== (note.asset || 'md')) {
      toast('文件已移动或删除，请刷新工作台');
      return;
    }
    button.disabled = true;
    let leaf;
    try {
      leaf = app.workspace.getLeaf('tab');
      await leaf.openFile(file, { active: true, state: { mode: 'preview', source: false } });
    } catch {
      if (leaf?.view?.getViewType?.() === 'empty') leaf.detach();
      toast('无法打开新标签页，请检查原文是否可用');
    } finally {
      button.disabled = false;
    }
  }
  function readNote(id, heading = '', position = null, back = false) {
    id = Number(id);
    const d = docs[id];
    if (!d) return;
    if (!modal.open || !modal.classList.contains('reader')) trail = [];
    else if (!back && currentRead) trail.push(currentRead);
    currentRead = { id, heading, position };
    record(d);
    show(
      d.name,
      `<div class="pair read-head">${trail.length ? toolbarBtn('返回上篇', 'prev-doc', 'left') : '<small>只读浏览</small>'}${toolbarBtn('在新标签页打开', 'open-tab', 'external-link')}</div><div id="reading"></div>`,
      'reader',
    );
    renderBody($('#reading'), id, heading, position);
  }

  const catalogViews = {
    library: { folder: '', selected: '', order: 'recent' },
    technical: { folder: '', selected: '', order: 'recent' },
  };
  let todoTopic = -1,
    todoSort = 'new';
  function library() {
    const view = catalogViews[page];
    const { root, prefix, folders, counts, files } = libraries[page];
    if (!counts.has(view.folder)) view.folder = '';
    const { folder, order: libOrder } = view;
    const directory = folder ? prefix + folder : root;
    const source = files.filter((d) => !folder || d.path.startsWith(directory + '/'));
    if (libOrder === 'title') source.sort((a, b) => a.name.localeCompare(b.name, 'zh'));
    // Paths survive a rebuild of the vault index, unlike numeric note IDs.
    const d = source.find((note) => note.path === view.selected)
      ?? source.find((note) => note.dir === directory && note.name === 'README')
      ?? source.find((note) => note.dir === directory && note.name === directory.split('/').pop())
      ?? source[0];
    view.selected = d?.path || '';
    const scroll = $('.doc-list')?.scrollTop || 0,
      treeTop = $('.tree')?.scrollTop || 0;
    const tree = folders
      .map((path, i) => {
        const parts = path ? path.split('/') : [],
          parent = parts.slice(0, -1).join('/');
        if (parent && folder !== parent && !folder.startsWith(parent + '/')) return '';
        const name = !path ? '全部文档' : parts.at(-1);
        return `<button class="tree-link ${folder === path ? 'current' : ''}" data-dir="${i}" title="${esc(path || root || '全部文档')}" style="padding-left:${1 + Math.max(0, parts.length - 1) * 0.95}rem">${icon(!path ? 'files' : folder === path ? 'folder-open' : 'folder')}<span class="trunc">${esc(name)}</span><small>${counts.get(path)}</small></button>`;
      })
      .join('');
    const tech = page === 'technical';
    const header = tech ? technicalPicker() : `<h2 class="trunc">${esc(vaultName)}</h2>`;
    const tools = tech ? toolbarBtn('搜索技术文档', 'libsearch', 'search') :
      (routes.length ? toolbarBtn('阅读路线', 'routes', 'map') : '') +
      (reviews.length ? toolbarBtn('决策待核', 'reviews', 'review') : '') +
      toolbarBtn('搜索工作文档', 'libsearch', 'search');
    const empty = root == null ? '请选择存放技术文档的顶层目录' : '此目录没有 Markdown 笔记';
    $('#page').innerHTML =
      `<div class="section-tools">${header}<span class="breadcrumbs trunc">${esc(folder.split('/').join(' / '))}</span><div class="spacer"></div>${tools}</div>
 <div class="library glass"><div class="tree"><h3>文档目录</h3>${tree}</div>
 <div class="catalog"><div class="pair"><h3 class="trunc">${!folder ? '全部文档' : esc(folder.split('/').pop())}　<small>${source.length}</small></h3><button class="flat" data-action="libsort">${icon('sort')}${libOrder === 'recent' ? '最近更新' : '按标题'}</button></div>
 <div class="doc-list">${source.map((o) => `<button class="doc-entry ${o === d ? 'current' : ''}" data-read="${o.id}"><strong>${esc(o.name)}</strong><span>${esc(o.outline || o.dir)}</span><small>${esc(o.category)}　/　${isoDay(new Date(o.mtime))}</small></button>`).join('') || '<div class="empty">' + empty + '</div>'}</div></div>
 <article class="paper-view">${d ? `<div class="pair"><span class="breadcrumbs">${d.links.length} 条出链　·　${d.back.length} 条反链</span><button class="bare" data-doc="${d.id}" aria-label="展开阅读">${icon('external')}</button></div><h2>${esc(d.name)}</h2><div id="body-md"></div>` : ''}</article></div>`;
    const picker = $('.technical-picker');
    if (picker) picker.onchange = () => {
      const folder = picker.value === '' ? '' : libraries.roots[Number(picker.value)];
      if (!plugin.put('technicalFolder', folder)) {
        toast('目录未保存，请检查同步状态');
        return library();
      }
      libraries = documentLibraries(docs);
      view.folder = view.selected = '';
      library();
      $('.doc-list').scrollTop = $('.tree').scrollTop = 0;
    };
    $('.doc-list').scrollTop = scroll;
    $('.tree').scrollTop = treeTop;
    if (d) renderBody($('#body-md'), d.id);
  }
  function inbox() {
    const list = pending.filter((d) => todoTopic < 0 || d.category === cats[todoTopic]);
    if (todoSort === 'old') list.reverse();
    $('#page').innerHTML =
      `<div class="section-tools"><h2>${list.length} 篇待读笔记</h2><div class="spacer"></div>${toolbarBtn(todoTopic < 0 ? '全部专题' : esc(cats[todoTopic]), 'todo-filter', 'filter')}${toolbarBtn(todoSort === 'new' ? '最近更新' : '最早更新', 'todo-sort', 'sort')}</div>
 <div class="masonry-scroll"><div class="masonry">${list
   .map(
     (
       d,
     ) => `<article class="note-card glass" style="--t:var(--ink)"><div class="pair"><span>${icon('file')}${esc(d.category)}</span><small>${isoDay(new Date(d.mtime))}</small></div><button class="note-title" data-doc="${d.id}">${esc(d.name)}<small>.md</small></button>
 <p>${esc(d.description || d.outline)}</p><footer><small>${d.links.length} 条出链 · ${d.back.length} 条反链</small><button class="flat" data-doc="${d.id}">只读打开${icon('right')}</button></footer></article>`,
   )
   .join(
     '',
   )}</div>${list.length ? '' : '<div class="empty">没有符合条件的笔记。给笔记添加 #待读 标签，或将其放入「待读清单」文件夹。</div>'}</div>`;
  }
  function sources() {
    const items = readTodos();
    show(
      '待办与资料',
      `<p>工作台和待办清单共用 ${items.length} 条待办。待办保存在当前库的插件目录，是否同步取决于你的同步设置。</p><p>未完成包含待开始和进行中。超过截止日仍未完成的待办计入逾期。时间线显示填写的日期，未设置日期但已完成的待办按实际完成日展示。</p>
 ${option('data-openview="all"', 'list-checks', '待办清单', items.length + ' 项')}${option('data-action="reload"', 'refresh', '刷新知识库索引', docs.length + ' 篇笔记')}`,
    );
  }
  function reviewList() {
    show(
      '决策待核 · ' + reviews.length + ' 项',
      '<p>按原文编号查阅确认条件与依据。暂缓事项不计入待办提醒。</p>' +
        reviews
          .map((r) =>
            option(
              'data-doc="' + data.review.id + '" data-heading="' + esc(r.heading) + '"',
              'review',
              r.heading,
              r.level,
            ),
          )
          .join(''),
    );
  }

  async function configureSync() {
    if (mobile) return;
    try {
      if (plugin.target()) {
        localStorage.setItem(plugin.prefix + 'gitTarget', '');
        clearTimeout(plugin.syncTimer);
        plugin.status('');
        settings();
        return;
      }
      const { git } = plugin.gitClient();
      const { target } = await vaultTarget(git, plugin.dataFile());
      show(
        '开启工作台快速同步',
        `<p>请确认 <b>${esc(target)}</b> 是你的私有知识库。此设备会自动提交并推送已跟踪的 data.json、planning.json 和 mindmaps.json，包含待办、阅读路径、外观偏好、规划和导图。远端只改动这些文件时可自动拉取。其他笔记仍按原计划同步。</p>${option('data-action="bind-sync" data-repo="' + esc(target) + '"', 'refresh', '确认并开启')}`,
      );
    } catch (e) {
      toast(e instanceof SyncWarning ? e.message : '请先配置知识库的 Git 远端和上游分支');
    }
  }
  function syncOptions() {
    const fast = !!plugin.target();
    const summary = plugin.get('usageSummary');
    return `${mobile ? '' : option('data-action="fast-sync"', 'git-branch', '仅工作台快速同步', fast ? '已开启' : '已关闭')}
 ${option('data-action="sync-now"', 'refresh', fast ? '立即同步工作台' : '重新读取工作台数据', '<span id="syncStatus" role="status">' + esc(plugin.syncLabel()) + '</span>')}
 ${mobile ? '<p>当前库 · ' + esc(app.vault.getName()) + '　工作台 ' + esc(plugin.manifest.version) + '</p>' : ''}
 <p>待办、阅读记录、排序和外观保存在 <code style="overflow-wrap:anywhere">${esc(plugin.dataFile())}</code>。${mobile ? '返回前台时会重新读取本地文件。使用单向镜像时，手机改动会在下次同步时被覆盖。' : fast ? '同步到 ' + esc(plugin.target()) + '，编辑待办后约 20 秒尝试提交，前台每 5 分钟检查一次。' : '跟随知识库的常规同步。请先确认私有仓库已跟踪这个文件。'}</p>
 ${mobile || !plugin.get('usage', false) ? '' : option('data-action="summary-sync"', 'pulse', '随库保存 Codex 用量摘要', plugin.get('shareSummary', false) ? '已开启' : '已关闭')}
 ${summary ? '<p>Codex 摘要 · ' + esc(cnTime(summary.latest)) + ' · 今日 ' + esc(compactNum(summary.days[isoDay(new Date())] || 0)) + ' Tokens</p>' : ''}`;
  }

  function settings() {
    $('#page').innerHTML =
      `<section class="settings glass">${mobile ? '<div class="settings-columns"><div>' : ''}<h2>外观</h2><div class="samples">${['黑晶玻璃', '冰晶玻璃'].map((n, i) => `<button data-skin="${i}" class="${light === !!i ? 'picked' : ''}"><div class="sample skin-${i}"><i></i><i></i><i></i><i></i></div>${n} ${light === !!i ? icon('check') : ''}</button>`).join('')}</div>
 <h2>主题色</h2>${swatches()}
 <h2>个人资料</h2>${option('data-action="profile-photo"', 'camera', '更换头像', plugin.get('profileImage', '') ? '自定义' : '默认')}
 <h2>工作台</h2>${option('data-action="autoplay"', 'pulse', '文件夹自动轮换', pause ? '已关闭' : '已开启') + (mobile ? '' : option('data-action="layout"', 'list', '默认看板布局', $('.board').classList.contains('wide') ? '待办列表' : '玻璃文件夹'))}
 ${mobile ? '</div><div>' : ''}<h2>数据与同步</h2>${option('data-action="search"', 'search', omni() ? 'Omnisearch 全文搜索' : '标题、路径与标签搜索', '⌘ K')}
 ${option('data-action="sources"', 'clip', '待办与资料', readTodos().length + ' 项待办')}
 ${option('data-action="reload"', 'refresh', '刷新本地索引', docs.length + ' 篇 Markdown')}
 ${mobile ? '' : option('data-action="usage"', 'pulse', 'Codex 本机用量', plugin.get('usage', false) ? '已开启' : '已关闭')}
 <p>笔记以只读方式呈现。最近阅读结合 Obsidian 打开记录。阅读点阵最多保留 183 天、5,000 条访问记录，同篇连续一分钟内去重。</p>
 ${syncOptions()}
 <p>Codex 本机读取权限按设备设置。用量摘要只包含每日总量、额度周期和更新时间，原始日志留在本机。分享安装包时请勿附带数据文件。</p>${mobile ? '</div></div>' : ''}</section>`;
  }

  let routeIndex = 0;
  function renderMap() {
    const route = routes[routeIndex];
    const heading = `<div class="section-tools">${toolbarBtn('工作文档', 'back-library', 'left')}<div class="spacer"></div>${data.map ? `<button class="tool" data-doc="${data.map.id}">${icon('map')}路线原文</button>` : ''}${reviews.length ? toolbarBtn('待核实 · ' + reviews.length, 'reviews', 'review') : ''}</div>`;
    if (!route) {
      $('#page').innerHTML = heading + '<div class="empty">未找到分步阅读路线，可打开路线原文。</div>';
      return;
    }
    const source = data.map.id;
    const icons = ['decision', 'layers', 'refresh', 'science'];
    const mapBtn = (i, r) =>
      `<button class="route-btn ${i === routeIndex ? 'on' : ''}" data-route="${i}">${icon(icons[i] || 'book')}<span>${esc(r.title)}</span></button>`;
    const nlinks = route.steps.reduce((s, x) => s + (x.links.match(/\[\[/g) || []).length, 0);
    $('#page').innerHTML =
      heading +
      `<section class="route-scroll"><div class="route-nav">${routes.map((r, i) => mapBtn(i, r)).join('')}</div>
 <section class="journey glass"><div class="route-intro"><small>路线 ${pad(routeIndex + 1)}　/　${route.steps.length} 步　·　${nlinks} 个阅读入口</small><h2>${esc(route.question)}</h2></div>
 <div class="journey-content"><div class="road">
 ${route.steps.map((s, i) => `<article class="stop"><span>${pad(i + 1)}</span><div><h3>${esc(s.name)}</h3><p>${esc(s.question)}</p><div class="linkset">${inline(s.links.replace(/→/g, ''), source)}</div></div></article>`).join('')}</div>
 <aside class="outcome"><div><h3>${icon('folder')}联系工作</h3><p>${inline(route.work, source)}</p></div><div><h3>${icon('review')}读后留下什么</h3><p>${inline(route.result, source)}</p></div>
 ${data.report ? option('data-action="report"', 'book', '周报') : ''}${reviews.length ? option('data-action="reviews"', 'review', '决策证据与确认条件', reviews.length + ' 项') : ''}</aside></div>
 </section></section>`;
  }

  let cursor = 0,
    searchScope = 'all',
    queryNo = 0,
    queryTimer;
  const omni = () =>
    typeof globalThis.window?.omnisearch?.search === 'function' ? globalThis.window.omnisearch : null;
  function search(scope = 'all') {
    searchScope = scope;
    show(
      omni() ? 'Omnisearch' : '工作台搜索',
      `<div class="search-box">${icon('search')}<input id="find" type="search" autocomplete="off" aria-label="搜索" placeholder="搜索待办、执行人、文件名、路径或正文"></div><div id="search-hits"></div><div class="key-help">↑ ↓ 选择　 ↵ 打开　 Esc 关闭<span id="search-state"></span></div>`,
      'palette',
    );
    $('#find').oninput = results;
    $('#find').focus();
    results();
  }
  function results() {
    clearTimeout(queryTimer);
    const seq = ++queryNo,
      input = $('#find'),
      value = input.value.trim(),
      terms = value.toLowerCase().split(/\s+/);
    const match = (s) => terms.every((w) => s.toLowerCase().includes(w));
    const source =
      searchScope === 'tasks'
        ? []
        : searchScope === 'inbox'
          ? pending
          : libraries[searchScope]?.files ?? docs;
    const local = source.filter((d) =>
      match(displayPath(d.path) + ' ' + d.path + ' ' + d.tags.join(' ') + ' ' + d.outline),
    );

    function draw(extra = [], message = '标题与标签') {
      if (seq !== queryNo || !input.isConnected) return;
      const pool = new Set(source);
      const found = [
        ...new Set([...local, ...extra.map((r) => data.byPath.get(r.path)).filter((d) => pool.has(d))]),
      ];
      const hits = found.map((d) => [d.name, displayPath(d.path), 'data-doc="' + d.id + '"', 'file']);
      if (['tasks', 'all'].includes(searchScope))
        hits.unshift(
          ...readTodos()
            .filter((t) =>
              match(
                [
                  t.name,
                  t.assignee,
                  t.priority,
                  t.note,
                  states[t.status],
                  t.due,
                  listFor(t).name,
                  ...(t.subtasks || []).map((s) => s.name),
                ].join(' '),
              ),
            )
            .map((t) => [
              t.name,
              t.priority + ' · ' + t.assignee + ' · ' + states[t.status],
              'data-edit="' + t.id + '"',
              'list-checks',
            ]),
        );
      cursor = 0;
      $('#search-state').textContent = message + ' · ' + hits.length;
      $('#search-hits').innerHTML =
        switcher(
          [
            ['all', '全部'],
            ['library', '工作文档'],
            ['technical', '技术文档'],
            ['tasks', '待办'],
            ['inbox', '待读清单'],
          ],
          'searchscope',
          searchScope,
        ) +
        `<div id="results">${hits.map(([label, path, attr, ic], i) => `<button ${attr} class="hit ${i ? '' : 'focused'}">${icon(ic)}<div class="trunc"><strong>${esc(label)}</strong><p class="trunc">${esc(path)}</p></div></button>`).join('') || '<div class="empty">没有匹配结果</div>'}</div>`;
      input.onkeydown = (e) => {
        if (e.isComposing || !hits.length) return;
        if (e.key === 'Enter') {
          $('.hit.focused')?.click();
          return;
        }
        if (!['ArrowDown', 'ArrowUp'].includes(e.key)) return;
        e.preventDefault();
        cursor = mod(cursor + (e.key === 'ArrowDown' ? 1 : -1), hits.length);
        $$('.hit').forEach((b, i) => b.classList.toggle('focused', i === cursor));
        $('.hit.focused').scrollIntoView({ block: 'nearest' });
      };
    }
    draw();
    if (value && source.length && omni())
      queryTimer = setTimeout(async () => {
        try {
          draw(await omni().search(value), 'Omnisearch');
        } catch {
          draw([], '全文索引不可用，显示本地匹配');
        }
      }, 160);
  }

  function navigate(key) {
    if (mobile && ['home', 'projects', 'settings'].includes(key)) void plugin.onExternalSettingsChange();
    cancelPick();
    resetLight();
    hideTip();
    clearTimeout(wheelTimer);
    if (page !== key) settle();
    if (page !== key && key === 'home') showHomeCompleted = false;
    if (page === 'galaxy' && key === page && galaxy) {
      modal.close();
      closePanel();
      hidePopup();
      return;
    }
    if (page === 'galaxy') closeGalaxy();
    modal.close();
    closePanel();
    hidePopup();
    pageController?.destroy();
    pageController = null;
    page = key;
    desk.lastPage = key;
    $('#app').classList.toggle('sub', page !== 'home');
    $('h1').textContent = page === 'map' ? '阅读路线' : nav.find((n) => n[0] === page)[2];
    $('#page').hidden = page === 'home';
    $('#page').innerHTML = '';
    renderNav();
    schedule();
    if (page === 'home') {
      renderTodos();
      renderRecent();
      renderReading();
      monitor();
      paintDeck();
      if (dirty) desk.refresh(false);
    } else if (page === 'mindmaps') {
      pageController = openMindmaps(window, document, plugin, icon, hidePopup, desk.mapRequest);
      desk.mapRequest = null;
    } else if (page === 'planning') pageController = openPlanning(window, document, plugin, icon, hidePopup);
    else ({ projects: overview, library, technical: library, map: renderMap, galaxy: renderGalaxy, inbox, settings })[page]();
    window.scrollTo(0, 0);
  }

  function swatches() {
    const current = plugin.get('accent', 'emerald');
    return `<div class="swatches" role="group" aria-label="主题色">${Object.entries(accents)
      .map(
        ([id, [name, , tone]]) =>
          `<button data-accent="${id}" aria-pressed="${id === current}" style="--swatch:${tone}"><i>${icon('check')}</i>${name}</button>`,
      )
      .join('')}</div>`;
  }
  function applyAccent() {
    const id = plugin.get('accent', 'emerald');
    const [name, hue, swatch, day, night] = accents[id];
    const style = document.documentElement.style;
    style.setProperty('--hue', hue);
    style.setProperty('--jewel', swatch);
    style.setProperty('--button-ink', day);
    style.setProperty('--ink', light ? day : night);
    pageController?.theme();
    paletteButton.title = '选择主题色，当前为' + name;
    paletteButton.setAttribute('aria-label', paletteButton.title);
    $$('[data-accent]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.accent === id)));
  }
  function togglePalette() {
    const open = popup.classList.contains('appearance');
    hidePopup();
    if (open) return;
    popup.innerHTML = `<h3>主题色</h3>${swatches()}`;
    popup.classList.add('appearance');
    popup.hidden = false;
    paletteButton.setAttribute('aria-expanded', 'true');
    const box = paletteButton.getBoundingClientRect();
    popup.style.left =
      Math.max(8, Math.min(window.innerWidth - popup.offsetWidth - 8, box.right - popup.offsetWidth * 0.65)) +
      'px';
    popup.style.top =
      Math.max(8, Math.min(box.bottom + 8, window.innerHeight - popup.offsetHeight - 8)) + 'px';
    popup.querySelector('[aria-pressed=true]').focus({ preventScroll: true });
  }
  popup.addEventListener('keydown', (e) => {
    const button = e.target.closest('[data-accent]');
    if (!button) return;
    const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -4, ArrowDown: 4 }[e.key];
    if (!step) return;
    e.preventDefault();
    const list = [...button.parentElement.children];
    list[(list.indexOf(button) + step + list.length) % list.length].focus();
  });
  document.addEventListener('focusin', (e) => {
    if (popup.classList.contains('appearance') && e.target !== paletteButton && !popup.contains(e.target))
      hidePopup();
  });
  window.addEventListener(
    'scroll',
    () => {
      if (!popup.hidden) hidePopup();
    },
    { passive: true },
  );

  function setTheme(v, save = true) {
    const root = document.documentElement;
    const switching = root.classList.contains('light') !== v;
    if (switching) root.classList.add('changing-skin');
    light = v;
    desk.setSurface?.(v);
    if (save) plugin.put('light', v);
    root.classList.toggle('light', v);
    applyAccent();
    const b = $('[data-action=theme]');
    b.innerHTML = icon(light ? 'moon' : 'sun');
    b.title = light ? '切换到深色' : '切换到浅色';
    b.setAttribute('aria-label', b.title);
    if (page === 'settings') settings();
    if (page === 'map') renderMap();
    // Commit the text and glass together before restoring hover transitions.
    if (switching) {
      void root.offsetHeight;
      root.classList.remove('changing-skin');
    }
  }
  function act(key, el) {
    switch (key) {
      case 'open-tab':
        openReaderTab(el);
        break;
      case 'galaxy-retry':
        renderGalaxy();
        break;
      case 'galaxy-find':
      case 'galaxy-reset':
        galaxyAction(key);
        break;
      case 'routes':
        navigate('map');
        break;
      case 'back-library':
        navigate('library');
        break;
      case 'profile-photo':
        changeProfile();
        break;
      case 'quick-add':
        quickAdd();
        break;
      case 'compose':
        composeTodo();
        break;
      case 'board-priority':
        menu(
          el,
          [['priority:all', '全部优先级'], ...priorities.map((p) => ['priority:' + p, p])],
          'priority:' + boardPriority,
        );
        break;
      case 'reset-filters':
        scope = overviewP = 'all';
        ownerFilter = '';
        overview();
        break;
      case 'sort':
        orderMenu(el, todoOrder, taskFieldsByOrder);
        break;
      case 'quota':
        flipQuota();
        break;
      case 'close':
        modal.close();
        break;
      case 'close-panel':
        closePanel();
        break;
      case 'menu':
        panel('nav');
        break;
      case 'more-mobile': {
        const links = [
          ['data-nav="planning"', 'chart-no-axes-gantt', '工作规划'],
          ['data-nav="mindmaps"', 'git-fork', '思维导图'],
          ['data-nav="technical"', 'book-open-text', '技术文档'],
          ['data-nav="galaxy"', 'orbit', '星系视图'],
          ['data-action="history"', 'clock', '最近阅读'],
          ['data-action="report"', 'book', data.report ? '周报' : '最近更新'],
          ['data-action="alerts"', 'bell', '待办提醒'],
          ['data-action="profile-photo"', 'camera', '更换头像'],
          ['data-nav="settings"', 'gear', '设置中心'],
        ];
        show('更多', links.map((args) => option(...args)).join(''), 'mobile-more');
        break;
      }
      case 'collapse': {
        if (narrow()) {
          closePanel();
          break;
        }
        const compact = !$('#app').classList.contains('compact');
        plugin.put('compact', compact);
        setCompact(compact);
        break;
      }
      case 'theme':
        setTheme(!light);
        break;
      case 'palette':
        togglePalette();
        break;
      case 'sources':
        sources();
        break;
      case 'reviews':
        reviewList();
        break;
      case 'report':
        if (data.report) readNote(data.report.id);
        else
          show('最近更新', docs.slice(0, 30).map(docLink).join('') || '<p>当前库还没有 Markdown 笔记。</p>');
        break;
      case 'resources':
        menu(el, [
          ...(reviews.length ? [['a:reviews', '决策待核']] : []),
          ['a:sources', '待办与资料'],
          ['a:reload', '刷新工作台'],
        ]);
        break;
      case 'fast-sync':
        configureSync();
        break;
      case 'bind-sync': {
        try {
          localStorage.setItem(plugin.prefix + 'gitTarget', el.dataset.repo);
        } catch {
          toast('无法保存同步目标');
          break;
        }
        modal.close();
        settings();
        plugin.syncNow(true);
        break;
      }
      case 'sync-now':
        if (plugin.target()) plugin.syncNow(true);
        else
          Promise.resolve(plugin.onExternalSettingsChange()).then(() => {
            if (page === 'settings') settings();
            toast(
              plugin.blocked || plugin.readUnavailable
                ? '请检查工作台数据文件'
                : '已从知识库重读 ' + readTodos().length + ' 条待办',
            );
          });
        break;
      case 'summary-sync': {
        if (!plugin.put('shareSummary', !plugin.get('shareSummary', false))) {
          toast('无法保存本机偏好');
          break;
        }
        plugin.pendingSummary = null;
        settings();
        refreshUsage(true);
        break;
      }
      case 'reload':
        modal.close();
        Promise.resolve(plugin.onExternalSettingsChange()).then(() => desk.refresh());
        break;
      case 'refresh':
        refreshUsage(true);
        break;
      case 'usage-info':
        if (mobile) break;
        show(
          '本机 Codex 用量',
          `<p>开启后，右栏将显示 Codex 用量。工作台会读取此电脑用户目录下 .codex/sessions 的会话日志，在本机汇总 token_count 用量和额度。此操作不需要登录，也不会上传日志。没有相应日志时可保持关闭。</p>${option('data-action="enable-usage"', 'pulse', '开启本机用量')}`,
        );
        break;
      case 'usage':
        if (mobile) break;
        if (!plugin.get('usage', false)) {
          act('usage-info', el);
          break;
        }
      case 'enable-usage': {
        if (mobile) break;
        const enable = key === 'enable-usage';
        if (!plugin.put('usage', enable)) {
          toast('无法保存本机偏好');
          break;
        }
        modal.close();
        usage = { days: {} };
        usageFiles.clear();
        if (page === 'settings') settings();
        else monitor();
        if (enable) refreshUsage();
        break;
      }
      case 'alerts':
        alerts();
        break;
      case 'search':
        search();
        break;
      case 'libsearch':
        search(page);
        break;
      case 'libsort':
        catalogViews[page].order = catalogViews[page].order === 'recent' ? 'title' : 'recent';
        library();
        break;
      case 'history':
        show(
          '最近阅读',
          recentDocs()
            .map(({ d, when }) => option('data-doc="' + d.id + '"', 'file', d.name, esc(when)))
            .join('') || '<p>暂无记录</p>',
        );
        break;
      case 'prev-doc': {
        const old = trail.pop();
        if (old) readNote(old.id, old.heading, old.position, true);
        break;
      }

      case 'todo-filter':
        menu(el, [['t:-1', '全部专题'], ...cats.map((c, i) => ['t:' + i, esc(c)])], 't:' + todoTopic);
        break;

      case 'autoplay':
        pause = !pause;
        plugin.put('pause', pause);
        schedule();
        settings();
        break;
      case 'layout': {
        const wide = !$('.board').classList.contains('wide');
        plugin.put('wide', wide);
        setWide(wide);
        if (page === 'settings') settings();
        break;
      }
      case 'today':
      case 'forward':
      case 'back':
      case 'range':
        if (key === 'range') range = range === 14 ? 7 : 14;
        else offset = key === 'today' ? 0 : offset + (key === 'forward' ? range : -range);
        timeline(readTodos(), true);
        break;

      case 'gprev':
      case 'gnext':
      case 'gnow':
        overviewOffset = key === 'gnow' ? 0 : overviewOffset + (key === 'gprev' ? -zoom : zoom);
        overview(key !== 'gnow');
        break;
      case 'todo-sort':
        todoSort = todoSort === 'old' ? 'new' : 'old';
        inbox();
        break;
    }
  }
  document.addEventListener('click', (e) => {
    const el = e.target.closest('button,[data-action]');
    if (!popup.contains(e.target) && el !== paletteButton) hidePopup();
    if (!el) {
      if (e.target === modal) {
        const r = modal.getBoundingClientRect();
        if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)
          modal.close();
      }
      return;
    }
    const d = el.dataset;
    if (d.tl) taskAction(el);
    else if (d.choice) {
      hidePopup();
      if (d.choice.startsWith('tl:')) return taskAction({ dataset: { tl: d.choice.slice(3) } });
      const [type, val] = d.choice.split(':');
      if (type === 'priority') {
        boardPriority = val;
        if (val !== 'all') $('#quickPriority').value = val;
        renderTodos();
      }
      if (type === 't') {
        todoTopic = +val;
        inbox();
      }
      if (type === 'a') act(val, el);
    } else if (d.action) act(d.action, el);
    else if (d.nav === 'projects') openOverview();
    else if (d.nav) navigate(d.nav);
    else if (d.openview) openOverview(d.openview);
    else if (d.tview) {
      todoView = d.tview;
      renderTodos();
    } else if (d.boardp) {
      boardPriority = d.boardp;
      renderTodos();
    } else if (d.toggle) changeTodo(d.toggle);
    else if (d.stepid) changeTodo(d.stepid, 'step');
    else if (d.display) {
      if (mode !== d.display) showTimelineCompleted = false;
      mode = d.display;
      overview();
    } else if (d.edit) {
      composeTodo(d.edit);
      if (d.field === 'todoOwner' || d.field === 'todoDue') $('#' + d.field)?.focus();
    } else if (d.duration === '1') inspectDay({ dataset: { datum: 0, kind: 'tokens' } });
    else if (d.duration) {
      durationDays = +d.duration;
      plugin.put('durationDays', durationDays);
      updateChart();
    } else if (d.week != null) weeklyReading(Number(d.week));
    else if (d.datum != null && mobile && d.kind === 'read' && el.closest('#readingStats'))
      weeklyReading(Math.floor(-Number(d.datum) / 7));
    else if (d.datum != null) inspectDay(el);
    else if (d.project != null) lift(+d.project);
    else if (d.folder != null) {
      navigate('home');
      lift(+d.folder);
    } else if (d.heat != null) {
      heatMode = +d.heat;
      plugin.put('heatMode', heatMode);
      updateMatrix();
    } else if (d.zoom) {
      zoom = +d.zoom;
      overview();
    } else if (d.timelineJump != null) {
      offset = Number(d.timelineJump);
      timeline(readTodos(), true);
      const bar = $('#calendar .bar[data-edit="' + d.task + '"]');
      bar?.focus({ preventScroll: true });
      bar?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    } else if (d.date) {
      overviewOffset = +d.date;
      overview();
    } else if (d.dir != null) {
      const view = catalogViews[page];
      view.folder = libraries[page].folders[Number(d.dir)];
      view.selected = '';
      library();
      $('.doc-list').scrollTop = 0;
      $('.tree .current')?.scrollIntoView({ block: 'nearest' });
    } else if (d.read != null) {
      const docId = Number(d.read);
      catalogViews[page].selected = docs[docId].path;
      if (window.innerWidth <= 760) readNote(docId);
      else {
        record(docs[docId]);
        library();
      }
    } else if (d.doc != null) readNote(d.doc, d.heading || '');
    else if (d.route != null) {
      routeIndex = +d.route;
      renderMap();
    } else if (d.skin) setTheme(!!+d.skin);
    else if (d.accent && Object.hasOwn(accents, d.accent)) {
      if (plugin.put('accent', d.accent)) {
        plugin.tintRibbon?.();
        applyAccent();
      } else toast('主题色未保存，请检查工作台同步状态');
    } else if (d.searchscope) {
      searchScope = d.searchscope;
      results();
      $('#find').focus();
    }
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !modal.open) {
      if (picking) {
        cancelPick();
        settle();
      }
      if (popup.classList.contains('appearance')) paletteButton.focus({ preventScroll: true });
      hidePopup();
      closePanel();
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      hidePopup();
      if (pageController) pageController.search();
      else search();
    }
  });
  modal.addEventListener('close', () => {
    if (modal.open) return;
    disposeFolio?.();
    schedule();
    if (dirty && page === 'home' && !modal.open && !closedView) desk.refresh(false);
  });
  let mobileResize;
  window.addEventListener('resize', () => {
    hideTip();
    hidePopup();
    if (!narrow()) closePanel();
    if (!mobile) return;
    clearTimeout(mobileResize);
    mobileResize = setTimeout(() => {
      const input = document.activeElement;
      if (input?.matches('input,textarea,select'))
        input.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }, 120);
  });

  // Confine pointer highlights to the panel under the mouse.
  const paneSelector =
    '.metric,.quota-card,.summary-card,.rail,#tasks,.inspector,#readingStats,.timeline,.read-card,.note-card';
  const followsPointer = matchMedia(
    '(any-hover:hover) and (any-pointer:fine) and (prefers-reduced-motion:no-preference)',
  );
  let spotlight = 0,
    litCard = null,
    point = null;
  function resetLight() {
    cancelAnimationFrame(spotlight);
    spotlight = 0;
    point = null;
    if (!litCard) return;
    for (const key of ['x', 'y']) litCard.style.removeProperty('--vg-' + key);
    litCard.classList.remove('vg-lit');
    litCard = null;
  }
  function drawLight() {
    spotlight = 0;
    if (!litCard?.isConnected || !point) {
      resetLight();
      return;
    }
    const r = litCard.getBoundingClientRect();
    if (!r.width || !r.height) return;
    const u = Math.min(1, Math.max(0, (point.x - r.left) / r.width));
    const v = Math.min(1, Math.max(0, (point.y - r.top) / r.height));
    litCard.style.setProperty('--vg-x', (u * 100).toFixed(1) + '%');
    litCard.style.setProperty('--vg-y', (v * 100).toFixed(1) + '%');
    litCard.classList.add('vg-lit');
  }
  document.addEventListener(
    'pointermove',
    (e) => {
      const card =
        followsPointer.matches && e.pointerType !== 'touch' ? e.target.closest(paneSelector) : null;
      if (card !== litCard) {
        resetLight();
        litCard = card;
      }
      if (!card) return;
      point = { x: e.clientX, y: e.clientY };
      if (!spotlight) spotlight = requestAnimationFrame(drawLight);
    },
    { passive: true },
  );
  document.addEventListener('pointerleave', resetLight);
  document.addEventListener('pointercancel', resetLight);
  window.addEventListener('blur', resetLight);
  followsPointer.addEventListener('change', resetLight);
  document.addEventListener('pointerdown', (e) => {
    if (reduced.matches) return;
    const el = e.target.closest(
      '.metric,.summary-card,.entry,.tool,.read-card,.todo-toggle,.quota-card,.usage-row button',
    );
    if (!el) return;
    el.animate([{ scale: '1' }, { scale: '.978' }, { scale: '1' }], { duration: 210, easing: 'ease-out' });
  });

  function showDate() {
    $('#date').textContent =
      now.toLocaleDateString('zh-CN', { year: 'numeric', month: 'long', day: 'numeric' }) +
      '　星期' +
      '日一二三四五六'[now.getDay()];
  }
  showDate();
  $$('[data-icon]').forEach((el) => (el.innerHTML = icon(el.dataset.icon)));

  function brandIcon() {
    $('.logo').innerHTML = `<svg viewBox="0 0 100 100" fill="none" aria-hidden="true">
 <defs><linearGradient id="crystal-edge" x1=".1" y1="0" x2=".8" y2="1"><stop stop-color="hsl(var(--hue) 84% 86%)"/><stop offset=".47" stop-color="hsl(var(--hue) 84% 58%)"/><stop offset="1" stop-color="hsl(var(--hue) 84% 32%)"/></linearGradient></defs>
 <path fill="hsl(var(--hue) 84% 43%)" d="M60 5 29 27 22 44 9 61 22 86 58 95 89 75 79 50 83 34 68 7Q65 2 60 5Z"/>
 <path fill="hsl(var(--hue) 84% 80%)" d="M29 27 60 5Q65 2 68 7L51 31Z"/><path fill="hsl(var(--hue) 84% 38%)" d="M68 7 83 34 79 50 51 31Z"/><path fill="hsl(var(--hue) 84% 68%)" d="M29 27 51 31 40 59 9 61 22 44Z"/>
 <path fill="hsl(var(--hue) 84% 24%)" d="M9 61 40 59 58 95 22 86Z"/><path fill="hsl(var(--hue) 84% 28%)" d="M79 50 89 75 58 95 67 66Z"/><path fill="url(#crystal-edge)" d="M51 31 79 50 67 66 58 95 40 59Z"/>
 <g stroke="hsl(var(--hue) 84% 91%)" stroke-opacity=".43" stroke-width="1.6" stroke-linejoin="round">${facets}</g></svg>`;
  }
  brandIcon();
  if (mobile) {
    const crystal = document.createElement('i');
    crystal.className = 'pocket-brand';
    crystal.innerHTML = $('.brand .logo').innerHTML.replaceAll('crystal-edge', 'pocket-edge');
    $('.head').prepend(crystal);
    const shortcut = $('[data-action=report]');
    shortcut.title = data.report ? '周报' : '最近更新';
    shortcut.setAttribute('aria-label', shortcut.title);
  }

  function updateIndex(next, manual) {
    // Never remap numeric note IDs under an open reader, menu or search.
    if (modal.open || !popup.hidden || (!manual && page !== 'home')) {
      dirty = true;
      return false;
    }
    const topic = cats[todoTopic];
    const previous = projects;
    data = next;
    ({ docs, routes, reviews, pending, projects, cats, libraries } = indexFor(data));
    dirty = false;
    updateReport();
    todoTopic = cats.indexOf(topic);
    if (!routes[routeIndex]) routeIndex = 0;
    refreshDeck(previous);
    $('[data-action=resources]').title = '更多工作入口';
    if (page === 'home') {
      renderRecent();
      if (!plugin.get('usage', false)) monitor();
    }
    if (manual) {
      if (page === 'library' || page === 'technical') library();
      else if (page === 'inbox') inbox();
      else if (page === 'map') renderMap();
      else if (page === 'settings') settings();
      else if (page === 'home') refreshUsage();
      toast('工作台已刷新');
    }
    return true;
  }
  function setCompact(compact) {
    $('#app').classList.toggle('compact', compact);
    const button = $('[data-action=collapse]');
    button.title = compact ? '展开侧栏' : '收起侧栏';
    button.setAttribute('aria-label', button.title);
  }
  function setWide(wide) {
    $('.board').classList.toggle('wide', wide);
    const button = $('.toolbar [data-action=layout]');
    button.innerHTML = icon(wide ? 'folder' : 'list');
    button.title = wide ? '切换文件夹视图' : '切换列表视图';
    button.setAttribute('aria-label', button.title);
  }
  function applyPreferences() {
    paintProfile();
    showUsed = plugin.get('showUsed', false);
    heatMode = plugin.get('heatMode', 0);
    durationDays = plugin.get('durationDays', 30);
    if (plugin.get('usage', false) && plugin.get('shareSummary', false))
      usage = newerSummary(plugin.get('usageSummary'), cleanSummary(usage)) || usage;
    pause = plugin.get('pause', false) || reduced.matches;
    todoOrder = plugin.get('todoOrder', 'default');
    listSort = plugin.get('listOrder', 'manual');
    setWide(!mobile && plugin.get('wide', false));
    setCompact(plugin.get('compact', false));
    setTheme(plugin.get('light', false), false);
  }
  applyPreferences();
  navigate(desk.mapRequest ? 'mindmaps' : desk.lastPage || 'home');
  refreshUsage();
  return {
    updateIndex,
    readingChanged() {
      if (page === 'home') {
        renderRecent();
        renderReading();
      }
    },
    syncChanged() {
      const label = $('#syncStatus');
      if (label) label.textContent = plugin.syncLabel();
    },
    restore() {
      applyPreferences();
      if (libraries.preference !== plugin.get('technicalFolder', '')) {
        libraries = documentLibraries(docs);
        if (page === 'technical') library();
      }
      schedule();
      if (page === 'home') {
        renderTodos();
        renderRecent();
        renderReading();
        monitor();
      } else if (page === 'projects') overview(true);
      else if (page === 'settings') settings();
    },
    openMindmap(link) {
      if (page === 'mindmaps') pageController.jump(link);
      else {
        desk.mapRequest = link;
        navigate('mindmaps');
      }
    },
    get galaxyView() {
      return galaxy?.view;
    },
    destroy() {
      pageController?.destroy();
      cancelPick();
      disposeFolio?.();
      timelineResize.disconnect();
      clearTimeout(mobileResize);
      closeGalaxy();
      clearTimeout(timer);
      clearTimeout(wheelTimer);
      clearTimeout(queryTimer);
      cancelAnimationFrame(moving);
      clearTimeout(toastTimer);
      cancelAnimationFrame(amountAnimation);
      resetLight();
      followsPointer.removeEventListener('change', resetLight);
      closedView = true;
    },
    stale() {
      dirty = true;
      $('[data-action=resources]').title = '知识库索引有更新';
      if (!modal.open && popup.hidden && page === 'home') desk.refresh(false);
    },
    tick() {
      if (closedView || document.hidden || modal.open || !popup.hidden || !desk.frame?.offsetWidth) return;
      const today = new Date(),
        dayChanged = dateKey(now) !== dateKey(today);
      if (dayChanged) {
        now = today;
        showDate();
        if (page === 'home' && !plugin.get('usage', false)) monitor();
      }
      if (page === 'home' && dirty) desk.refresh(false);
      if (page !== 'home' && page !== 'projects') return;
      if (dayChanged || lastTodos !== JSON.stringify(readTodos())) {
        if (page === 'projects') overview(true);
        else renderTodos();
      }
      if (page === 'home') {
        renderRecent();
        renderReading();
        refreshUsage();
      }
    },
  };
}

/* @planning */

/* @mindmaps */

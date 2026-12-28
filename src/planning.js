// The plan is independent from personal todos and never touches Markdown files.
function emptyPlanning() {
  return { schema: 1, lines: [], goals: [], tasks: [], markers: [], range: null, pitch: 'auto' };
}
function planningData(data) {
  const check = (ok) => {
    if (!ok) throw Error('Invalid planning.json');
  };
  const title = (s) => typeof s === 'string' && s.trim() && s.length <= 200;
  const month = (n) => Number.isInteger(n) && n >= 1900 * 12 && n < 10000 * 12;
  const range = (a, b) => month(a) && month(b) && a <= b;
  const ids = new Set();
  const key = (id) => {
    check(typeof id === 'string' && /^[a-z0-9_-]{1,80}$/i.test(id) && !ids.has(id));
    ids.add(id);
    return id;
  };
  check(data?.schema === 1 && ['lines', 'goals', 'tasks', 'markers'].every((k) => Array.isArray(data[k])));
  check(data.lines.every(title) && new Set(data.lines).size === data.lines.length);
  check(
    data.range === null || (Array.isArray(data.range) && data.range.length === 2 && range(...data.range)),
  );
  check(['auto', '30', '40', '50'].includes(data.pitch));
  const item = (r) => {
    check(
      title(r.title) &&
        range(r.a, r.b) &&
        Number.isInteger(r.t) &&
        !!data.lines[r.t] &&
        typeof r.memo === 'string',
    );
    return { id: key(r.id), t: r.t, title: r.title, a: r.a, b: r.b, memo: r.memo };
  };
  const goals = data.goals.map(item),
    parents = new Map(goals.map((g) => [g.id, g]));
  const tasks = data.tasks.map((r) => {
    const t = item(r);
    check(parents.get(r.parent)?.t === r.t);
    return { ...t, parent: r.parent, ...(r.suggested === true ? { suggested: true } : {}) };
  });
  const markers = data.markers.map((m) => {
    check(month(m.n) && title(m.title) && typeof m.info === 'string');
    return { id: key(m.id), n: m.n, title: m.title, info: m.info };
  });
  return {
    schema: 1,
    lines: data.lines.slice(),
    goals,
    tasks,
    markers,
    range: data.range?.slice() ?? null,
    pitch: data.pitch,
  };
}
function mergePlanning(base, local, remote) {
  function choose(a, b, c) {
    if (same(a, b)) return c;
    if (same(a, c) || same(b, c)) return b;
    throw Error('Concurrent planning edit');
  }
  const next = { schema: 1 };
  for (const k of ['lines', 'range', 'pitch']) next[k] = choose(base[k], local[k], remote[k]);
  for (const k of ['goals', 'tasks', 'markers']) {
    const [a, b, c] = [base, local, remote].map((s) => new Map(s[k].map((r) => [r.id, r])));
    next[k] = [...new Set([...b.keys(), ...c.keys()])]
      .map((id) => choose(a.get(id), b.get(id), c.get(id)))
      .filter(Boolean);
  }
  return planningData(next);
}
class WorkbenchFileStore {
  constructor(plugin, key, label, empty, validate, merge) {
    this.key = key;
    this.label = label;
    this.empty = empty;
    this.validate = validate;
    this.merge = merge;
    this.plugin = plugin;
    this.adapter = plugin.app.vault.adapter;
    this.path = plugin.manifest.dir + '/' + key + '.json';
    this.listeners = new Set();
    this.pending = 0;
  }
  parse(raw) {
    return this.validate(JSON.parse(raw.replace(/^\uFEFF/, '')));
  }
  notify() {
    for (const fn of this.listeners) {
      try {
        fn();
      } catch (err) {
        console.error('Workbench ' + this.key, err);
      }
    }
  }
  reload() {
    const p = this.plugin;
    if (this.pending || p.gone || this.conflict) return p.saving;
    p.saving = p.saving.then(async () => {
      if (this.pending || p.gone) return;
      let next;
      try {
        if (await this.adapter.exists(this.path)) {
          next = this.parse(await this.adapter.read(this.path));
          this.exists = true;
        } else {
          if (
            this.exists ||
            p.readUnavailable ||
            !(await this.adapter.exists(p.manifest.dir + '/manifest.json'))
          )
            throw Error('Unavailable');
          next = this.empty();
        }
      } catch {
        if (!this.unavailable) {
          this.unavailable = true;
          this.notify();
          new Notice(this.label + '暂时无法读取，已暂停写入。请检查 ' + this.key + '.json 或等待同步完成。', 8000);
        }
        return;
      }
      if (!this.pending && (this.unavailable || !same(this.value, next))) {
        this.value = next;
        this.unavailable = false;
        this.notify();
      }
    });
    return p.saving;
  }
  save(base, next) {
    const p = this.plugin;
    if (!this.value || p.gone || p.blocked || p.readUnavailable || this.unavailable || this.conflict)
      return false;
    const draft = this.validate(next);
    this.pending++;
    p.saving = p.saving
      .then(async () => {
        if (this.conflict) return;
        try {
          if (p.blocked || p.readUnavailable || this.unavailable) throw Error('Store unavailable');
          let merged;
          const update = (raw) => {
            const disk = this.parse(raw);
            merged = this.merge(base, draft, disk);
            return JSON.stringify(merged, null, 2) + '\n';
          };
          if (await this.adapter.exists(this.path)) {
            // Re-read inside the adapter's transaction, not when the dialog opens.
            if (this.adapter.process) await this.adapter.process(this.path, update);
            else await this.adapter.write(this.path, update(await this.adapter.read(this.path)));
          } else {
            if (
              this.exists ||
              p.readUnavailable ||
              !(await this.adapter.exists(p.manifest.dir + '/manifest.json'))
            )
              throw Error('Missing file');
            merged = this.merge(base, draft, this.empty());
            await this.adapter.write(this.path, JSON.stringify(merged, null, 2) + '\n');
          }
          this.exists = true;
          this.value = merged;
          p.scheduleSync();
        } catch {
          this.conflict = true;
        }
      })
      .finally(() => {
        if (this.conflict) {
          let saved = false;
          try {
            localStorage.setItem(p.prefix + this.key + 'Recovery', JSON.stringify(draft));
            saved = true;
          } catch {}
          if (this.pending === 1)
            new Notice(
              this.label + '保存失败或存在同步冲突。' +
                (saved ? '本机已暂存修改。' : '请先备份修改。') +
                '请核对 ' + this.key + '.json 后重新加载插件。',
              12000,
            );
        }
        if (--this.pending === 0) this.notify();
      });
    return true;
  }
}


class PlanningStore extends WorkbenchFileStore {
  constructor(plugin) {
    super(plugin, 'planning', '工作规划', emptyPlanning, planningData, mergePlanning);
  }
}

// Keep whole months in view, except when even one month needs horizontal scrolling.
function planningScale(view, months, mode, preferred = 0) {
  const minimum = mode === 'm' ? 184 : 64;
  // A long title can widen one period, but should not crowd later periods off the screen.
  const target = Math.max(minimum, Math.min(preferred, mode === 'm' ? 252 : 84));
  const fit = Math.min(Math.floor(view / minimum), Math.round(view / target));
  const count = Math.min(months, Math.max(1, fit));
  const unit = Math.max(minimum, view / count);
  return { unit, columns: view < minimum ? view / unit : count, width: months * unit };
}

// The stored months are inclusive. Only January through December is an annual goal.
function annualGoal(r) {
  return r.a % 12 === 0 && r.b === r.a + 11;
}

function objectiveNumber(r) {
  const match = /^O(\d+)\s*[-–—]/.exec(r.title);
  return match ? Number(match[1]) : Infinity;
}

function comparePlanningGoals(a, b) {
  return Number(annualGoal(b)) - Number(annualGoal(a)) ||
    a.a - b.a || a.b - b.b || objectiveNumber(a) - objectiveNumber(b) || 0;
}

function packPlanningRow(items, mode, low, high, firstVisible, columns) {
  // At the same visible start, put longer tasks above the ones that finish first.
  if (mode === 'm') {
    items.sort((i, j) =>
      Math.max(low, i.r.a) - Math.max(low, j.r.a) || Math.min(high, j.r.b) - Math.min(high, i.r.b),
    );
  } else {
    items.sort((i, j) => comparePlanningGoals(i.r, j.r));
  }
  // Reserve the top rows only in years that have annual goals. A cross-year bar
  // must clear every annual row it intersects, including the following January.
  const annualRows = new Map();
  const ends = [];
  let count = 1;
  for (const item of items) {
    const { r } = item;
    const year = Math.floor(r.a / 12);
    let lane = 0;
    if (mode === 'q' && annualGoal(r)) {
      lane = annualRows.get(year) || 0;
      annualRows.set(year, lane + 1);
    } else {
      if (annualRows.size) {
        for (let y = year; y <= Math.floor(r.b / 12); y++)
          lane = Math.max(lane, annualRows.get(y) || 0);
      }
      while (ends[lane] >= r.a) lane++;
      ends[lane] = r.b;
    }
    item.lane = lane;
    count = Math.max(count, lane + 1);
  }
  // Viewport ranking would move an annual goal or reorder numbered objectives.
  if (mode === 'm' || count === 1 || annualRows.size ||
      items.some(({ r }) => Number.isFinite(objectiveNumber(r)))) return count;

  const totals = ends.map(() => 0);
  for (const { lane, r } of items) {
    const overlap = Math.max(
      0,
      Math.min(r.b, firstVisible + columns - 1) - Math.max(r.a, firstVisible) + 1,
    );
    totals[lane] +=
      Math.min(high, r.b) -
      Math.max(low, r.a) +
      1 +
      overlap * 100 +
      (r.a <= firstVisible && firstVisible <= r.b ? 1000 : 0);
  }
  const order = ends.map((_, i) => i).sort((a, b) => totals[b] - totals[a]);
  const indices = [];
  order.forEach((lane, i) => (indices[lane] = i));
  for (const item of items) item.lane = indices[item.lane];
  return count;
}

// Mounted in the existing workbench document. No second iframe or script permissions.
function openPlanning(window, document, plugin, icon, hidePopup) {
  const store = plugin.plans;
  const host = document.createElement('section');
  host.id = 'planner';
  host.setAttribute('aria-label', '工作规划');
  document.querySelector('#page').append(host);
  const root = host.attachShadow({ mode: 'open' });
  root.append(document.querySelector('#plan-template').content.cloneNode(true));
  const main = root.querySelector('main');
  const header = document.querySelector('.head');
  const search = document.createElement('label');
  search.className = 'search rim plan-search';
  search.innerHTML =
    icon('search') +
    '<input type="search" aria-label="搜索季度目标或月度任务" placeholder="搜索季度目标或月度任务…" autocomplete="off"><kbd>⌘ K</kbd>';
  const find = search.querySelector('input');
  const review = document.createElement('button');
  review.className = 'rim plan-review';
  review.innerHTML = icon('book') + '<span>季度清单</span>' + icon('down');
  review.title = '查看当前时间范围内的清单';
  header.classList.add('planning-open');
  header.querySelector('.search').after(search);
  header.querySelector('.actions').append(review);
  const events = new window.AbortController(),
    { signal } = events;
  const dispose = () => {
    events.abort();
    header.classList.remove('planning-open');
    review.remove();
    search.remove();
    host.remove();
  };
  let planner;
  function refresh() {
    if (signal.aborted) return;
    if (planner) planner.update();
    else if (store.value && !store.unavailable) {
      planner = mountPlanning(window, root, store, find, review, icon, events);
    } else if (store.unavailable)
      main.querySelector('.reading-plan').textContent = '暂时无法读取规划，文件恢复后会自动重试。';
  }
  store.listeners.add(refresh);
  store
    .reload()
    .then(refresh)
    .catch((err) => {
      if (signal.aborted) return;
      console.error('Workbench planning', err);
      main.textContent = '无法显示工作规划，请重新打开工作台。';
    });
  review.onclick = () => {
    hidePopup();
    planner?.list();
  };
  return {
    theme() {
      planner?.theme();
    },
    search() {
      if (!root.querySelector('dialog').open) find.focus();
    },
    destroy() {
      store.listeners.delete(refresh);
      planner?.destroy();
      dispose();
    },
  };
}

function mountPlanning(window, root, store, find, review, icon, events) {
  const { document, FormData, ResizeObserver } = window;
  const { signal } = events;
  const wrap = root.querySelector('.planner-root');
  const handheld = document.documentElement.classList.contains('handheld');
  root.host.classList.toggle('is-handheld', handheld);
  const namesForIcons = {
    arrow: 'arrow-right',
    density: 'move-vertical',
    platform: 'layers',
    governance: 'shield-check',
    resources: 'database',
  };
  const ic = (k) => icon(namesForIcons[k] || k);
  const $ = (s) => root.querySelector(s),
    $$ = (s) => [...root.querySelectorAll(s)];
  const esc = (v) =>
    String(v ?? '').replace(
      /[&<>"']/g,
      (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
    );
  const uniqueId = () =>
    Array.from(window.crypto.getRandomValues(new Uint32Array(4)), (n) =>
      n.toString(16).padStart(8, '0'),
    ).join('');
  const requestAnimationFrame = window.requestAnimationFrame.bind(window);
  const matchMedia = window.matchMedia.bind(window);
  let dark;
  function theme() {
    dark = !document.documentElement.classList.contains('light');
    wrap.classList.toggle('dark', dark);
    for (const row of $$('.track')) row.style.setProperty('--tone', colors()[+row.dataset.line % 3]);
  }
  theme();
  $('.reading-plan').remove();

  const month = (s) => +s.slice(0, 4) * 12 + Number(s.slice(5, 7)) - 1,
    fmt = (n) => Math.floor(n / 12) + '-' + String((n % 12) + 1).padStart(2, '0'),
    stamp = (n) => fmt(n).replace('-', '.'),
    mm = (n) => (n % 12) + 1 + ' 月',
    qStart = (n) => n - (n % 3),
    qn = (n) => Math.floor(n / 12) + ' Q' + (1 + Math.floor((n % 12) / 3)),
    clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const now = new Date(),
    todayMonth = now.getFullYear() * 12 + now.getMonth();
  const start = 1900 * 12,
    limit = 9999 * 12 + 11;
  const current = qStart(todayMonth);
  let cur = current,
    mode = 'q',
    team = -1,
    query = '',
    undo = [],
    edit = false,
    focusId = '';
  const board = $('#board'),
    reduce = matchMedia('(prefers-reduced-motion:reduce)');
  let low = todayMonth,
    high = todayMonth + 24;
  let pitchChoice = 'auto',
    geometry = null,
    selectionLock = null,
    pan = null,
    dragging = null,
    ignoreUntil = 0;

  function toast(msg) {
    if (store.unavailable || store.conflict || store.plugin.blocked || store.plugin.readUnavailable) return;
    const n = $('#notice');
    n.textContent = msg;
    n.classList.add('show');
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => n.classList.remove('show'), 2900);
  }
  const dlg = $('#details');
  function panel(title, sub, content, footer = '', wide = false) {
    dlg.className = wide ? 'wide' : '';
    dlg.innerHTML = `<div class="dialoghead"><div><small>${esc(sub)}</small><h2 id="caption">${esc(title)}</h2></div><button data-act="close" aria-label="关闭">${ic('x')}</button></div><div class="body">${content}</div>${footer ? '<div class="form-actions">' + footer + '</div>' : ''}`;
    if (!dlg.open) dlg.showModal();
    dlg.querySelector('.body').scrollTop = 0;
  }
  const button = (k, txt, key = '', style = 'pill') =>
    `<button type="button" class="${style}" data-act="${k}">${key ? ic(key) : ''}${txt}</button>`;
  const options = (list, v) =>
    list
      .map(([key, name]) => `<option value="${esc(key)}" ${key == v ? 'selected' : ''}>${esc(name)}</option>`)
      .join('');
  const field = (name, title, val, ty = 'text', extra = '') =>
    `<label>${title}<input name="${name}" value="${esc(val)}" type="${ty}" ${extra}></label>`;
  const select = (name, title, opts, v) =>
    `<label>${title}<select name="${name}">${options(opts, v)}</select></label>`;
  const area = (name, title, val, extra = '') =>
    `<label>${title}<textarea name="${name}" rows="2" ${extra}>${esc(val)}</textarea></label>`;

  let snapshot = store.value;
  let names, goals, tasks, markers, customRange;
  const snap = () =>
    planningData({ schema: 1, lines: names, goals, tasks, markers, range: customRange, pitch: pitchChoice });
  function loadPlan(data) {
    const value = planningData(data);
    ({ lines: names, goals, tasks, markers, range: customRange, pitch: pitchChoice } = value);
  }
  loadPlan(snapshot);
  function mark() {
    undo.push(snap());
    if (undo.length > 30) undo.shift();
  }
  function persist() {
    const next = snap();
    if (same(snapshot, next)) return;
    if (!store.save(snapshot, next)) {
      loadPlan(snapshot);
      undo = [];
      if (team >= names.length) team = -1;
      new Notice('当前无法保存修改，请检查工作台同步状态。', 6000);
    } else snapshot = next;
  }
  function restore(data) {
    const range = customRange,
      pitch = pitchChoice;
    loadPlan(data);
    customRange = range;
    pitchChoice = pitch;
    if (team >= names.length) team = -1;
    focusId = '';
    persist();
    render();
  }
  function syncPlan() {
    const stopped =
      store.unavailable || store.conflict || store.plugin.blocked || store.plugin.readUnavailable;
    const warning = $('#plan-warning');
    warning.hidden = !stopped;
    warning.textContent = store.conflict
      ? '规划未保存，请先核对 planning.json 并重新加载插件。'
      : '文件暂时不可用，已暂停编辑。';
    if (stopped || store.pending || same(store.value, snapshot) || dlg.open || dragging || pan) return;
    snapshot = store.value;
    loadPlan(snapshot);
    undo = [];
    resetFilter();
    [low, high] = customRange || defaultRange();
    cur = aligned(cur);
    render(true);
    toast('已载入同步后的规划');
  }
  dlg.addEventListener('close', syncPlan);
  function lineForm(t = -1, thenNew = false) {
    panel(
      t < 0 ? '新增业务线' : '编辑业务线',
      '工作规划',
      `<form id="line-form">${field('name', '业务线名称', names[t] || '', 'text', 'required maxlength="24" placeholder="填写名称"')}<p class="error" role="alert"></p></form>`,
      button('close', '取消') + '<button class="primary" form="line-form">保存</button>',
    );
    const f = $('#line-form');
    f.onsubmit = (e) => {
      e.preventDefault();
      const name = f.elements.name.value.trim();
      if (!name || names.some((s, i) => i !== t && s === name)) {
        f.querySelector('.error').textContent = '请填写不重复的名称';
        return;
      }
      if (names[t] !== name) {
        mark();
        if (t < 0) {
          names.push(name);
          t = names.length - 1;
        } else names[t] = name;
        persist();
        resetFilter();
        render();
      }
      if (thenNew && names[t]) form(null, false, t);
      else dlg.close();
    };
  }
  function manageLines() {
    panel(
      '业务线',
      '工作规划',
      names
        .map(
          (n, i) => `<button class="linked" data-line-edit="${i}"><b>${esc(n)}</b>${ic('pencil')}</button>`,
        )
        .join('') || '<p>先创建一条业务线，即可开始安排目标和任务。</p>',
      button('close', '返回') + button('line', '新增业务线', 'plus', 'primary'),
    );
  }
  function removeEntry(id) {
    const r = byId(id);
    if (!r) return;
    if (!r.parent && children(r).length) {
      panel(
        '目标下仍有任务',
        r.title,
        '<p>请先将月度任务移到其他目标，或单独删除任务。</p>',
        button('close', '关闭') + `<button class="primary" data-info="${id}">查看任务</button>`,
      );
      return;
    }
    panel(
      '确认删除' + (r.parent ? '任务' : '目标') + '？',
      spanText(r),
      `<p>${esc(r.title)}</p>`,
      `<button class="pill" data-set="${id}">取消</button><button class="primary gate-confirm" data-delete-entry="${id}">确认删除</button>`,
    );
  }

  const byId = (id) => goals.find((x) => x.id === id) || tasks.find((x) => x.id === id),
    children = (g) => tasks.filter((r) => r.parent === g.id);
  const cross = (x, a, b) => x.a <= b && x.b >= a;
  const spanText = (r) => stamp(r.a) + (r.a === r.b ? '' : ' – ' + stamp(r.b));
  const colors = () => (dark ? ['#9CAFFF', '#63D6C0', '#FFAB88'] : ['#5379EC', '#169D89', '#E47D50']);
  const trackIcon = (t) => ic(['platform', 'governance', 'resources'][t % 3]);
  const matches = (r) => !query || [names[r.t], r.title, r.memo].join(' ').toLowerCase().includes(query);

  const periodName = () => ({ q: '季度', m: '月度' })[mode];
  const stepSize = () => ({ q: 3, m: 1 })[mode];
  const periodStart = (n, m = mode) => (m === 'q' ? qStart(n) : n);
  const aligned = (n, m = mode) => Math.max(low, periodStart(clamp(n, low, high), m));
  const canGoBack = () => cur > low;
  const canGoNext = () => periodStart(cur) + stepSize() <= high;
  const dateLabel = () => (mode === 'q' ? qn(cur) : stamp(cur));
  function syncControls() {
    const label = dateLabel(),
      btn = $('#tools .date');
    if (btn.textContent !== label) btn.textContent = label;
    btn.setAttribute('aria-label', '定位时间，' + label);
    $('#tools [data-act=prev]').disabled = !canGoBack();
    $('#tools [data-act=next]').disabled = !canGoNext();
    $('#grid').setAttribute('aria-label', periodName() + ' OKR，' + label);
  }
  const source = () =>
    (mode === 'm' ? tasks : goals).filter((r) => {
      if (!cross(r, low, high) || (team !== -1 && team !== r.t) || (focusId && r.parent !== focusId))
        return false;
      if (!query || matches(r)) return true;
      return r.parent ? matches(byId(r.parent)) : children(r).some(matches);
    });
  function pos(n, g = geometry) {
    return (n - low) * g.unit;
  }
  function viewMonth(g = geometry) {
    return low + g.grid.scrollLeft / g.unit;
  }
  function positionFor(n, g = geometry) {
    const offset = mode === 'q' && g.columns >= 6 ? 3 : 0;
    return clamp(pos(n - offset, g), 0, g.maxX);
  }
  function step(dir) {
    const next = aligned(periodStart(cur) + dir * stepSize());
    if (next !== cur) locate(next);
  }
  function locate(n) {
    cur = aligned(n);
    const g = geometry;
    const x = positionFor(cur, g);
    selectionLock = Math.abs(g.grid.scrollLeft - x) < 0.6 ? null : { x };
    g.grid.scrollTo({ left: x, behavior: reduce.matches ? 'instant' : 'smooth' });
    syncControls();
    paint(g, true);
  }

  function tools() {
    const word = { q: '季', m: '月' }[mode];
    $('#tools').innerHTML = `<div class="switch" role="group" aria-label="展示方式">${[
      ['q', '季度'],
      ['m', '月度'],
    ]
      .map(
        ([id, t]) => '<button data-mode="' + id + '" aria-pressed="' + (id === mode) + '">' + t + '</button>',
      )
      .join('')}</div>
 <div class="period"><div class="stepper"><button data-act="prev" class="small" aria-label="上一${word}" ${canGoBack() ? '' : 'disabled'}>${ic('left')}</button><button class="date" data-act="jump" aria-haspopup="dialog" title="定位时间"></button><button class="small" data-act="next" aria-label="下一${word}">${ic('right')}</button></div><button class="pill" data-act="today" title="回到本${word}">本${word}</button></div>
 <div class="right">${undo.length ? '<button class="pill" data-act="undo" aria-label="撤销上次编辑" title="撤销上次编辑" aria-keyshortcuts="Meta+Z Control+Z">' + ic('undo') + '撤销</button>' : ''}
 <label class="filter-select">${ic('list-filter')}<select class="pill" id="team" aria-label="业务线">${options([...['全部业务线', ...names].map((n, i) => [i - 1, n]), [-2, '管理业务线…']], team)}</select>${ic('down')}</label>
 <button class="pill" aria-pressed="${edit}" data-act="edit" aria-label="${edit ? '完成编辑' : '编辑排期'}">${ic(edit ? 'check' : 'pencil')}<span>${edit ? '完成编辑' : '编辑排期'}</span></button>
 <button class="primary" data-act="new" aria-label="${mode === 'm' ? '新增任务' : '新增目标'}">${ic('plus')}${mode === 'm' ? '新增任务' : '新增目标'}</button></div>`;
    review.querySelector('span').textContent = mode === 'm' ? '任务清单' : '季度清单';
    review.setAttribute('aria-label', '查看' + review.querySelector('span').textContent);
  }

  function row(t, rows) {
    const mark = `<span class="trackname"><b>${trackIcon(t)}</b><span class="business">${esc(names[t])}</span>${ic('right')}</span>`;
    return `<div class="line track" data-line="${t}" style="--tone:${colors()[t % 3]}">
  <button class="names" data-team="${t}" title="${mode === 'm' ? '筛选业务线' : '查看月度任务'}">${mark}</button>
  <div class="gridtime"><div class="strip">${rows
    .map((r) => {
      const tip = esc(
        r.title + ' · ' + spanText(r) + (r.parent ? '　' + byId(r.parent).title : '') + '　' + r.memo,
      );
      return `<button data-bar="${r.id}" class="bar ${r.parent ? 'taskbar' : 'goalbar'}" title="${tip}" aria-label="${tip}">
   ${edit && r.a >= low ? '<i class="handle left" data-edge="a"></i>' : ''}<i class="label-box"><i class="anchor"><span>${esc(r.title)}</span></i></i>${edit && r.b <= high ? '<i class="handle end" data-edge="b"></i>' : ''}</button>`;
    })
    .join(
      '',
    )}<button class="addrow" data-add="${t}" hidden>${ic('plus')}${mode === 'm' ? '添加任务' : '添加目标'}</button></div></div></div>`;
  }
  function milestones() {
    const groups = new Map();
    for (const m of sortedMarkers()) {
      if (m.n < low || m.n > high) continue;
      if (!groups.has(m.n)) groups.set(m.n, []);
      groups.get(m.n).push(m);
    }
    return `<div class="line gates">
 <div class="names">
  <button class="gate-list" data-act="gates" title="管理部门里程碑" aria-label="管理部门里程碑">${ic('flag')}<span>部门里程碑</span></button>
  <button class="gate-plus" data-act="addMarker" title="新增里程碑" aria-label="新增里程碑">${ic('plus')}</button>
 </div><div class="gridtime"><div class="strip">
 ${[...groups]
   .map(([n, items]) => {
     const label = items.length === 1 ? items[0].title : items.length + ' 项里程碑';
     const help = stamp(n) + '　' + items.map((m) => m.title).join('、');
     return `<button class="pin" data-mark="${n}" title="${esc(help)}" aria-label="${esc(help)}"><i></i><span>${esc(label)}</span></button>`;
   })
   .join('')}
 </div></div></div>`;
  }
  function sizeMarkers(g) {
    // Keep each label to its diamond's right, independent of the scroll position.
    g.pins.forEach((p, i) => {
      const x = pos(+p.dataset.mark + 0.5, g);
      const next = g.pins[i + 1];
      const room = next ? pos(+next.dataset.mark + 0.5, g) - x - 10 : g.width - x - 1;
      p.style.left = x + 'px';
      p.style.maxWidth = clamp(room, 20, 218) + 'px';
    });
  }

  function gridHead() {
    return `<div class="top">
 <h2>${periodName()} OKR</h2>
 <div class="plan-controls">
 <button class="range-label" data-act="range" aria-label="规划范围 ${stamp(low)} 至 ${stamp(high)}" title="设置规划范围">${ic('calendar')}<span>${stamp(low)} – ${stamp(high)}</span><strong>范围</strong>${ic('down')}</button>
 <button class="density" data-act="density" title="调整行高" aria-label="调整行高" aria-expanded="false">${ic('density')}<span>行高</span></button>
 ${byId(focusId) ? '<button type="button" class="textbtn" data-act="unfocus" aria-label="显示全部任务">' + ic('x') + '全部任务</button>' : ''}
 </div></div>`;
  }
  function render(reset = false) {
    const old = geometry,
      x = !reset && old ? viewMonth(old) : null,
      y = !reset && old ? old.grid.scrollTop : 0;
    const data = source(),
      teams = names
        .map((n, t) => t)
        .filter(
          (t) =>
            (team < 0 || t === team) &&
            (!focusId || byId(focusId)?.t === t) &&
            (!query || data.some((r) => r.t === t)),
        );
    tools();
    board.dataset.view = mode;
    board.classList.toggle('monthly', mode === 'm');
    board.classList.toggle('editing', edit);
    board.innerHTML =
      gridHead() +
      `<div id="grid" role="region" tabindex="0"><div class="sheet">
 <div class="line axis"><div class="names">业务线</div><div class="gridtime"><div class="quarters"></div><div class="months"></div></div></div>
 <div class="tracks">${teams
   .map((t) =>
     row(
       t,
       data.filter((r) => r.t === t),
     ),
   )
   .join('')}</div>
 ${milestones()}</div>
 ${!names.length ? '<div class="empty no-lines">' + button('line', '新增业务线', 'plus', 'pill') + '</div>' : !teams.length ? '<div class="empty">本范围没有匹配项' + button('clear', '清空搜索') + '</div>' : ''}
 </div><div class="navigator"><div class="rail-scroll" role="scrollbar" aria-label="时间轴" aria-orientation="horizontal" tabindex="0" aria-controls="grid" aria-valuemin="0" aria-valuemax="100"><i></i></div></div>`;
    // Share a single command row with the filters on the phone. Keep the
    // original buttons so focus, range settings and keyboard shortcuts still work.
    if (handheld) $('#tools [data-act=edit]').before($('.plan-controls'));
    const grid = $('#grid');
    const g = (geometry = {
      grid,
      rows: $$('.track').map((el) => ({
        el,
        add: el.querySelector('.addrow'),
        items: [...el.querySelectorAll('.bar')].map((b) => ({ b, r: byId(b.dataset.bar) })),
      })),
      nav: $('.rail-scroll'),
      pins: $$('.pin'),
      last: null,
      preferred: 0,
    });
    // Measure once per render, before the grid constrains labels. Include bar gaps and padding.
    for (const row of g.rows) {
      for (const { b, r } of row.items) {
        const span = Math.max(mode === 'm' ? 1 : 3, r.b - r.a + 1);
        const label = b.querySelector('.label-box span').scrollWidth;
        g.preferred = Math.max(g.preferred, (label + 36) / span);
      }
    }
    sizeGrid(x);
    grid.scrollTop = y;
    grid.addEventListener(
      'scroll',
      () => {
        if (g !== geometry || dragging) return;
        if (g.last === grid.scrollLeft) return;
        // Widening the board can clamp scrollLeft before ResizeObserver restores the anchor.
        if (board.clientWidth !== g.boardWidth) return;
        if (!selectionLock || selectionLock.x === undefined) {
          const offset = mode === 'q' && g.columns >= 6 ? 3.05 : 0.5;
          let n = aligned(Math.floor(viewMonth(g) + offset));
          if (grid.scrollLeft >= g.maxX - 0.75 && g.maxX > 0) n = aligned(high);
          if (grid.scrollLeft <= 0) n = aligned(low);
          if (n !== cur) {
            cur = n;
            syncControls();
          }
        }
        paint(g);
      },
      { passive: true },
    );
    grid.addEventListener('scrollend', () => {
      if (g === geometry) selectionLock = null;
    });
  }
  function sizeGrid(monthAtLeft = null) {
    const g = geometry;
    const grid = g.grid;
    const side = $('.axis .names').getBoundingClientRect().width,
      view = Math.max(1, grid.clientWidth - side);
    const { unit, columns, width } = planningScale(view, high - low + 1, mode, g.preferred);
    if (
      g.columns > columns &&
      monthAtLeft !== null &&
      (cur >= monthAtLeft + columns - 0.1 || periodStart(cur) + stepSize() <= monthAtLeft + 0.1)
    )
      monthAtLeft = null;
    Object.assign(g, {
      boardWidth: board.clientWidth,
      side,
      view,
      unit,
      width,
      columns,
      maxX: Math.max(0, width - view),
      headerKey: null,
      packing: null,
    });
    grid.style.setProperty('--full', side + width + 'px');
    grid.style.setProperty('--unit', unit + 'px');
    grid.style.setProperty('--major-offset', ((3 - (low % 3)) % 3) * unit + 'px');
    for (const row of g.rows) for (const i of row.items) placeBar(i.b, i.r);
    sizeMarkers(g);
    g.nav.parentElement.hidden = g.maxX < 0.5;
    grid.style.setProperty('--window', view + 'px');
    const percent = clamp((view / width) * 100, 3, 100);
    g.nav.firstChild.style.width = percent + '%';
    g.thumbTravel = ((100 - percent) * 100) / percent;
    const x = monthAtLeft === null ? positionFor(cur, g) : clamp(pos(monthAtLeft, g), 0, g.maxX);
    selectionLock = { x };
    grid.scrollLeft = x;
    syncControls();
    paint(g, true);
    requestAnimationFrame(() => {
      if (geometry === g && selectionLock && Math.abs(grid.scrollLeft - selectionLock.x) < 1)
        selectionLock = null;
    });
  }
  function placeBar(b, r) {
    const x = pos(Math.max(low, r.a)),
      end = pos(Math.min(high, r.b) + 1);
    b.style.setProperty('--length', Math.max(1, end - x - 8) + 'px');
    b.style.left = x + 4 + 'px';
    b.style.width = Math.max(1, end - x - 8) + 'px';
    b.classList.toggle('one', end - x < 95);
  }
  function paintHeader(g, left, right) {
    const firstCol = clamp(qStart(Math.floor(left) - 12), low, high);
    const key = high - low < 120 ? 0 : Math.max(0, Math.floor((left - low) / 12));
    if (g.headerKey !== key) {
      const a = key === 0 ? low : firstCol,
        b = high - low < 120 ? high : Math.min(high, Math.ceil(right) + 23);
      let groups = '',
        months = '';
      for (let n = a; n <= b; n++) {
        if (n === a || n % 3 === 0) {
          const q = qStart(n),
            count = Math.min(high, q + 2) - n + 1;
          const label = count * g.unit < 94 ? 'Q' + (1 + (q % 12) / 3) : qn(n);
          groups += `<button data-jump="${n}" title="${qn(n)}" aria-label="查看 ${qn(n)} 月度任务" style="left:${pos(n)}px;width:${count * g.unit}px"><span>${label}</span></button>`;
        }
        months += `<button data-month="${n}" class="${n % 3 === 2 ? 'major' : ''}" aria-label="${stamp(n)} 的任务" style="left:${pos(n)}px">${mm(n)}</button>`;
      }
      $('.quarters').innerHTML = groups;
      $('.months').innerHTML = months;
      g.headerKey = key;
      g.headerMonth = null;
    }
    if (g.headerMonth !== cur) {
      const end = Math.min(high + 1, periodStart(cur) + stepSize());
      g.grid.style.setProperty('--picked', pos(cur) + 'px');
      g.grid.style.setProperty('--picked-width', (end - cur) * g.unit + 'px');
      for (const b of $$('.quarters button'))
        b.classList.toggle('pick', mode === 'q' && qStart(+b.dataset.jump) === qStart(cur));
      for (const b of $$('.months button')) {
        const n = +b.dataset.month;
        b.classList.toggle('monthpick', n >= cur && n < end);
        if (n === todayMonth) b.setAttribute('aria-current', 'date');
      }
      g.headerMonth = cur;
    }
  }
  function layoutRows(g) {
    const firstVisible = Math.round(viewMonth(g));
    for (const row of g.rows) {
      row.laneCount = packPlanningRow(row.items, mode, low, high, firstVisible, g.columns);
    }
    let pitch = Math.round(clamp(window.innerHeight * 0.042, 33, 39));
    if (pitchChoice !== 'auto') pitch = Number(pitchChoice);
    else if (root.host.clientWidth > 670 && mode === 'm') {
      const room =
        $('main').getBoundingClientRect().bottom -
        g.grid.getBoundingClientRect().top -
        66 -
        ($('.gates')?.offsetHeight || 0) -
        g.nav.parentElement.offsetHeight;
      const total = g.rows.reduce((sum, row) => sum + row.laneCount, 0);
      while (pitch > 31 && pitch * total + Math.round((pitch - 23) * 0.8) * 2 * g.rows.length > room) pitch--;
    }
    const inset = Math.max(7, Math.round((pitch - 23) * 0.8));
    for (const row of g.rows) {
      for (const { b: bar, lane } of row.items)
        bar.style.top = Math.round(inset + pitch * (lane + 0.5)) + 'px';
      row.el.style.height = Math.max(53, 2 * inset + pitch * row.laneCount) + 'px';
    }
  }
  function paint(g, force = false) {
    const x = g.grid.scrollLeft,
      left = low + x / g.unit,
      right = left + g.columns;
    const tolerance = 0.85 / g.unit;
    const a = clamp(Math.floor(left + tolerance), low, high),
      b = clamp(Math.ceil(right - tolerance) - 1, low, high);
    g.last = x;
    if (force) layoutRows(g);
    const key = [a, b, cur].join('/');
    if (force || g.packing !== key) {
      g.packing = key;
      paintHeader(g, left, right);
      for (const row of g.rows) {
        row.active = row.items.filter(({ r }) => cross(r, a, b));
        for (const { r, b: bar } of row.items) {
          bar.classList.toggle('inseason', mode === 'm' || cross(r, cur, periodStart(cur) + 2));
        }
        row.add.hidden = row.active.length > 0 || !!query || !!focusId;
      }
      g.nav.setAttribute('aria-valuetext', stamp(a) + ' 至 ' + stamp(b));
    }
    const progress = g.maxX ? x / g.maxX : 0;
    g.nav.firstChild.style.transform = 'translate3d(' + progress * g.thumbTravel + '%,-50%,0)';
    g.nav.setAttribute('aria-valuenow', Math.round(progress * 100));
  }

  function resetFilter() {
    team = -1;
    focusId = '';
    query = '';
    find.value = '';
  }
  function go(n, m = mode, id = '', t = team) {
    if (customRange && !same(customRange, [low, high])) {
      customRange = [low, high];
      persist();
    }
    mode = m;
    cur = aligned(n);
    focusId = id;
    team = t;
    dlg.close();
    render(true);
  }
  function switchMode(next) {
    if (next === mode) return;
    go(cur, next);
  }
  function summary() {
    const data = source(),
      a = Math.max(low, Math.floor(viewMonth() + 0.01)),
      b = Math.min(high, Math.ceil(viewMonth() + geometry.columns - 0.01) - 1);
    const items = data.filter((r) => cross(r, a, b));
    if (mode === 'q') items.sort(comparePlanningGoals);
    panel(
      periodName() + '清单',
      stamp(a) + ' – ' + stamp(b),
      names
        .map((name, t) =>
          team >= 0 && t !== team
            ? ''
            : `<h3>${esc(name)}</h3>${
                items
                  .filter((r) => r.t === t)
                  .map(
                    (r) =>
                      `<button class="linked" ${r.parent ? 'data-set' : 'data-info'}="${r.id}"><div><b>${esc(r.title)}</b><small>${esc(r.parent ? byId(r.parent).title + ' · ' : '')}${spanText(r)}${r.suggested ? ' · 归属待确认' : ''}</small></div>${ic('right')}</button>`,
                  )
                  .join('') || '<p>这段时间暂无安排</p>'
              }`,
        )
        .join('') || '<p>还没有业务线。</p>',
      button('close', '返回'),
      true,
    );
  }

  function jumpDialog() {
    const q = mode === 'q',
      length = q ? 4 : 12;
    panel(
      '定位时间',
      periodName() + ' OKR',
      `<form id="switcher"><div class="pair">${field('year', '年份', Math.floor(cur / 12), 'number', 'required min="1900" max="9999"')}${select(
        'part',
        q ? '季度' : '月份',
        Array.from({ length }, (_, i) => [i, q ? 'Q' + (i + 1) : i + 1 + ' 月']),
        q ? Math.floor((cur % 12) / 3) : cur % 12,
      )}</div><button type="button" class="range-label" data-act="range">${ic('calendar')}规划范围　${stamp(low)} – ${stamp(high)} ${ic('right')}</button><p class="error" role="alert"></p></form>`,
      button('close', '取消') + '<button class="primary" form="switcher">前往</button>',
    );
    $('#switcher').onsubmit = (e) => {
      e.preventDefault();
      const d = new FormData(e.target),
        n = +d.get('year') * 12 + (+d.get('part') || 0) * (q ? 3 : 1);
      if (n > high || n + stepSize() - 1 < low) {
        low = Math.min(low, n);
        high = Math.max(high, n + stepSize() - 1);
        go(n);
        return;
      }
      dlg.close();
      locate(n);
    };
  }
  function dataRange() {
    const list = goals.concat(
      tasks,
      markers.map((m) => ({ a: m.n, b: m.n })),
    );
    return list.length
      ? [Math.min(...list.map((r) => r.a)), Math.max(...list.map((r) => r.b))]
      : [todayMonth, todayMonth + 24];
  }
  function defaultRange() {
    const [a, b] = dataRange();
    return [Math.min(a, todayMonth), Math.max(b, todayMonth + 24)];
  }
  function rangeDialog() {
    const presets = [
      ['默认范围', ...defaultRange()],
      ['从本月到两年后', todayMonth, todayMonth + 24],
      ['今年', todayMonth - (todayMonth % 12), todayMonth - (todayMonth % 12) + 11],
      ['全部已有规划', ...dataRange()],
    ];
    panel(
      '规划范围',
      '工作规划',
      `<form id="bounds">
 <div class="quick-dates">${presets.map(([name, a, b], index) => `<button type="button" class="pill" data-preset="${index}">${name}</button>`).join('')}</div>
 <div class="pair">${field('from', '起始月', fmt(low), 'month', 'required min="1900-01" max="9999-12"')}${field('to', '结束月', fmt(high), 'month', 'required min="1900-01" max="9999-12"')}</div>
 <p class="error" role="alert"></p><output class="range-result" aria-live="polite"></output>
 <p class="explain">起止月份都计入。调整范围只改变时间轴，范围外的目标和任务会保留。</p>
 </form>`,
      button('close', '取消') + '<button class="primary" form="bounds">应用范围</button>',
    );
    const f = $('#bounds'),
      from = f.elements.from,
      to = f.elements.to;
    const update = () => {
      const a = month(from.value),
        b = month(to.value);
      const valid = from.value && to.value && a >= start && b <= limit && a <= b && Number.isInteger(a + b);
      $('#bounds .error').textContent = valid ? '' : a > b ? '结束月不能早于起始月' : '请选择有效的起止月份';
      $('#bounds output').textContent = valid
        ? b -
          a +
          1 +
          ' 个月　·　' +
          goals.filter((r) => cross(r, a, b)).length +
          ' 项目标　·　' +
          tasks.filter((r) => cross(r, a, b)).length +
          ' 项任务'
        : '';
      for (const el of $$('#bounds [data-preset]')) {
        const [, x, y] = presets[el.dataset.preset];
        el.setAttribute('aria-pressed', String(x === a && y === b));
      }
      return valid;
    };
    for (const el of $$('#bounds [data-preset]'))
      el.onclick = () => {
        const [, a, b] = presets[el.dataset.preset];
        from.value = fmt(a);
        to.value = fmt(b);
        update();
      };
    update();
    f.oninput = update;
    f.onsubmit = (e) => {
      e.preventDefault();
      if (!update()) return;
      low = month(from.value);
      high = month(to.value);
      customRange = same([low, high], defaultRange()) ? null : [low, high];
      persist();
      if (focusId && !children(byId(focusId)).some((r) => cross(r, low, high))) focusId = '';
      go(cur < low || cur > high ? low : cur, mode, focusId, team);
    };
  }
  function densityPanel() {
    const p = $('#density-panel');
    if (p && !p.hidden) {
      closeDensity();
      return;
    }
    const rect = $('.density').getBoundingClientRect();
    const pane = p || wrap.appendChild(document.createElement('div'));
    pane.id = 'density-panel';
    pane.className = 'glass';
    pane.hidden = false;
    pane.setAttribute('role', 'group');
    pane.setAttribute('aria-label', '行高');
    pane.innerHTML = [
      ['auto', '自动'],
      ['30', '紧凑'],
      ['40', '标准'],
      ['50', '宽松'],
    ]
      .map(
        ([v, label]) =>
          `<button data-pitch="${v}" aria-pressed="${pitchChoice === v}">${label}${pitchChoice === v ? ic('check') : ''}</button>`,
      )
      .join('');
    pane.style.left =
      clamp(rect.right - pane.offsetWidth, 8, window.innerWidth - pane.offsetWidth - 8) + 'px';
    pane.style.top = Math.min(rect.bottom + 6, window.innerHeight - pane.offsetHeight - 8) + 'px';
    $('.density').setAttribute('aria-expanded', 'true');
    pane.querySelector('[aria-pressed=true]').focus({ preventScroll: true });
  }
  function closeDensity() {
    const p = $('#density-panel');
    if (p) p.hidden = true;
    $('.density')?.setAttribute('aria-expanded', 'false');
  }
  function detail(id) {
    const g = byId(id),
      q = clamp(qStart(cur), qStart(g.a), qStart(g.b)),
      list = children(g),
      grouped = list.filter((t) => cross(t, q, q + 2));
    const item = (t) =>
      `<button class="linked" data-set="${t.id}"><div><b>${esc(t.title)}</b><small>${spanText(t)}${t.suggested ? ' · 归属待确认' : ''}</small></div>${ic('pencil')}</button>`;
    panel(
      g.title,
      names[g.t] + '　' + spanText(g),
      `<p>${esc(g.memo || '暂无目标说明')}</p><h3>${qn(q)} 的月度任务 <small>${grouped.length}</small></h3>${grouped.map(item).join('') || '<p>这个季度尚未安排任务。</p>'}${
        grouped.length < list.length
          ? '<details><summary>其他季度的任务　' +
            (list.length - grouped.length) +
            '</summary>' +
            list
              .filter((t) => !grouped.includes(t))
              .map(item)
              .join('') +
            '</details>'
          : ''
      }
 <button class="textbtn" data-newtask="${id}">${ic('plus')}添加月度任务</button>`,
      `<button class="pill" data-set="${id}">${ic('pencil')}编辑目标</button><button class="primary" data-focus="${id}">查看月度排期 ${ic('arrow')}</button>`,
    );
  }
  function sortedMarkers() {
    return markers.slice().sort((l, r) => l.n - r.n);
  }
  function viewMarkers(n = null) {
    const data = sortedMarkers().filter((m) => n === null || m.n === n);
    const body = data
      .map(
        (
          m,
        ) => `<div class="gate-card"><button class="gate-when" data-when="${m.n}" title="定位到 ${stamp(m.n)}">${ic('diamond')} ${stamp(m.n)} ${ic('right')}</button>
 <button class="linked" data-modify="${m.id}" aria-label="编辑 ${esc(m.title)}"><div><b>${esc(m.title)}</b>${m.info ? '<small>' + esc(m.info) + '</small>' : ''}</div>${ic('pencil')}</button></div>`,
      )
      .join('');
    panel(
      '部门里程碑',
      n === null ? '工作规划' : stamp(n),
      body || '<p>还没有里程碑。</p>',
      (n === null ? button('close', '关闭') : button('gates', '全部里程碑')) +
        `<button class="primary" data-gate-add="${n ?? cur}">${ic('plus')}新增里程碑</button>`,
    );
  }
  function markerForm(id = null, when = cur) {
    const m = markers.find((x) => x.id === id);
    panel(
      m ? '编辑里程碑' : '新增里程碑',
      '部门里程碑',
      `<form id="gate-change">
 ${field('title', '里程碑名称', m?.title || '', 'text', 'required maxlength="86" placeholder="填写里程碑名称"')}
 ${field('at', '所在月份', fmt(m?.n ?? when), 'month', 'required min="1900-01" max="9999-12"')}
 ${area('info', '说明', m?.info || '', 'maxlength="2000" placeholder="补充阶段成果或验收标准"')}
 <p class="error" role="alert"></p>
 </form>`,
      (m ? `<button class="textbtn gate-remove" data-remove="${m.id}">删除</button>` : '') +
        button('close', '取消') +
        '<button class="primary" form="gate-change">保存里程碑</button>',
    );
    const f = $('#gate-change');
    f.onsubmit = (e) => {
      e.preventDefault();
      const d = Object.fromEntries(new FormData(f)),
        n = month(d.at),
        title = d.title.trim();
      if (!title || !Number.isInteger(n) || n < start || n > limit || fmt(n) !== d.at) {
        f.querySelector('.error').textContent = title ? '请选择有效的月份' : '请填写里程碑名称';
        return;
      }
      const values = { title, n, info: d.info.trim() };
      if (m && m.title === title && m.n === n && m.info === values.info) {
        dlg.close();
        return;
      }
      mark();
      if (m) Object.assign(m, values);
      else markers.push({ ...values, id: uniqueId() });
      persist();
      dlg.close();
      showMonth(n);
      toast(m ? '里程碑已更新，可撤销' : '里程碑已添加，可撤销');
    };
  }
  function showMonth(n) {
    const expanded = n < low || n > high;
    if (expanded) {
      low = Math.min(n, low);
      high = Math.max(n, high);
    }
    const g = geometry,
      left = viewMonth(g);
    if (expanded || n + 0.5 < left || n + 0.5 > left + g.columns) go(n, mode, focusId, team);
    else {
      dlg.close();
      render();
    }
    const next = geometry;
    const target = next.pins.find((p) => +p.dataset.mark === n);
    if (target && target.getBoundingClientRect().bottom > next.grid.getBoundingClientRect().bottom)
      next.grid.scrollTop = next.grid.scrollHeight;
  }
  function confirmRemoval(id) {
    const m = markers.find((x) => x.id === id);
    if (!m) return;
    panel(
      '删除里程碑？',
      stamp(m.n),
      `<p>删除「${esc(m.title)}」后，目标和任务排期保持不变。</p>`,
      `<button class="pill" data-modify="${id}">取消</button><button class="primary gate-confirm" data-confirm="${id}">确认删除</button>`,
    );
  }

  function form(r, task = false, t = team < 0 ? 0 : team, parent = '') {
    if (!names.length) return lineForm(-1, true);
    if (task && !goals.length)
      return panel(
        '请先创建季度目标',
        '月度任务',
        '<p>月度任务需要归入一个季度目标。</p>',
        button('close', '取消') + button('first-goal', '新增目标', 'plus', 'primary'),
      );
    if (r) {
      task = !!r.parent;
      t = r.t;
      parent = r.parent;
    }
    const p =
      byId(parent || focusId) ||
      goals.find((g) => g.t === t && cross(g, cur, cur + 2)) ||
      goals.find((g) => g.t === t) ||
      goals.find((g) => cross(g, cur, cur + 2)) ||
      goals[0];
    const a = r?.a ?? (task && p && cross(p, cur, Math.min(high, cur + 2)) ? Math.max(cur, p.a) : cur),
      b = r?.b ?? (task ? a : Math.min(high, a + 2));
    const heading = task ? '月度任务' : '季度目标';
    const details = `<form id="change">
 ${
   task
     ? select(
         'parent',
         r?.suggested ? '所属季度目标（建议关联，保存即确认）' : '所属季度目标',
         goals.map((g) => [g.id, names[g.t] + ' / ' + g.title]),
         p?.id,
       )
     : select(
         't',
         '业务线',
         names.map((n, i) => [i, n]),
         t,
       )
 }
 ${field('title', heading, r?.title || '', 'text', 'required maxlength="86" placeholder="填写' + heading + '"')}
 <div class="pair">${field('a', '开始月份', fmt(a), 'month', 'required min="1900-01" max="9999-12"')}${field('b', '结束月份（含）', fmt(b), 'month', 'required min="1900-01" max="9999-12"')}</div>
 ${area('memo', task ? '任务内容' : '目标说明', r?.memo || '', 'placeholder="补充范围或主要内容"')}
 <p class="explain">${task ? '任务可以跨月，调整任务不会改写季度目标。' : '目标可以跨季，调整目标不会平移关联任务。'}</p><p class="error" role="alert"></p>
 </form>`;
    panel(
      (r ? '编辑' : '新增') + heading,
      '工作规划',
      details,
      (r ? `<button class="textbtn gate-remove" data-remove-entry="${r.id}">删除</button>` : '') +
        button('close', '取消') +
        '<button class="primary" form="change" type="submit">保存</button>',
    );
    $('#change').onsubmit = (e) => {
      e.preventDefault();
      const d = Object.fromEntries(new FormData(e.target));
      d.a = month(d.a);
      d.b = month(d.b);
      d.title = d.title.trim();
      if (
        !d.title ||
        d.b < d.a ||
        d.a < start ||
        !Number.isInteger(d.a) ||
        !Number.isInteger(d.b) ||
        d.b > limit
      ) {
        $('#change .error').textContent = !d.title ? '请填写名称' : '结束月不能早于开始月';
        return;
      }
      d.t = task ? byId(d.parent).t : +d.t;
      if (r && !r.suggested && Object.entries(d).every(([key, value]) => r[key] === value)) {
        dlg.close();
        return;
      }
      mark();
      if (r) {
        delete r.suggested;
        Object.assign(r, d);
        if (!task) children(r).forEach((c) => (c.t = d.t));
      } else (task ? tasks : goals).push({ ...d, id: uniqueId() });
      const n = cross(d, cur, cur + stepSize() - 1) ? cur : d.a,
        prev = team;
      low = Math.min(low, d.a);
      high = Math.max(high, d.b);
      if (customRange) customRange = [low, high];
      persist();
      resetFilter();
      go(n, task ? 'm' : 'q', '', prev < 0 ? -1 : d.t);
      toast('规划已更新，可撤销');
    };
  }

  // A single native scroller owns both axes. Touch and trackpad momentum stay native.
  board.addEventListener(
    'wheel',
    (e) => {
      if (!e.target.closest('#grid') || e.ctrlKey || e.metaKey) return;
      selectionLock = null;
      if (e.shiftKey && e.deltaY && Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
        e.preventDefault();
        geometry.grid.scrollLeft +=
          e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? geometry.view : 1);
      }
    },
    { passive: false },
  );
  board.addEventListener('pointerdown', (e) => {
    if (!e.isPrimary || e.button !== 0 || dragging || pan) return;
    const g = geometry,
      rail = e.target.closest('.rail-scroll');
    if (!rail && !e.target.closest('#grid')) return;
    selectionLock = null;
    const bar = e.target.closest('.bar');
    if (edit && bar) {
      const r = byId(bar.dataset.bar);
      dragging = {
        pid: e.pointerId,
        el: bar,
        r,
        start: e.clientX,
        step: g.unit,
        edge: e.target.dataset.edge,
      };
      bar.setPointerCapture(e.pointerId);
      return;
    }
    if (rail) {
      e.preventDefault();
      const rect = rail.getBoundingClientRect(),
        sw = rail.firstChild.getBoundingClientRect().width,
        limitX = Math.max(1, rect.width - sw);
      const dx = e.clientX - rect.left;
      if (e.target === rail) g.grid.scrollLeft = clamp((dx - sw / 2) / limitX, 0, 1) * g.maxX;
      pan = { id: e.pointerId, x: e.clientX, left: g.grid.scrollLeft, rail, scale: g.maxX / limitX };
      rail.setPointerCapture(e.pointerId);
      return;
    }
    if (e.pointerType !== 'mouse') return;
    const rect = g.grid.getBoundingClientRect();
    if (e.clientX > rect.left + g.grid.clientWidth || e.clientY > rect.top + g.grid.clientHeight) return;
    pan = { id: e.pointerId, x: e.clientX, y: e.clientY, left: g.grid.scrollLeft };
  });
  document.addEventListener(
    'pointermove',
    (e) => {
      const g = geometry;
      if (dragging?.pid === e.pointerId) {
        const z = dragging,
          { r, el, edge } = z,
          dx = Math.round((e.clientX - z.start) / z.step);
        if (!dx && !z.moving) return;
        z.moving = true;
        el.classList.add('moving');
        let a = r.a,
          b = r.b;
        if (edge === 'a') a = clamp(a + dx, low, Math.min(b, high));
        else if (edge === 'b') b = clamp(b + dx, Math.max(low, a), high);
        else {
          const delta = clamp(dx, Math.min(0, low - a), Math.max(0, high - b));
          a += delta;
          b += delta;
        }
        z.dates = { a, b };
        placeBar(el, z.dates);

        return;
      }
      if (!pan || pan.id !== e.pointerId) return;
      if (!e.buttons && e.pointerType === 'mouse') {
        finish(e);
        return;
      }
      const dx = e.clientX - pan.x;
      if (pan.rail) {
        g.grid.scrollLeft = pan.left + dx * pan.scale;
        return;
      }
      if (!pan.locked) {
        if (Math.abs(dx) < 5) return;
        if (Math.abs(dx) < Math.abs(e.clientY - pan.y)) {
          pan = null;
          return;
        }
        pan.locked = true;
        g.grid.setPointerCapture(e.pointerId);
        g.grid.classList.add('panning');
      }
      g.grid.scrollLeft = pan.left - dx;
    },
    { signal },
  );
  function finish(e) {
    if (dragging?.pid === e.pointerId) {
      const z = dragging;
      dragging = null;
      if (!z.moving) return;
      ignoreUntil = performance.now() + 130;
      if (e.type === 'pointerup' && (z.r.a !== z.dates.a || z.r.b !== z.dates.b)) {
        mark();
        Object.assign(z.r, z.dates);
        persist();
        toast('已调整至 ' + spanText(z.r) + '，可撤销');
      }
      render();
      return;
    }
    if (pan?.id !== e.pointerId) return;
    if (pan.locked) ignoreUntil = performance.now() + 140;
    pan = null;
    geometry.grid.classList.remove('panning');
  }
  document.addEventListener('pointerup', finish, { signal });
  document.addEventListener('pointercancel', finish, { signal });
  board.addEventListener('lostpointercapture', (e) => {
    if (e.target === geometry.grid || e.target === dragging?.el || e.target === pan?.rail) finish(e);
  });
  board.addEventListener('keydown', (e) => {
    if (!e.target.closest('#grid,.rail-scroll') || e.altKey || e.metaKey || e.ctrlKey || dragging) return;
    if (['ArrowLeft', 'ArrowRight'].includes(e.key)) {
      e.preventDefault();
      step(e.key === 'ArrowLeft' ? -1 : 1);
    }
    if (['Home', 'End'].includes(e.key)) {
      e.preventDefault();
      locate(e.key === 'Home' ? low : high);
    }
  });
  const actions = {
    close: () => dlg.close(),
    today: () => {
      if (todayMonth < low || todayMonth > high) {
        low = Math.min(low, todayMonth);
        high = Math.max(high, todayMonth);
        go(todayMonth);
      } else locate(todayMonth);
    },
    prev: () => step(-1),
    next: () => step(1),
    jump: jumpDialog,
    range: rangeDialog,
    density: densityPanel,
    edit: () => {
      edit = !edit;
      render();
    },
    new: () => form(null, mode === 'm'),
    undo: () => {
      if (undo.length) {
        restore(undo.pop());
        toast('已撤销');
      }
    },
    clear: () => {
      resetFilter();
      render(true);
    },
    unfocus: () => {
      resetFilter();
      render();
    },
    line: () => lineForm(),
    'first-goal': () => form(null, false),
    gates: () => viewMarkers(),
    addMarker: () => markerForm(),
  };
  // The workbench sandbox never permits HTML form navigation.
  function submitLocal(form) {
    if (store.conflict || store.unavailable || store.plugin.blocked || store.plugin.readUnavailable) {
      if (form?.id !== 'switcher') {
        new Notice('当前无法保存修改，请检查工作台同步状态。');
        return;
      }
    }
    if (form?.reportValidity())
      form.dispatchEvent(new window.Event('submit', { cancelable: true, bubbles: true }));
  }
  root.addEventListener('click', (e) => {
    const btn = e.target.closest('button');
    if (btn?.hasAttribute('form')) {
      e.preventDefault();
      submitLocal(btn.form);
      return;
    }
    if (!e.target.closest('#density-panel,.density')) closeDensity();
    if (e.target === dlg && e.clientX < dlg.getBoundingClientRect().left) {
      dlg.close();
      return;
    }
    if (!btn || (e.detail > 0 && performance.now() < ignoreUntil && e.target.closest('#grid'))) return;
    const d = btn.dataset;
    if (d.act) actions[d.act]?.();
    else if (d.pitch) {
      pitchChoice = d.pitch;
      persist();
      closeDensity();
      paint(geometry, true);
      $('.density').focus({ preventScroll: true });
    } else if (d.lineEdit != null) lineForm(+d.lineEdit);
    else if (d.removeEntry) removeEntry(d.removeEntry);
    else if (d.deleteEntry) {
      const r = byId(d.deleteEntry);
      if (!r || (!r.parent && children(r).length)) return;
      mark();
      if (r.parent) tasks = tasks.filter((t) => t !== r);
      else goals = goals.filter((g) => g !== r);
      persist();
      dlg.close();
      render();
      toast('已删除，可撤销');
    } else if (d.mode) switchMode(d.mode);
    else if (d.jump) go(+d.jump, 'm', mode === 'm' ? focusId : '');
    else if (d.month) go(+d.month, 'm', mode === 'm' ? focusId : '');
    else if (d.team) {
      if (mode === 'm') {
        team = team === +d.team ? -1 : +d.team;
        focusId = '';
        render();
      } else go(cur, 'm', '', +d.team);
    } else if (d.add) form(null, mode === 'm', +d.add);
    else if (d.bar) {
      const r = byId(d.bar);
      if (edit || r.parent) form(r);
      else detail(d.bar);
    } else if (d.info) detail(d.info);
    else if (d.focus) {
      const g = byId(d.focus);
      resetFilter();
      go(clamp(qStart(cur), qStart(g.a), qStart(g.b)), 'm', g.id, -1);
    } else if (d.set) form(byId(d.set));
    else if (d.newtask) {
      const p = byId(d.newtask);
      form(null, true, p.t, p.id);
    } else if (d.mark) {
      const list = markers.filter((x) => x.n === +d.mark);
      if (list.length === 1) markerForm(list[0].id);
      else viewMarkers(+d.mark);
    } else if (d.gateAdd) markerForm(null, +d.gateAdd);
    else if (d.modify) markerForm(d.modify);
    else if (d.remove) confirmRemoval(d.remove);
    else if (d.confirm && markers.some((m) => m.id === d.confirm)) {
      mark();
      markers = markers.filter((m) => m.id !== d.confirm);
      persist();
      dlg.close();
      render();
      toast('里程碑已删除，可撤销');
    } else if (d.when) showMonth(+d.when);
  });
  root.addEventListener('change', (e) => {
    if (e.target.id === 'team') {
      if (e.target.value === '-2') {
        e.target.value = String(team);
        manageLines();
        return;
      }
      team = +e.target.value;
      focusId = '';
      render();
    }
  });
  find.oninput = (e) => {
    query = e.target.value.trim().toLowerCase();
    focusId = '';
    const result = source();
    if (
      query &&
      result.length &&
      !result.some((r) => cross(r, Math.floor(viewMonth()), Math.ceil(viewMonth() + geometry.columns) - 1))
    )
      go(result[0].a);
    else render();
  };
  root.addEventListener('keydown', (e) => {
    if (dlg.open && e.key === 'Enter' && !e.isComposing && e.target.matches('input')) {
      e.preventDefault();
      submitLocal(e.target.form);
    }
  });
  document.addEventListener(
    'keydown',
    (e) => {
      if (dlg.open) return;
      if (e.key === 'Escape') {
        if ($('#density-panel') && !$('#density-panel').hidden) {
          closeDensity();
          $('.density').focus();
          return;
        }
        if (edit) {
          edit = false;
          render();
        }
      }
      if (
        (e.metaKey || e.ctrlKey) &&
        !e.shiftKey &&
        e.key.toLowerCase() === 'z' &&
        !document.activeElement?.matches('input,textarea') &&
        undo.length
      ) {
        e.preventDefault();
        actions.undo();
      }
    },
    { signal },
  );
  document.addEventListener(
    'pointerdown',
    (e) => {
      if (!e.composedPath().includes(root.host)) closeDensity();
    },
    { signal },
  );
  [low, high] = customRange || defaultRange();
  cur = aligned(cur);
  render(true);
  window.addEventListener(
    'blur',
    () => {
      pan = null;
      geometry.grid.classList.remove('panning');
      if (dragging) {
        dragging = null;
        render();
      }
    },
    { signal },
  );
  const observe = new ResizeObserver(() => {
    const g = geometry,
      w = g.grid.clientWidth,
      h = window.innerHeight,
      side = $('.axis .names').getBoundingClientRect().width;
    if (w > 0 && (Math.abs(w - side - g.view) > 0.5 || side !== g.side || h !== g.vh)) {
      closeDensity();
      const previous = low + g.last / g.unit;
      g.vh = h;
      sizeGrid(previous);
    }
  });
  observe.observe(board);

  return {
    theme,
    update: syncPlan,
    list: summary,
    destroy() {
      observe.disconnect();
      clearTimeout(toast.timer);
      find.oninput = null;
      dlg.close();
    },
  };
}

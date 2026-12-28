// Only validated trees reach the renderer, clipboard and Git fast path.
// A map (including sibling order) is one conflict unit. Unrelated maps can merge.
function emptyMindmaps() {
  return { schema: 1, maps: {} };
}
function mindmapData(value) {
  const check = (ok) => {
    if (!ok) throw Error('Invalid mindmaps.json');
  };
  const record = (x) => x && typeof x === 'object' && !Array.isArray(x);
  const id = (x) => typeof x === 'string' && /^[a-z0-9_-]{1,80}$/i.test(x) && !(x in Object.prototype);
  const str = (v, len = 6000) => typeof v === 'string' && v.length <= len;
  const color = (x) => Number.isInteger(x) && x >= 0 && x < 6;
  const known = (obj, keys) => check(record(obj) && Object.keys(obj).every((k) => keys.includes(k)));
  known(value, ['schema', 'maps']);
  check(value.schema === 1 && record(value.maps));
  for (const [k, d] of Object.entries(value.maps)) {
    known(d, ['id', 'name', 'root', 'nodes', 'time', 'paint', 'star', 'flow', 'line']);
    check(
      id(k) &&
        d.id === k &&
        id(d.root) &&
        str(d.name, 200) &&
        d.name.trim() &&
        record(d.nodes) &&
        Object.hasOwn(d.nodes, d.root),
    );
    check(d.paint === undefined || color(d.paint));
    check(d.star === undefined || typeof d.star === 'boolean');
    check(d.time === undefined || Number.isSafeInteger(d.time));
    check([undefined, 'right', 'left', 'both', 'down'].includes(d.flow));
    check([undefined, 'curve', 'hook'].includes(d.line));
    const depths = new Map([[d.root, 0]]);
    for (const [key, n] of Object.entries(d.nodes)) {
      known(n, [
        'id',
        'parent',
        'title',
        'tags',
        'color',
        'icon',
        'over',
        'meta',
        'foot',
        'note',
        'sub',
        'dx',
        'dy',
        'bold',
        'italic',
        'underline',
        'done',
        'fold',
        'comments',
        'photo',
        'highlight',
        'ink',
        'fontSize',
      ]);
      check(id(key) && n.id === key && str(n.title, 5000) && n.title.trim());
      check(key === d.root ? n.parent === '' : id(n.parent) && Object.hasOwn(d.nodes, n.parent));
      check(Array.isArray(n.tags) && n.tags.every((t) => str(t, 500)));
      for (const prop of ['over', 'meta', 'foot', 'note', 'sub'])
        check(n[prop] === undefined || str(n[prop]));
      for (const prop of ['bold', 'italic', 'underline', 'done', 'fold'])
        check(n[prop] === undefined || typeof n[prop] === 'boolean');
      for (const prop of ['dx', 'dy']) check(n[prop] === undefined || Number.isFinite(n[prop]));
      for (const prop of ['highlight', 'ink'])
        check(!n[prop] || (typeof n[prop] === 'string' && /^#[0-9a-f]{6}$/i.test(n[prop])));
      check(n.comments === undefined || (Array.isArray(n.comments) && n.comments.every((t) => str(t, 2000))));
      check(n.color === undefined || color(n.color));
      check(n.icon === undefined || n.icon === '' || id(n.icon));
      check([undefined, 0, 13, 16, 20].includes(n.fontSize));
      if (n.photo != null) {
        known(n.photo, ['url', 'ratio', 'width']);
        const { url, ratio, width } = n.photo;
        check(str(url, 1400000) && /^data:image\/(png|jpeg|gif);base64,[a-z0-9+/]+=*$/i.test(url));
        check(Number.isFinite(width) && width > 0 && width <= 330 && Number.isFinite(ratio) && ratio >= 0.1);
      }
    }
    for (const key of Object.keys(d.nodes)) {
      let p = key;
      const path = [];
      while (!depths.has(p)) {
        check(path.length < 256);
        path.push(p);
        p = d.nodes[p].parent;
      }
      let depth = depths.get(p);
      check(depth + path.length <= 256);
      while (path.length) depths.set(path.pop(), ++depth);
    }
  }
  return value;
}
function mergeMindmaps(base, local, remote) {
  const result = emptyMindmaps();
  const keys = new Set([...Object.keys(local.maps), ...Object.keys(remote.maps)]);
  for (const k of keys) {
    const a = base.maps[k],
      b = local.maps[k],
      c = remote.maps[k];
    if (!same(a, b) && !same(a, c) && !same(b, c)) throw Error('Concurrent mind map edit');
    const current = same(a, b) ? c : b;
    if (current) result.maps[k] = current;
  }
  return mindmapData(result);
}
class MindmapStore extends WorkbenchFileStore {
  constructor(plugin) {
    super(plugin, 'mindmaps', '思维导图', emptyMindmaps, mindmapData, mergeMindmaps);
  }
}

// Export only on a direct request. The Obsidian create API never replaces an existing note.
async function exportMindmap(vault, title, content) {
  const base =
    Array.from(
      title
        .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-')
        .trim()
        .replace(/^\.+|\.+$/g, ''),
    )
      .slice(0, 52)
      .join('') || '思维导图';
  let path = base + '.canvas';
  for (let i = 2; await vault.adapter.exists(path); i++) path = base + ' (' + i + ').canvas';
  await vault.create(path, JSON.stringify(content, null, 2) + '\n');
  return path;
}

// The shell owns navigation and the theme. The editor lives in its own shadow root,
// with no scripts, globals, or localStorage data from the standalone prototype.
function openMindmaps(window, document, plugin, icon, hidePopup, request) {
  const host = document.createElement('section');
  host.id = 'mindmaps';
  host.setAttribute('aria-label', '思维导图');
  const root = host.attachShadow({ mode: 'open' });
  root.append(document.querySelector('#mindmap-template').content.cloneNode(true));
  document.querySelector('#page').append(host);
  const store = plugin.mindmaps,
    header = document.querySelector('.head');
  const button = (cls, label, symbol) => {
    const b = document.createElement('button');
    b.className = cls;
    b.title = label;
    b.setAttribute('aria-label', label);
    b.innerHTML = icon(symbol) + '<span>' + label + '</span>';
    return b;
  };
  const search = button('search rim mind-search', '搜索画布、节点或标签…', 'search'),
    add = button('rim mind-new', '新建画布', 'plus');
  search.innerHTML += '<kbd>' + (/Mac/i.test(window.navigator.platform) ? '⌘ K' : 'Ctrl K') + '</kbd>';
  header.classList.add('mind-open');
  header.querySelector('.search').after(search);
  header.querySelector('.actions').append(add);
  const events = new window.AbortController(),
    { signal } = events;
  let editor,
    queued = request;
  const wrap = root.querySelector('.mind-root');
  function theme() {
    wrap.classList.toggle('dark', !document.documentElement.classList.contains('light'));
    wrap.style.setProperty('--hue', String((accents[plugin.get('accent', 'emerald')] || accents.emerald)[1]));
  }
  theme();
  function refresh() {
    if (signal.aborted) return;
    const notice = root.querySelector('.mind-status');
    const unavailable = store.conflict || store.unavailable || plugin.blocked || plugin.readUnavailable;
    notice.hidden = !unavailable;
    if (unavailable)
      notice.textContent = store.conflict
        ? '画布存在冲突，未覆盖磁盘版本。请核对 mindmaps.json 后重新加载插件。'
        : '画布暂时不可写，请检查知识库同步状态。';
    search.disabled = add.disabled = !store.value || !!unavailable;
    if (!store.value || store.unavailable) {
      if (!editor && unavailable) root.querySelector('#home').textContent = '';
      return;
    }
    if (!editor) editor = mountMindmaps(window, document, root, wrap, store, plugin, signal);
    else editor.update();
    if (queued) {
      const dest = queued;
      queued = null;
      editor.jump(dest);
    }
  }
  function find() {
    hidePopup();
    editor?.search();
  }
  search.onclick = find;
  add.onclick = () => {
    hidePopup();
    editor?.action('create');
  };
  store.listeners.add(refresh);
  search.disabled = add.disabled = true;
  store
    .reload()
    .then(refresh)
    .catch(() => {
      if (!signal.aborted) new Notice('思维导图读取失败，请检查工作台数据。');
    });
  return {
    theme,
    search: find,
    jump(link) {
      if (editor) editor.jump(link);
      else queued = link;
    },
    destroy() {
      store.listeners.delete(refresh);
      editor?.destroy();
      events.abort();
      search.remove();
      add.remove();
      header.classList.remove('mind-open');
      host.remove();
    },
  };
}

function mountMindmaps(window, document, root, wrap, store, plugin, signal) {
  root.host.classList.toggle('is-handheld', document.documentElement.classList.contains('handheld'));
  const { ResizeObserver, navigator, Image, FileReader, crypto } = window;
  const $ = (s) => root.querySelector(s),
    $$ = (s) => Array.from(root.querySelectorAll(s));
  const items = structuredClone(store.value.maps);
  let snapshot = store.value;
  function save() {
    const next = { schema: 1, maps: JSON.parse(JSON.stringify(items)) };
    try {
      if (store.save(snapshot, next)) {
        snapshot = next;
        return true;
      }
    } catch {}
    new Notice('画布尚未写入。请检查数据文件和同步状态。', 7000);
    return false;
  }

  const svgLib = Object.fromEntries(
    [
      'book-open',
      'ellipsis',
      'search',
      'check',
      'circle-alert',
      'list-filter',
      'arrow-down-wide-narrow',
      'list',
      'plus',
      'flag',
      'git-branch',
      'files',
      'refresh-cw',
      'x',
    ]
      .map((k) => [k, getIcon(k)?.outerHTML])
      .filter(([, markup]) => markup),
  );
  const icons = {
    map: 'M6 12h4c4 0 1-8 6-8h3M10 12h9M10 12c4 0 1 8 6 8h3 M2 10h4v4H2z M19 2h3v4h-3z M19 10h3v4h-3z M19 18h3v4h-3z',
    cal: 'M4 5h16a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1M7 3v4m10-4v4M3 10h18m-13 4h1m3 0h1m3 0h1m-9 3h1m3 0h1',
    check: 'M6 12l4 4 8-8',
    clipboard: 'M9 5H5v16h14V5h-4M9 3h6v4H9zM8 14l3 3 5-6',
    cloud: 'M7 18H6A5 5 0 1 1 7 8a7 7 0 0 1 13 2 4 4 0 0 1-2 8h-1M9 15l2 2 5-5',
    save: 'M3 4h14l4 4v12H3zM8 4v6h8V4M8 20v-6h8v6',
    undo: 'M4 5v6h6M4 11l3-3a8 8 0 1 1 1 12',
    redo: 'M20 5v6h-6m6 0-3-3a8 8 0 1 0-1 12',
    clock: 'M3 11a9 9 0 1 1 2 7M3 5v6h6m3-4v5l3 2',
    send: 'M21 3 3 10l8 3 3 8 7-18ZM11 13 21 3',
    search: 'M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0m-2 5 6 6',
    pen: 'M4 16 16 4l4 4-12 12-5 1 1-5ZM14 6l4 4M13 21h8',
    right: 'm9 6 6 6-6 6',
    down: 'm6 9 6 6 6-6',
    back: 'm10 5-7 7 7 7M3 12h18',
    close: 'M6 6l12 12M6 18 18 6',
    plus: 'M5 12h14M12 5v14',
    minus: 'M5 12h14',
    fit: 'M3 9V3h6m6 0h6v6M3 15v6h6m6 0h6v-6M8 8h8v8H8z',
    layers: 'm2 7 10-5 10 5-10 5L2 7zm0 5 10 5 10-5M2 17l10 5 10-5',
    shield: 'm12 2 9 4v5c0 5-4 9-9 11-5-2-9-6-9-11V6l9-4Zm-4 10 3 3 5-6',
    db: 'M4 6a8 3.5 0 1 0 16 0A8 3.5 0 1 0 4 6v12a8 3.5 0 0 0 16 0V6M4 12a8 3.5 0 0 0 16 0',
    pointer: 'm4 3 16 9-7 1 4 6-3 2-4-7-5 5L4 3z',
    copy: 'M8 8h12v13H8ZM15 8V3H3v13h5',
    download: 'M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5',
    ok: 'M8 12l3 3 5-6M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0',
  };
  ('use strict');
  const icons2 = {
    sun: 'M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5M16 12a4 4 0 1 1-8 0 4 4 0 1 1 8 0',
    plan: 'M3 4v16h18M7 6h6m-3 5h10m-13 5h8',
    expand: 'M4 9V4h5m6 0h5v5m0 6v5h-5M4 15v5h5',
    shrink: 'M4 9h5V4m6 0v5h5m0 6h-5v5M9 20v-5H4',
    box: 'm12 2 9 5v10l-9 5-9-5V7l9-5zm0 10v10M3 7l9 5 9-5',
    hand: 'M7 12V6a1.6 1.6 0 0 1 3.2 0V4a1.6 1.6 0 0 1 3.2 0v2a1.6 1.6 0 0 1 3.2 0v3a1.6 1.6 0 0 1 3.2 0v5c0 5-2 8-7.2 8-4 0-5-2-7-5l-3-5a1.7 1.7 0 0 1 2.5-2L7 12zm3.2-6v5m3.2-5v5m3.2-2v3',
    target:
      'M20 12a8 8 0 1 1-16 0 8 8 0 1 1 16 0M12 1v4m0 14v4M1 12h4m14 0h4M14 12a2 2 0 1 1-4 0 2 2 0 1 1 4 0',
    trash: 'M3 6h18M10 10v7m4-7v7M6 6l1 15h10l1-15M9 6V3h6v3',
    branch: 'M3 4h6v5H3zM15 3h6v5h-6zM15 16h6v5h-6zM9 6h6M12 6v12h3',
    note: 'M5 3h10l4 4v14H5V3zm3 9h8m-8 4h5',
    arrow: 'M5 12h14m-6-6 6 6-6 6',
    fold: 'M5 5h14M5 12h14M5 19h14',
    left: 'm15 6-6 6 6 6',
    layout: 'M3 4h18v16H3zM9 4v16M3 10h18',
    spark: 'm12 2 2.2 7.7L22 12l-7.8 2.3L12 22l-2.3-7.7L2 12l7.7-2.3Z',
  };
  const e = (v) =>
    String(v ?? '').replace(
      /[&<>"']/g,
      (k) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[k],
    );
  function ic(name, size = 17) {
    return Object.hasOwn(svgLib, name)
      ? svgLib[name].replace(' ico"', '"').replace('<svg ', `<svg style="--i:${size}px" `)
      : `<svg viewBox="0 0 24 24" style="--i:${size}px" fill="none" stroke="currentColor" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true"><path d="${icons2[name] || icons[name] || icons.map}"/></svg>`;
  }
  const btn = (act, t, cl = '', title = '', attr = '') =>
    `<button type="button" data-do="${e(act)}" class="${cl}" ${title ? 'title="' + e(title) + '" aria-label="' + e(title) + '"' : ''} ${attr}>${t}</button>`;
  const ib = (a, i, t, s = 17, cl = '') => btn(a, ic(i, s), 'ico ' + cl, t);
  const sep = '<i class="sep"></i>',
    fill = '<span class="fill"></span>';
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v)),
    uid = () =>
      Array.from(crypto.getRandomValues(new Uint8Array(8)), (v) => v.toString(16).padStart(2, '0')).join('');
  const pick = (id, label, opts, v, i = 'list-filter') =>
    `<label class="pick">${ic(i, 15)}<select aria-label="${e(label)}" id="${id}">${opts.map(([a, t]) => `<option value="${e(a)}" ${String(a) === String(v) ? 'selected' : ''}>${e(t)}</option>`).join('')}</select>${ic('down', 13)}</label>`;
  const tabs = (arr, v, action, sm = false) =>
    `<div class="tabs ${sm ? 'tinyTabs' : ''}">${arr.map(([a, t, i]) => btn(action + ':' + a, (i ? ic(i, 16) : '') + e(t), v === a ? 'active' : '', '', `aria-pressed="${v === a}"`)).join('')}</div>`;
  const toast = (s) => {
    clearTimeout(toast.t);
    (dlg.open ? dlg : $('#canvas').open ? $('#canvas') : wrap).append($('#toast'));
    $('#toast').textContent = s;
    $('#toast').classList.add('show');
    toast.t = setTimeout(() => $('#toast').classList.remove('show'), 2450);
  };
  const dlg = $('#dialog');
  function close() {
    if (dlg.contains($('#toast'))) wrap.append($('#toast'));
    dlg.close();
    dlg.style.left = dlg.style.top = '';
  }
  function pop(title, content, foot = '', style = 'drawer', at = null) {
    if ($('#toast') && dlg.contains($('#toast'))) wrap.append($('#toast'));
    dlg.className = style;
    dlg.style.left = dlg.style.top = '';
    dlg.setAttribute('aria-label', title || '画布选项');
    dlg.innerHTML =
      (title
        ? `<div class="dh"><h2 class="el">${e(title)}</h2>${fill}${ib('close', 'x', '关闭', 19)}</div>`
        : '') +
      '<div class="db">' +
      content +
      '</div>' +
      (foot ? '<div class="df">' + foot + '</div>' : '');
    if (!dlg.open) dlg.showModal();
    if (at) {
      const a = at.getBoundingClientRect();
      dlg.style.left = clamp(a.right - dlg.offsetWidth, 8, window.innerWidth - dlg.offsetWidth - 8) + 'px';
      dlg.style.top = clamp(a.bottom + 8, 8, window.innerHeight - dlg.offsetHeight - 8) + 'px';
    }
    $('.db').scrollTop = 0;
    dlg.querySelector('[data-focus]')?.focus();
  }
  function option(a, i, label, desc = '', active = false) {
    return btn(
      a,
      ic(i, 17) +
        '<span><b>' +
        e(label) +
        '</b>' +
        (desc ? '<small>' + e(desc) + '</small>' : '') +
        '</span>' +
        fill +
        (active ? ic('check', 16) : ''),
      'option' + (active ? ' active' : ''),
    );
  }

  Object.assign(icons2, {
    star: 'M12 3l2.8 5.6 6.2.9-4.5 4.4 1.1 6.1-5.6-2.9L6.4 20l1.1-6.1L3 9.5l6.2-.9z',
    grid: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z',
    unfold: 'm7 7 5-5 5 5M7 17l5 5 5-5M4 12h16',
    collapse: 'M7 2l5 5 5-5M7 22l5-5 5 5M4 12h16',
    light: 'M9 17h6m-5 4h4m-5-7a6 6 0 1 1 6 0',
    tag: 'M3 4h9l9 9-8 8-10-10z M8 8h.2v.2H8z',
    sibling: 'M4 12h4q2 0 2-2V6q0-2 2-2h7M7 12q3 0 3 3v3q0 2 2 2h7M16 12h6m-3-3v6',
  });
  const canvas = $('#canvas'),
    home = $('#home'),
    clone = structuredClone;
  function findDialog(title, fetch) {
    pop(
      title,
      '<input id="find" type="search" data-focus placeholder="输入关键词" autocomplete="off"><div id="results"></div>',
      '',
      '',
    );
    const run = () => {
      const list = fetch($('#find').value.trim().toLowerCase());
      $('#results').innerHTML = list.length
        ? '<h3>' +
          list.length +
          ' 个结果</h3>' +
          list
            .map(([action, name, detail]) =>
              btn(action, '<small>' + e(name) + '</small><span>' + e(detail) + '</span>', 'item'),
            )
            .join('')
        : '<p class="empty">没有匹配的内容</p>';
    };
    $('#find').oninput = run;
    run();
  }
  function confirmBox(t, desc, button, cb) {
    pop(
      t,
      '<p class="text">' + e(desc) + '</p>',
      btn('close', '取消', 'minor') + '<button class="solid" id="confirm">' + button + '</button>',
      '',
    );
    $('#confirm').onclick = () => {
      close();
      cb();
    };
  }
  function historyFor(store, save) {
    const states = new Map();
    const get = (key) => {
      if (!states.has(key)) states.set(key, [[], []]);
      return states.get(key);
    };
    const apply = (key, fn) => {
      const [a, b] = get(key),
        old = JSON.stringify(store[key]);
      fn();
      if (old !== JSON.stringify(store[key])) {
        a.push(old);
        if (a.length > 35) a.shift();
        b.length = 0;
        save();
      }
    };
    const step = (key, i) => {
      const pair = get(key),
        a = pair[i],
        b = pair[1 - i];
      if (!a.length) return false;
      b.push(JSON.stringify(store[key]));
      store[key] = JSON.parse(a.pop());
      save();
      return true;
    };
    return { get, apply, step, forget: (id) => states.delete(id) };
  }
  function matchText(fields, s) {
    return fields.filter(Boolean).join(' ').toLowerCase().includes(s);
  }

  const Maps = (() => {
    const history = historyFor(items, save);
    const blueprints = [
      ['空白画布', 0, []],
      [
        '项目拆解',
        1,
        [
          ['项目目标', '核心问题', '成功标准'],
          ['实施路径', '关键里程碑', '协作分工', '验收方案'],
          ['资源与风险', '资源清单', '待确认事项'],
        ],
      ],
      [
        '阅读笔记',
        2,
        [
          ['关键观点', '核心论点', '论证逻辑'],
          ['摘录', '原文片段', '相关概念'],
          ['我的思考', '不同意见', '下一步行动'],
        ],
      ],
      [
        '方案比较',
        3,
        [
          ['方案 A', '收益', '代价', '约束'],
          ['方案 B', '收益', '代价', '约束'],
          ['决策依据', '优先级', '最终选择'],
        ],
      ],
    ];
    const paint = ['#527af4', '#12a493', '#e78946', '#9772df', '#cb5982', '#457fa7'];
    const make = (name, i) => {
      const id = uid(),
        root = uid(),
        d = { id, root, name, paint: i, nodes: {} };
      const put = (id, parent, title, more = {}) => (d.nodes[id] = { id, parent, title, tags: [], ...more });
      put(root, '', name);
      blueprints[i][2].forEach(([title, ...kids], j) => {
        const k = uid();
        put(k, root, title, { icon: ['target', 'layers', 'light'][j], color: (j + i) % 4 });
        kids.forEach((t) => put(uid(), k, t));
      });
      return d;
    };

    let active = '',
      selected = '',
      filter = 'all',
      style = 'cards',
      sort = 'recent',
      creating = 0,
      hand = false,
      model = null,
      full = false,
      custom = false;
    const doc = () => items[active],
      node = (id) => doc().nodes[id],
      all = () => Object.values(doc().nodes),
      children = (id) => all().filter((n) => n.parent === id),
      saveEdit = (fn) =>
        history.apply(active, () => {
          fn();
          doc().time = Date.now();
        });
    const fields = (n) => [n.title, n.sub, n.meta, n.foot, n.over, ...(n.tags || []), n.note];
    function miniature(d) {
      const nodes = Object.values(d.nodes),
        roots = nodes.filter((n) => n.parent === d.root).slice(0, 4);
      const base = d.paint || 0,
        mid = 105;
      let paths = '',
        marks = '';
      const rect = (x, y, w, h, fill, r = 5, stroke = 'none') =>
        `<rect x="${x}" y="${y - h / 2}" width="${w}" height="${h}" rx="${r}" fill="${fill}" stroke="${stroke}" stroke-width="1"/>`;
      const edge = (x, y, u, v, c) =>
        `<path d="M${x} ${y}C${(x + u) / 2} ${y} ${(x + u) / 2} ${v} ${u} ${v}" stroke="${c}" stroke-opacity=".72" stroke-width="1.6" fill="none"/>`;
      const box = (id, x, y, w, c, h = 24) => {
        let txt = d.nodes[id].title,
          units = 0,
          clip = '';
        for (const ch of txt) {
          const s = ch.charCodeAt(0) < 128 ? 5.8 : 10.5;
          if (units + s > w - 19) break;
          clip += ch;
          units += s;
        }
        marks +=
          rect(x, y, w, h, 'var(--paper)', 6, c + '65') +
          rect(x + 5, y, 2.8, 11, c, 1) +
          `<text x="${x + 11}" y="${y + 3.6}" font-size="10" font-weight="580" fill="var(--ink)">${e(clip)}</text>`;
      };
      const x = roots.length ? 26 : 136;
      marks +=
        rect(x, mid, 86, 37, paint[base], 9) +
        rect(x + 12, mid - 4, 61, 4, '#ffffffdd', 2) +
        rect(x + 12, mid + 5, 37, 3, '#ffffff99', 1.5);
      roots.forEach((n, j) => {
        const y = mid + (j - (roots.length - 1) / 2) * Math.min(62, 182 / roots.length),
          c = paint[n.color ?? j % 4],
          kids = nodes.filter((b) => b.parent === n.id).slice(0, roots.length > 3 ? 2 : 3);
        paths += edge(x + 86, mid, 146, y, c);
        box(n.id, 146, y, 80, c, 26);
        kids.forEach((k, v) => {
          const z = y + (v - (kids.length - 1) / 2) * 17,
            w = 53 + ((j * 27 + v * 17 + base * 7) % 34);
          paths += edge(226, y, 258, z, c);
          marks += rect(258, z, w, 12, c + '21', 4, c + '49') + rect(264, z, w * 0.66, 2.6, c + '90', 1.3);
        });
      });
      return `<svg aria-hidden="true" viewBox="0 0 370 210">${paths}${marks}</svg>`;
    }
    function templateArt(i) {
      const c = paint[i];
      return `<svg viewBox="0 0 82 56" aria-hidden="true">${!i ? '<path d="M32 28h18M41 19v18" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>' : `<rect fill="${c}" x="6" y="21" width="24" height="14" rx="4"/>${(i === 3 ? [15, 41] : [9, 28, 47]).map((y, k) => `<path d="M30 28C39 28 37 ${y} 47 ${y}" fill="none" stroke="${c}" stroke-width="1.4"/><rect x="46" y="${y - 5}" width="${k === 1 ? 28 : 24}" height="10" fill="${c}" opacity="${1 - 0.21 * k}" rx="3"/>`).join('')}`}</svg>`;
    }
    function library() {
      const docs = Object.values(items)
        .filter((d) => filter === 'all' || d.star)
        .sort((a, b) =>
          sort === 'name' ? a.name.localeCompare(b.name, 'zh-CN') : (b.time || 0) - (a.time || 0),
        );
      home.innerHTML = `<div class="libtop flex">${tabs(
        [
          ['all', '我的画布'],
          ['stars', '已收藏'],
        ],
        filter,
        'group',
      )}${fill}${pick(
        'sort',
        '画布排序',
        [
          ['recent', '最近修改'],
          ['name', '按名称'],
        ],
        sort,
        'arrow-down-wide-narrow',
      )}${sep}${ib('mode:cards', 'grid', '卡片视图', 17, style === 'cards' ? 'chosen' : '')}${ib('mode:list', 'list', '列表视图', 19, style === 'list' ? 'chosen' : '')}</div>
 <div class="gallery ${style}">${docs.map((d) => `<article class="sheetcard" data-l="${d.paint || 0}"><button class="openSheet" data-do="open:${d.id}" aria-label="打开 ${e(d.name)}"><div class="preview">${miniature(d)}</div><div class="caption"><div class="el">${e(d.name)}</div><small>${Object.keys(d.nodes).length} 个节点${d.time ? '　·　' + new Date(d.time).toLocaleDateString('zh-CN', { month: 'short', day: 'numeric' }) + ' 修改' : ''}</small></div></button>${ib('fav:' + d.id, 'star', d.star ? '取消收藏' : '收藏画布', 16, 'pin' + (d.star ? ' starred' : ''))}${ib('options:' + d.id, 'ellipsis', '管理 ' + d.name, 19, 'opt')}</article>`).join('') || '<div class="empty">' + (filter === 'all' ? '尚未创建画布' : '还没有收藏的画布') + '</div>'}</div>
 <div class="sectionTitle flex"><h2>快速新建</h2></div>
 <div class="quick">${blueprints.map(([name], i) => btn('create:' + i, templateArt(i) + '<b>' + name + '</b>' + fill + ic('right', 14), 'quickCard')).join('')}</div>`;
    }
    function create(i = 0) {
      creating = i;
      pop(
        '新建画布',
        '<label>画布名称<input data-focus maxlength="100" id="canvasName" placeholder="输入画布名称"></label><h3>选择模板</h3><div class="templates">' +
          blueprints
            .map(([name], j) =>
              btn('template:' + j, templateArt(j) + name, 'template' + (i === j ? ' act' : '')),
            )
            .join('') +
          '</div>',
        btn('close', '取消', 'minor') + btn('make', '创建画布', 'solid'),
        '',
      );
    }
    function register(d) {
      items[d.id] = d;
      d.time = Date.now();
      filter = 'all';
      save();
      library();
      open(d.id);
    }
    function actions(id, at) {
      const d = items[id],
        on = canvas.open;
      pop(
        '',
        option('rename:' + id, 'pen', '重命名') +
          option('duplicate:' + id, 'copy', '复制画布') +
          option('export:' + id, 'download', '导出 Obsidian 画布') +
          (on
            ? option('arrange', 'layers', '自动整理') + option('help', 'circle-alert', '快捷键')
            : option('drop:' + id, 'trash', '删除画布')),
        '',
        'pop',
        at,
      );
    }
    function rename(id) {
      pop(
        '重命名画布',
        '<label>画布名称<input id="canvasName" data-focus maxlength="100" value="' +
          e(items[id].name) +
          '"></label>',
        btn('close', '取消', 'minor') + btn('renamed:' + id, '保存', 'solid'),
        '',
      );
      $('#canvasName').select();
    }
    function open(id, location) {
      compact = true;
      editing = null;
      showTools = false;
      scope = '';
      outline = false;
      active = id;
      selected = doc().root;
      hand = false;
      custom = false;
      model = null;
      full = false;
      points.clear();
      drag = null;
      pinch = null;
      canvas.className = '';
      canvas.innerHTML =
        '<div id="bar"></div><div class="crumbs float" hidden></div><div class="float nodeTools" hidden></div><div id="stage" aria-label="思维导图画布"><div id="graph"><svg id="edges"></svg></div></div><div class="float dock"></div><div class="float zoom"></div>';
      if (!canvas.open) canvas.showModal();
      controls();
      paintTree();
      if (location) locate(location);
      model.arr.find((a) => a.id === selected)?.el.focus({ preventScroll: true });
    }
    function exit() {
      if (editing) finish();
      if (canvas.contains($('#toast'))) wrap.append($('#toast'));
      canvas.close();
      canvas.innerHTML = '';
      model = null;
      active = '';
      library();
    }

    Object.assign(icons2, {
      style: 'M4 19 10 4h2l6 15M7 13h8M3 22h18',
      photo: 'M3 4h18v16H3zM3 17l5-5 4 4 5-6 4 5M11 8a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0',
      chat: 'M5 4h14q2 0 2 2v10q0 2-2 2H10l-6 4v-4q-2 0-2-2V6q0-2 3-2ZM7 9h9M7 13h5',
      help: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M9 9a3 3 0 1 1 4 2.8q-1 .3-1 2M12 17h.01',
      cut: 'M7 7 20 20M7 17 20 4M8 6a3 3 0 1 1-6 0 3 3 0 1 1 6 0M8 18a3 3 0 1 1-6 0 3 3 0 0 1 6 0',
      tree: 'M8 2h8v6H8zM2 16h7v6H2zM15 16h7v6h-7zM12 8v4H5v4m7-4h7v4',
      bullet: 'M4 5h.1M4 12h.1M4 19h.1M9 5h12M9 12h12M9 19h12',
      wrap: 'M4 8h16v12H4zM12 8V2M9 5h6',
      hook: 'M4 6h8v12h8',
      curve: 'M3 6c12 0 5 12 18 12',
      focus: 'M3 10V4h6M15 4h6v6m0 4v6h-6M9 20H3v-6M15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0',
    });
    const apple = /Mac|iPhone|iPad/i.test(navigator.platform),
      mod = apple ? '⌘' : 'Ctrl+',
      foldKey = apple ? '⌘ .' : 'Alt+.';
    let compact = true,
      outline = false,
      scope = '',
      editing = null,
      clipboard = null,
      showTools = false;
    const viewRoot = () => scope || doc().root,
      lookup = (id) => model?.arr.find((a) => a.id === id);
    function controls() {
      const n = node(selected),
        p = selected !== viewRoot(),
        [a, b] = history.get(active);
      $('#bar').innerHTML =
        `<div class="docName flex">${ib('viewMap', outline ? 'map' : 'bullet', outline ? '切换到思维导图' : '切换到大纲', 19, outline ? 'on' : '')}${btn('rename:' + active, '<span class="el">' + e(doc().name) + '</span>', 'titleName', '重命名画布')}</div>
 <div class="commands flex">${btn('child', ic('plus', 16) + '子节点', 'minor', outline ? '插入子节点' : '插入子节点 · Tab')}${btn('sibling', ic('sibling', 17) + '同级节点', 'cmd', '插入同级节点 · Enter', p ? '' : 'disabled')}${btn('edit', ic('pen', 16) + '编辑', 'cmd', '编辑节点属性')}${ib('nodeOptions', 'ellipsis', '更多节点操作')}</div>
 <div class="rightOps flex">${btn('undo', ic('undo'), 'ico', '撤销 ' + mod + 'Z', a.length ? '' : 'disabled')}${btn('redo', ic('redo'), 'ico', '重做 ' + mod + 'Shift+Z', b.length ? '' : 'disabled')}${sep}${ib('findNode', 'search', '查找节点')}${ib('options:' + active, 'ellipsis', '画布操作', 20)}${ib('max', full ? 'shrink' : 'expand', full ? '退出全屏' : '全屏')}${ib('exit', 'x', '关闭画布', 21)}</div>`;
      $('.dock').innerHTML =
        (outline ? ib('viewMap', 'map', '切换到思维导图') : ib('structure', 'map', '结构与分支线', 19)) +
        ib('pan', 'hand', '抓手工具', 17, hand ? 'on' : '') +
        ib('center', 'target', '定位中心节点') +
        sep +
        ib('out', 'collapse', '收起一层') +
        ib('in', 'unfold', '展开一层');
      $('.zoom').innerHTML =
        ib('minus', 'minus', '缩小') +
        btn('one', (model ? Math.round(model.z * 100) : 100) + '%', 'scale', '重置缩放', 'id="percent"') +
        ib('plus', 'plus', '放大') +
        sep +
        ib('fit', 'fit', '适合窗口') +
        ib('help', 'help', '快捷键 · ?', 17);
      const strip = $('.nodeTools');
      strip.hidden = !showTools || hand || !!editing;
      strip.innerHTML =
        ib('style', 'style', '文本样式') +
        ib('done', 'ok', n.done ? '激活节点' : '完成节点', 18, n.done ? 'on' : '') +
        ib('describe', 'note', '编辑描述 · Shift+Enter', 17, n.sub ? 'on' : '') +
        ib('photo', 'photo', n.photo ? '查看图片' : '插入图片') +
        ib('comments', 'chat', '评论', 17, n.comments?.length ? 'on' : '') +
        sep +
        ib('focus', 'focus', scope === selected ? '返回完整导图' : '进入当前节点') +
        ib('nodeOptions', 'ellipsis', '节点菜单');
      const crumbs = $('.crumbs');
      crumbs.hidden = !scope;
      if (scope) {
        const path = [];
        for (let k = scope; k; k = node(k).parent) path.unshift(k);
        crumbs.innerHTML =
          path.map((k) => btn('focus:' + k, e(node(k).title), 'el', node(k).title)).join(ic('right', 13)) +
          ib('focus:' + doc().root, 'x', '退出聚焦', 14);
      }
    }
    function restoreFocus() {
      if (model && !dlg.open && !editing) lookup(selected)?.el.focus({ preventScroll: true });
    }
    function linkBox(url) {
      pop(
        '节点链接',
        '<p class="intro">请在已同步这张画布的同名知识库中打开。</p><input id="localUrl" readonly value="' +
          e(url) +
          '">',
        '',
        '',
      );
      $('#localUrl').select();
    }

    function jump({ map: id, node: n }) {
      if (!id) return;
      if (!Object.hasOwn(items, id) || (n && !Object.hasOwn(items[id].nodes, n))) {
        toast('找不到对应画布或节点');
        return;
      }
      if (dlg.open || editing) {
        toast('请先完成当前编辑，再打开节点链接');
        return;
      }
      open(id, n);
    }

    function help() {
      const group = (h, rows) =>
        '<h3>' +
        h +
        '</h3>' +
        rows
          .map(([k, v]) => '<div class="keyrow"><span>' + v + '</span><kbd>' + e(k) + '</kbd></div>')
          .join('');
      pop(
        '快捷键',
        group('思维导图', [
          ['↑ ↓ ← →', '按方向切换节点'],
          ['Enter', '插入同级节点，中心节点下插入子节点'],
          ['Tab', '插入子节点'],
          ['Shift+Tab', '在当前节点与上级之间插入父节点'],
          [foldKey, '展开或折叠分支'],
          ['Delete / Backspace', '删除节点及下级'],
          ['Space / F2', '编辑标题，也可双击或直接输入'],
          ['Shift+Enter', '选中时编辑描述，输入时换行'],
          [mod + 'Shift+Enter', '编辑时手动换行'],
          ['Enter / Esc', '保存输入 / 取消输入'],
          [mod + 'Enter', '完成或激活节点'],
          ['Alt+↑ / ↓', '上移或下移节点'],
        ]) +
          group('大纲', [
            ['↑ / ↓', '切换上一行或下一行'],
            ['Enter', '连续新增同级节点'],
            ['Tab / Shift+Tab', '缩进 / 提升一级'],
          ]) +
          group('通用', [
            [mod + 'C / X / V', '复制、剪切、粘贴分支'],
            [mod + 'D', '创建副本'],
            [mod + 'Z / ' + mod + 'Y', '撤销 / 重做'],
            [mod + 'B / I / U', '加粗、斜体、下划线'],
            [mod + 'K / F', '查找节点'],
            [mod + '+ / ' + mod + '−', '放大或缩小'],
            ['0', '适合窗口'],
            ['Esc', '退出聚焦或关闭画布'],
            ['?', '打开快捷键'],
          ]) +
          '<h3>拖动与粘贴</h3><p class="intro">拖到节点中央可成为它的子节点，拖到边缘可插入同级。拖动空白处平移，双指缩放。粘贴多行文本时，使用 Tab 或两个空格区分层级。</p>',
        '',
        '',
      );
    }
    function menu(at) {
      const n = node(selected),
        p = selected !== viewRoot();
      const row = (a, i, label, key = '') =>
        btn(a, ic(i, 16) + label + fill + (key ? '<kbd>' + e(key) + '</kbd>' : ''), 'menuRow');
      pop(
        '',
        row('write', 'pen', '编辑文字', 'F2') +
          row('describe', 'note', '编辑描述', 'Shift+Enter') +
          row('edit', 'tag', '节点属性') +
          '<hr>' +
          row('child', 'plus', '插入子节点', outline ? '' : 'Tab') +
          (p
            ? row('sibling', 'sibling', '插入同级节点', 'Enter') +
              row('parent', 'wrap', '插入父节点', outline ? '' : 'Shift+Tab')
            : '') +
          '<hr>' +
          row('copy', 'copy', '复制', mod + 'C') +
          (p ? row('cut', 'cut', '剪切', mod + 'X') : '') +
          row('paste', 'clipboard', '粘贴', mod + 'V') +
          (p ? row('copyTree', 'files', '创建副本', mod + 'D') + row('move', 'branch', '移动到…') : '') +
          '<hr>' +
          (children(selected).length
            ? row('toggle', 'layers', n.fold ? '展开子节点' : '折叠子节点', foldKey)
            : '') +
          row('linkNode', 'branch', '复制节点链接') +
          row('focus', 'focus', scope === selected ? '退出聚焦' : '进入当前节点') +
          (p ? row('remove', 'trash', '删除分支', 'Delete') : '') +
          row('help', 'help', '快捷键', '?'),
        '',
        'pop',
        at,
      );
    }
    function structure(at) {
      const opts = [
        ['right', 'map', '向右'],
        ['left', 'map', '向左'],
        ['both', 'git-branch', '左右分布'],
        ['down', 'tree', '组织架构'],
      ];
      const buttons = (list, field, def) =>
        list
          .map(([v, i, t]) =>
            btn('layout:' + field + ':' + v, ic(i, 17) + t, (doc()[field] || def) === v ? 'on' : ''),
          )
          .join('');
      pop(
        '',
        '<div class="structure"><h3>结构</h3>' +
          buttons(opts, 'flow', 'right') +
          (model.w0 < 700 ? btn('compact', ic('list', 16) + '窄屏排列', compact ? 'on' : '') : '') +
          '<h3>分支线</h3>' +
          buttons(
            [
              ['curve', 'curve', '曲线'],
              ['hook', 'hook', '折线'],
            ],
            'line',
            'curve',
          ) +
          '</div>' +
          option('arrange', 'layers', '自动整理') +
          option('foldAll', 'collapse', '折叠所有节点') +
          option('expandAll', 'unfold', '展开所有节点'),
        '',
        'pop',
        at,
      );
    }

    function construct(d, exporting = false) {
      const groups = new Map(),
        arr = [],
        edges = [];
      for (const item of Object.values(d.nodes)) {
        if (!groups.has(item.parent)) groups.set(item.parent, []);
        groups.get(item.parent).push(item);
      }
      const walk = (id, depth, color = 0) => {
        const n = d.nodes[id],
          kids = groups.get(id) || [];
        const a = { id, n, depth, color: n.color ?? color, more: kids.length, children: [] };
        arr.push(a);
        if (!n.fold || exporting)
          a.children = kids.map((k, i) => {
            const b = walk(k.id, depth + 1, depth ? a.color : i % 4);
            edges.push([a, b]);
            return b;
          });
        return a;
      };
      const root = walk(exporting ? d.root : viewRoot(), 0);
      function total(id) {
        const size = 1 + (groups.get(id) || []).reduce((sum, n) => sum + total(n.id), 0);
        sizes.set(id, size);
        return size;
      }
      const sizes = new Map();
      total(root.id);
      for (const a of arr) a.total = sizes.get(a.id) - 1;
      return { root, arr, edges };
    }
    function layout(v, gap = 48, pad = 10) {
      function measure(a, x) {
        a.x = x;
        a.h = a.el?.offsetHeight || a.h;
        a.sep = a.depth ? pad : Math.max(pad, 22);
        a.span = 0;
        for (const c of a.children) {
          measure(c, x + a.w + gap);
          a.span += c.height + a.sep;
        }
        a.span = Math.max(0, a.span - a.sep);
        a.height = Math.max(a.h, a.span);
      }
      function position(a, top, dx = 0, dy = 0) {
        dx += a.n.dx || 0;
        dy += a.n.dy || 0;
        a.x += dx;
        a.y = top + (a.height - a.h) / 2 + dy;
        let y = top + (a.height - a.span) / 2;
        for (const c of a.children) {
          position(c, y, dx, dy);
          y += c.height + a.sep;
        }
      }
      measure(v.root, 0);
      position(v.root, 0);
    }

    function positionTree(m) {
      const root = m.root,
        flow = doc().flow || 'right',
        down = flow === 'down';
      for (const a of m.arr) {
        a.w = a.el.offsetWidth;
        a.h = a.el.offsetHeight;
        a.el.classList.remove('flipped');
      }
      if (m.vertical) {
        let y = 0;
        for (const a of m.arr) {
          a.x = Math.min(a.depth, 8) * m.indent;
          a.y = y;
          y += a.h + (outline ? 4 : 12);
        }
        return;
      }
      const gap = m.w0 < 1050 ? 49 : 60,
        pad = m.h0 < 900 ? 9 : 13;
      if (down) {
        const levels = [];
        for (const a of m.arr) levels[a.depth] = Math.max(levels[a.depth] || 0, a.h);
        function size(a) {
          a.span = a.children.reduce((n, c) => n + size(c) + 24, -24);
          return (a.size = Math.max(a.w, a.span));
        }
        function set(a, x, y) {
          a.x = x + (a.size - a.w) / 2;
          a.y = y;
          let next = x + (a.size - a.span) / 2;
          for (const c of a.children) {
            set(c, next, y + levels[a.depth] + 64);
            next += c.size + 24;
          }
        }
        size(root);
        set(root, 0, 0);
      } else if (flow === 'both') {
        root.x = root.y = 0;
        for (const side of [0, 1]) {
          const tmp = { ...root, n: {}, children: root.children.filter((_, i) => i % 2 === side) };
          layout({ root: tmp }, gap, pad);
          function shift(a) {
            a.y -= tmp.y;
            if (side) {
              a.x = root.w - a.x - a.w;
              a.el.classList.add('flipped');
            }
            a.children.forEach(shift);
          }
          tmp.children.forEach(shift);
        }
      } else {
        layout(m, gap, pad);
        if (flow === 'left')
          for (const a of m.arr) {
            a.x = root.w - a.x - a.w;
            a.el.classList.add('flipped');
          }
      }
    }
    function connect() {
      for (const a of model.arr) {
        a.el.style.left = Math.round(a.x) + 'px';
        a.el.style.top = Math.round(a.y) + 'px';
      }
      const hook = doc().line === 'hook';
      $('#edges').innerHTML = model.edges
        .map(([a, b]) => {
          let path;
          if (model.vertical) {
            const x = a.x + 7,
              h = b.y + b.h / 2;
            path = `M${x} ${a.y + a.h}V${h - 6}Q${x} ${h} ${b.x} ${h}`;
          } else if (doc().flow === 'down') {
            const x = a.x + a.w / 2,
              y = a.y + a.h,
              u = b.x + b.w / 2,
              w = b.y,
              h = (y + w) / 2;
            path = `M${x} ${y}` + (hook ? `V${h}H${u}V${w}` : `C${x} ${h} ${u} ${h} ${u} ${w}`);
          } else {
            const rev = b.x < a.x,
              x = rev ? a.x : a.x + a.w,
              y = a.y + a.h / 2,
              u = rev ? b.x + b.w : b.x,
              w = b.y + b.h / 2,
              g = (x + u) / 2;
            path = `M${x} ${y}` + (hook ? `H${g}V${w}H${u}` : `C${g} ${y} ${g} ${w} ${u} ${w}`);
          }
          return `<path d="${path}" stroke="${paint[b.color]}" stroke-width="${a.depth ? 1.5 : 2}" stroke-linejoin="round" stroke-opacity="${outline ? 0.2 : 0.62}" fill="none"/>`;
        })
        .join('');
    }
    function decorations(a) {
      const n = a.n,
        id = a.id;
      const count = n.fold && a.more ? a.total : 0;
      const fold = a.more
        ? btn(
            'toggle:' + id,
            count || ic('down', 13),
            'foldNode' + (count ? ' count' : ''),
            count ? '展开 ' + count + ' 个下级节点' : '折叠子节点',
          )
        : '';
      const add = btn('child:' + id, ic('plus', 14), 'addNode', '插入子节点');
      const img = n.photo
        ? `<div class="attachment" style="width:${n.photo.width}px;aspect-ratio:${n.photo.ratio}"><button data-do="photo:${id}" aria-label="查看图片"><img alt="节点图片" draggable="false" src="${e(n.photo.url)}"></button><button class="grip" aria-label="拖动调整图片大小"></button></div>`
        : '';
      const comment = n.comments?.length
        ? btn('comments:' + id, ic('chat', 13) + n.comments.length, 'commentCount', '查看评论')
        : '';
      return img + comment + '<div class="nodeEdge">' + fold + add + '</div>';
    }
    function ensure(id, animate = false) {
      const m = model,
        a = lookup(id);
      if (!a) return;
      const W = m.w0,
        H = m.h0 - (m.w0 < 770 ? 110 : 65),
        top = scope ? 52 : 18;
      const margin = m.vertical ? 16 : 58;
      const x = m.x + a.x * m.z,
        y = m.y + a.y * m.z;
      m.x += Math.max(margin, Math.min(W - margin - a.w * m.z, x)) - x;
      m.y += Math.max(top, Math.min(H - 14 - a.h * m.z, y)) - y;
      apply(animate);
    }
    function refresh(id = selected, origin = selected) {
      const a = lookup(origin),
        prev = a && [a.x, a.y];
      selected = id;
      showTools = true;
      paintTree('', 'hold');
      const b = lookup(origin);
      if (b && prev) {
        model.x += (prev[0] - b.x) * model.z;
        model.y += (prev[1] - b.y) * model.z;
      }
      ensure(selected);
      restoreFocus();
    }

    function markup(a) {
      const n = a.n;
      const badges = n.tags.map((t) => '<span class="tag">' + e(t) + '</span>').join('');
      const icon = n.icon ? '<span class="emblem">' + ic(n.icon, 17) + '</span>' : '';
      const over = n.over ? '<small class="over">' + e(n.over) + '</small>' : '';
      const meta = n.meta ? '<small class="meta">' + e(n.meta) + '</small>' : '';
      const title =
        '<b><span style="' +
        (n.bold ? 'font-weight:750;' : '') +
        (n.italic ? 'font-style:italic;' : '') +
        (n.underline ? 'text-decoration:underline;' : '') +
        (n.fontSize ? 'font-size:' + Number(n.fontSize) + 'px;' : '') +
        (n.ink ? 'color:' + e(n.ink) + ';' : '') +
        (n.highlight
          ? 'background:' + e(n.highlight) + ';' + (n.ink ? '' : 'color:#192641;') + 'border-radius:3px;'
          : '') +
        '">' +
        e(n.title) +
        '</span></b>';
      const sub = n.sub ? '<p>' + e(n.sub) + '</p>' : '';
      const foot = n.foot ? '<div class="foot">' + e(n.foot) + '</div>' : '';

      const note = n.note ? btn('edit:' + a.id, ic('note', 14), 'noteBtn', '编辑备注') : '';
      return (
        (outline ? btn('bullet:' + a.id, '', 'bullet', '双击聚焦当前节点') : '') +
        over +
        '<div class="front">' +
        icon +
        badges +
        title +
        meta +
        note +
        '</div>' +
        sub +
        foot +
        decorations(a)
      );
    }
    function paintTree(spot = '', intent = 'auto') {
      if (scope && !node(scope)) scope = '';
      const last = model,
        stage = $('#stage'),
        graph = $('#graph'),
        tiny = stage.clientHeight < 930;
      const m = (model = {
        ...construct(doc()),
        indent: outline ? 23 : 16,
        vertical: outline || (compact && stage.clientWidth < 700),
        w0: stage.clientWidth,
        h0: stage.clientHeight,
        stage,
        graph,
        x: last?.x || 0,
        y: last?.y || 0,
        z: last?.z || 1,
      });
      if (!m.arr.some((a) => a.id === selected)) selected = viewRoot();
      const deep = m.arr.some((a) => a.depth >= 3),
        short = stage.clientWidth < 1000;
      graph.classList.toggle('outline', outline);
      graph.classList.toggle('org', !m.vertical && doc().flow === 'down');
      graph.classList.toggle('tight', tiny);
      graph.classList.toggle('vertical', m.vertical);
      const frag = document.createDocumentFragment(),
        lines = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      lines.id = 'edges';
      frag.append(lines);
      for (const a of m.arr) {
        const { n, depth } = a,
          el = (a.el = document.createElement('div')),
          rich = n.sub || n.over || n.meta || n.foot;
        const root = !depth,
          top = depth === 1 && rich;
        const limit = root
          ? n.title.length > 18
            ? 330
            : 229
          : top
            ? 277
            : depth === 2 && !deep
              ? Math.min(550, Math.max(330, stage.clientWidth - 681))
              : depth >= 3
                ? 350
                : 352;
        el.className =
          'node ' + (root ? 'origin' : top ? 'major' : 'plain') + (a.id === selected ? ' selected' : '');
        el.dataset.id = a.id;
        el.dataset.do = 'pick:' + a.id;
        el.tabIndex = a.id === selected ? 0 : -1;
        if (n.done) el.classList.add('done');
        for (let k = n.parent; k; k = node(k).parent)
          if (node(k).done) {
            el.classList.add('muted');
            break;
          }
        el.setAttribute('role', 'button');
        el.setAttribute('aria-label', n.title);
        if (a.more) el.setAttribute('aria-expanded', String(!n.fold));
        el.style.setProperty('--color', paint[a.color]);
        el.style.maxWidth = (short ? Math.min(limit, depth === 1 ? 249 : 325) : limit) + 'px';
        if (root || top || (depth === 2 && !deep && n.tags.length) || depth >= 3)
          el.style.width = limit + 'px';
        if (root && n.color != null)
          el.style.setProperty('--navy', 'color-mix(in srgb,' + paint[n.color] + ' 71%, #122338)');
        if (m.vertical) {
          const width = Math.max(
            122,
            Math.min(outline ? 890 : 700, stage.clientWidth - 44) - Math.min(depth, 8) * m.indent,
          );
          el.style.width = el.style.maxWidth = width + 'px';
        }
        el.innerHTML = markup(a);
        frag.append(el);
      }
      graph.replaceChildren(frag);
      positionTree(m);
      connect();
      controls();
      if (intent === 'hold' && last) apply();
      else frame(spot, !!last);
      restoreFocus();
    }
    function bounds(arr) {
      let x = Infinity,
        y = Infinity,
        r = -Infinity,
        b = -Infinity;
      for (const n of arr) {
        x = Math.min(x, n.x);
        y = Math.min(y, n.y);
        r = Math.max(r, n.x + n.w);
        b = Math.max(b, n.y + n.h);
      }
      return { x, y, w: r - x, h: b - y };
    }
    function frame(spot = '', animate = true, force = false) {
      const v = model;
      if (!v) return;
      const W = v.stage.clientWidth,
        H = v.stage.clientHeight - (v.w0 < 770 ? 106 : 54) - (scope ? 40 : 0);
      const calc = (b) => Math.min((W - 122) / b.w, (H - 40) / b.h, 1.14);
      let box = bounds(v.arr),
        z = calc(box);
      const selectedNode = v.arr.find((a) => a.id === spot) || v.root;
      if (v.vertical && !force) {
        v.z = 1;
        v.x = Math.max(21, (W - v.root.w) / 2);
        v.y = 20 - selectedNode.y;
        if (!spot && box.h < H - 26) v.y = (H - box.h) / 2;
        v.y = Math.min(20, Math.max(Math.min(20, H - box.h - 16), v.y));
        if (scope) v.y += 40;
        custom = false;
        apply(animate);
        return;
      }
      if (!force && z < (spot ? 0.76 : 0.55)) {
        const near = [selectedNode, ...selectedNode.children];
        let curr = selectedNode;
        while (curr.n.parent) {
          const parent = v.arr.find((n) => n.id === curr.n.parent);
          if (!parent || calc(bounds([parent, ...near])) < 0.81) break;
          near.unshift(parent);
          curr = parent;
        }
        box = bounds(near);
        z = Math.min(1.05, calc(box));
        if (z < 0.75) {
          z = Math.min(1, (W - 40) / selectedNode.w);
          box = bounds([selectedNode]);
          if (near.length > 1 && calc(bounds(near.slice(0, 2))) > 0.74) {
            box = bounds(near.slice(0, 2));
            z = Math.min(1, calc(box));
          }
        }
      }
      v.z = Math.max(0.003, z);
      v.x = (W - box.w * v.z) / 2 - box.x * v.z;
      v.y = (H - box.h * v.z) / 2 - box.y * v.z;
      const content = bounds(v.arr);
      function preventEmpty(offset, start, length, room) {
        const inset = room === W ? 57 : 21,
          lead = inset - start * v.z,
          tail = room - inset - (start + length) * v.z;
        return lead < tail ? (lead + tail) / 2 : clamp(offset, tail, lead);
      }
      v.x = preventEmpty(v.x, content.x, content.w, W);
      v.y = preventEmpty(v.y, content.y, content.h, H);
      if (scope) v.y += 40;
      custom = false;
      apply(animate);
    }
    function apply(anim = false) {
      const v = model;
      v.graph.classList.toggle('motion', anim);
      v.graph.style.transform = `translate3d(${v.x}px,${v.y}px,0) scale(${v.z})`;
      $('#percent').textContent = (v.z < 0.1 ? (v.z * 100).toFixed(1) : Math.round(v.z * 100)) + '%';
    }
    function zoom(scale, x, y, anim = true) {
      const v = model;
      x ??= v.stage.clientWidth / 2;
      y ??= (v.stage.clientHeight - 52) / 2;
      scale = clamp(scale, 0.003, 2.5);
      v.x = x - ((x - v.x) * scale) / v.z;
      v.y = y - ((y - v.y) * scale) / v.z;
      v.z = scale;
      custom = true;
      apply(anim);
    }
    function center(id) {
      const v = model,
        n = v.arr.find((a) => a.id === id) || v.root;
      v.z = Math.min(1.1, (v.stage.clientWidth - 44) / n.w);
      v.x = v.stage.clientWidth / 2 - (n.x + n.w / 2) * v.z;
      v.y = (v.stage.clientHeight - 55) / 2 - (n.y + n.h / 2) * v.z;
      custom = true;
      apply(true);
    }

    function select(id, scroll = false) {
      if (!lookup(id)) return;
      selected = id;
      showTools = true;
      model.arr.forEach((a) => {
        const hit = a.id === selected;
        a.el.classList.toggle('selected', hit);
        a.el.tabIndex = hit ? 0 : -1;
      });
      controls();
      restoreFocus();
      if (scroll) ensure(id, true);
    }
    function insertAt(n, relative, after) {
      const array = all().filter((t) => t.id !== n.id),
        i = array.findIndex((t) => t.id === relative);
      array.splice(i < 0 ? array.length : i + Number(after), 0, n);
      doc().nodes = Object.fromEntries(array.map((t) => [t.id, t]));
    }
    function insert(kind) {
      const base = selected,
        old = node(base);
      if (kind !== 'child' && base === viewRoot()) {
        if (kind === 'parent') return toast('中心节点没有上级');
        kind = 'child';
      }
      const prev = clone(doc()),
        n = { id: uid(), parent: kind === 'child' ? base : old.parent, title: '', tags: [] };
      node(n.parent).fold = false;
      insertAt(n, kind === 'child' ? '' : base, kind === 'sibling');
      if (kind === 'parent') {
        old.parent = n.id;
        n.color = old.color;
      }
      refresh(n.id, base);
      write('title', '', { prev, base });
    }
    function write(field = 'title', first = null, transaction) {
      const a = lookup(selected),
        n = a.n;
      if (editing) return;
      if (hand) {
        hand = false;
        model.stage.classList.remove('pan');
      }
      if (model.z < 0.68 || model.z > 1.65) center(selected);
      const text = document.createElement('textarea');
      text.id = 'writing';
      text.rows = 1;
      text.maxLength = 5000;
      text.spellcheck = false;
      text.setAttribute('aria-label', field === 'title' ? '节点文字' : '节点描述');
      text.value = first ?? n[field] ?? '';
      text.placeholder = field === 'title' ? '输入节点文字' : '输入描述';
      editing = { text, field, transaction, id: selected };
      let box = a.el.querySelector(field === 'title' ? '.front>b' : 'p');
      if (!box) {
        box = document.createElement('p');
        a.el.querySelector('.front').after(box);
      }
      a.el.classList.add('typing');
      box.replaceChildren(text);
      if (!model.vertical) a.el.style.width = Math.max(a.w, 212) + 'px';
      function grow() {
        if (!editing) return;
        const x = a.x,
          y = a.y;
        text.style.height = '1px';
        text.style.height = Math.min(240, text.scrollHeight + 2) + 'px';
        positionTree(model);
        connect();
        model.x += (x - a.x) * model.z;
        model.y += (y - a.y) * model.z;
        ensure(selected);
      }
      text.oninput = grow;
      text.onclick = (ev) => ev.stopPropagation();
      text.ondblclick = (ev) => ev.stopPropagation();
      controls();
      grow();
      text.focus({ preventScroll: true });
      if (first === null) text.select();
      else text.setSelectionRange(text.value.length, text.value.length);
    }
    function finish(cancel = false) {
      if (!editing) return;
      const { text, id, field, transaction: t } = editing,
        value = text.value.trim();
      editing = null;
      if (t) {
        const next = doc();
        items[active] = t.prev;
        if (!cancel && value) {
          next.nodes[id].title = value;
          saveEdit(() => (items[active] = next));
        } else selected = t.base;
      } else if (!cancel && (value || field !== 'title') && value !== (node(id)[field] || ''))
        saveEdit(() => (node(id)[field] = value));
      refresh(selected);
    }
    function relocate(id, to, where = 'inside') {
      if (id === viewRoot() || !to || family(id).has(to)) return;
      const target = node(to),
        parent = where === 'inside' ? to : target.parent;
      if (!parent || (where !== 'inside' && to === viewRoot())) return;
      saveEdit(() => {
        const n = node(id);
        n.parent = parent;
        delete n.dx;
        delete n.dy;
        insertAt(n, where === 'inside' ? '' : to, where === 'after');
        node(parent).fold = false;
      });
      refresh(id);
    }
    function adjacent(id, step) {
      const list = children(node(id).parent);
      return list[list.findIndex((a) => a.id === id) + step]?.id;
    }
    function indent(out) {
      const id = selected,
        p = node(id).parent;
      if (id === viewRoot()) return;
      if (out) {
        if (p !== viewRoot()) relocate(id, p, 'after');
        return;
      }
      const above = adjacent(id, -1);
      if (above) relocate(id, above);
    }
    function navigate(key) {
      const a = lookup(selected),
        dir = key.slice(5),
        v = model,
        root = a === v.root;
      let id = '';
      const step = dir === 'Up' || dir === 'Left' ? -1 : 1;
      const down = !v.vertical && doc().flow === 'down',
        left = a.el.classList.contains('flipped');
      const forward = down ? 'Down' : left ? 'Left' : 'Right',
        back = down ? 'Up' : left ? 'Right' : 'Left';
      if (v.vertical && ['Up', 'Down'].includes(dir)) id = v.arr[v.arr.indexOf(a) + step]?.id;
      else if (root && doc().flow === 'both' && !v.vertical && ['Left', 'Right'].includes(dir)) {
        if (a.n.fold) toggle(selected);
        id = lookup(selected).children[dir === 'Left' ? 1 : 0]?.id;
      } else if (dir === forward) {
        if (a.n.fold) toggle(selected);
        id = lookup(selected).children[0]?.id;
      } else if (dir === back) {
        if (!root) id = a.n.parent;
      } else if (!root) {
        const axis = down ? 'x' : 'y',
          list = v.arr
            .filter((b) => b.depth === a.depth && b.el.classList.contains('flipped') === left)
            .sort((a, b) => a[axis] - b[axis]);
        id = list[list.indexOf(a) + step]?.id;
      }
      if (id) select(id, true);
    }
    function remove(id) {
      if (id === viewRoot()) return toast('中心节点需要保留');
      const ids = family(id),
        next = adjacent(id, 1) || adjacent(id, -1) || node(id).parent;
      saveEdit(() => ids.forEach((k) => delete doc().nodes[k]));
      refresh(next, next);
    }
    function capture() {
      const nodes = [],
        lines = [];
      function walk(n, depth) {
        nodes.push(clone(n));
        lines.push('\t'.repeat(depth) + n.title.replace(/\r?\n/g, ' '));
        children(n.id).forEach((c) => walk(c, depth + 1));
      }
      walk(node(selected), 0);
      return { nodes, text: lines.join('\n') };
    }
    function copy(cut, ev) {
      if (cut && selected === viewRoot()) return toast('无法剪切中心节点');
      clipboard = capture();
      if (ev) {
        ev.clipboardData.setData('text/plain', clipboard.text);
        ev.preventDefault();
      } else navigator.clipboard?.writeText(clipboard.text).catch(() => toast('已复制到画布剪贴板'));
      if (cut) remove(selected);
    }
    function parseOutline(text) {
      const nodes = [],
        stack = [];
      for (const row of text.split(/\r?\n/)) {
        const value = row.trim();
        if (!value) continue;
        if (value.length > 5000) {
          toast('单个节点不能超过 5000 个字符');
          return [];
        }
        const indent = row.match(/^\s*/)[0].replaceAll('\t', '  ').length;
        while (stack.length && stack.at(-1).indent >= indent) stack.pop();
        const n = { id: uid(), parent: stack.at(-1)?.id || '', title: value, tags: [] };
        if (nodes.length >= 1000 || stack.length > 60) {
          toast('请分批粘贴，单次最多 1,000 个节点或 60 层');
          return [];
        }
        stack.push({ id: n.id, indent });
        nodes.push(n);
      }
      return nodes;
    }
    function paste(nodes, duplicate = false) {
      if (!nodes?.length) return toast('请先复制分支，或用 ' + mod + 'V 粘贴文本');
      const base = selected,
        ids = new Map(nodes.map((n) => [n.id, uid()]));
      saveEdit(() => {
        if (!duplicate) node(base).fold = false;
        for (const n of nodes) {
          const t = clone(n);
          t.id = ids.get(n.id);
          t.parent = ids.get(n.parent) || (duplicate ? node(base).parent : base);
          delete t.dx;
          delete t.dy;
          if (duplicate && n === nodes[0]) {
            t.title = t.title.slice(0, 4996) + ' 副本';
            insertAt(t, base, true);
          } else doc().nodes[t.id] = t;
        }
      });
      refresh(ids.get(nodes[0].id), base);
    }
    for (const type of ['copy', 'cut', 'paste'])
      root.addEventListener(type, (ev) => {
        if (!canvas.open || dlg.open || editing || !ev.clipboardData) return;
        if (type !== 'paste') {
          copy(type === 'cut', ev);
          return;
        }
        ev.preventDefault();
        const img = ev.clipboardData.files[0];
        if (img?.type.startsWith('image/')) return attach(img);
        const text = ev.clipboardData.getData('text/plain').replace(/\r\n/g, '\n');
        if (text) paste(text === clipboard?.text ? clipboard.nodes : parseOutline(text));
      });
    function focus(id) {
      if (node(id).fold) {
        node(id).fold = false;
        save();
      }
      scope = id === doc().root ? '' : id;
      selected = id;
      showTools = true;
      paintTree(id);
      restoreFocus();
    }
    function changeNode(patch, id = selected) {
      saveEdit(() => Object.assign(node(id), patch));
      refresh(id);
    }
    function formatMenu(at) {
      const n = node(selected);
      const cmd = (k, l, t) => btn('fmt:' + k, l, n[k] ? 'on' : '', t);
      pop(
        '',
        `<div class="format"><div class="flex">${cmd('bold', '<b>B</b>', '加粗')}${cmd('italic', '<i>I</i>', '斜体')}${cmd('underline', '<u>U</u>', '下划线')}</div><h3>字号</h3><div class="flex fontSize">${[
          ['', '自动'],
          [13, '小'],
          [16, '中'],
          [20, '大'],
        ]
          .map(([v, t]) => btn('fontSize:' + v, t, (n.fontSize || '') === v ? 'on' : ''))
          .join(
            '',
          )}</div><h3>文字颜色</h3><div class="flex txtColor">${['', ...paint.slice(0, 5)].map((v, i) => btn('ink:' + v, '<i style="background:' + v + '">' + (i ? '' : ic('x', 13)) + '</i>', (n.ink || '') === v ? 'on' : '', ['自动', '蓝', '青', '橙', '紫', '粉'][i])).join('')}</div><h3>文字高亮</h3><div class="flex">${['', '#ffe495', '#b9e9d4', '#bfdfff', '#dbc9fe', '#ffc8d2'].map((v, i) => btn('highlight:' + v, '<i style="background:' + v + '">' + (i ? '' : ic('x', 14)) + '</i>', (n.highlight || '') === v ? 'on' : '', ['无', '黄', '绿', '蓝', '紫', '粉'][i])).join('')}</div></div>`,
        '',
        'pop',
        at,
      );
    }
    function comments() {
      const n = node(selected);
      pop(
        '节点评论',
        '<h3>' +
          e(n.title) +
          '</h3>' +
          ((n.comments || [])
            .map(
              (c, i) =>
                '<div class="thread"><p>' +
                e(c) +
                '</p>' +
                ib('uncomment:' + i, 'trash', '删除评论', 14) +
                '</div>',
            )
            .join('') || '<p class="intro">评论与画布一起保存。</p>') +
          '<label>添加评论<textarea id="comment" data-focus rows="3" maxlength="2000"></textarea></label>',
        btn('close', '关闭', 'minor') + btn('comment', '添加', 'solid'),
        '',
      );
    }
    let photoBuffer = null;
    function photo() {
      const n = node(selected);
      if (n.photo) {
        pop(
          '节点图片',
          '<img class="bigPicture" alt="节点图片" src="' + e(n.photo.url) + '">',
          btn('noImage', '删除', 'link danger') +
            btn('cutImage', '剪切', 'minor') +
            btn('copyImage', '复制', 'minor') +
            btn('upload', '替换图片', 'solid'),
          'picture',
        );
      } else if (photoBuffer)
        pop(
          '插入图片',
          btn('upload', '从设备选择', 'minor') + btn('pasteImage', '粘贴已复制的图片', 'solid'),
          '',
          '',
        );
      else upload();
    }
    function upload() {
      const file = document.createElement('input');
      file.type = 'file';
      file.accept = 'image/png,image/jpeg,image/gif';
      file.onchange = () => {
        if (file.files[0]) attach(file.files[0]);
      };
      file.click();
    }
    async function attach(file) {
      const target = selected,
        map = active;
      if (!['image/png', 'image/jpeg', 'image/gif'].includes(file.type) || file.size > 1048576)
        return toast('请选择 1 MB 以内的 JPG、PNG 或 GIF 图片');
      try {
        const img = new Image(),
          r = new FileReader();
        img.src = await new Promise((resolve, reject) => {
          r.onload = () => resolve(r.result);
          r.onerror = reject;
          r.readAsDataURL(file);
        });
        await img.decode();
        if (active !== map || !model || !node(target) || editing) return;
        const ratio = img.naturalWidth / img.naturalHeight;
        if (!Number.isFinite(ratio) || ratio < 0.1) return toast('图片尺寸不合适');
        changeNode({ photo: { url: img.src, width: Math.min(220, Math.round(280 * ratio)), ratio } }, target);
      } catch {
        toast('图片读取失败，请换一张试试');
      }
    }

    function toggle(id) {
      select(id);
      const a = node(id);
      if (!children(id).length) return;
      a.fold = !a.fold;
      save();
      paintTree(id);
    }
    function level(more) {
      const nodes = model.arr.filter((v) => v.more && (more ? v.n.fold : !v.n.fold));
      if (!nodes.length) return;
      const depth = (more ? Math.min : Math.max)(...nodes.map((v) => v.depth));
      nodes.filter((v) => v.depth === depth).forEach((v) => (v.n.fold = !more));
      save();
      paintTree(selected);
    }
    function locate(id) {
      if (scope && !family(scope).has(id)) scope = '';
      showTools = true;
      for (let p = node(id).parent; p; p = node(p).parent) node(p).fold = false;
      selected = id;
      save();
      paintTree(id);
      center(id);
    }
    function find(here) {
      findDialog(here ? '查找节点' : '搜索画布与节点', (s) => {
        const list = [];
        for (const d of here ? [doc()] : Object.values(items)) {
          if (!here && matchText([d.name], s)) list.push(['open:' + d.id, '画布', d.name]);
          if (here || s)
            for (const n of Object.values(d.nodes)) {
              if (matchText(fields(n), s))
                list.push([
                  here ? 'locate:' + n.id : 'open:' + d.id + ':' + n.id,
                  d.name + (n.tags.length ? '  /  ' + n.tags.join('  ') : ''),
                  n.title,
                ]);
            }
        }
        return list;
      });
    }
    function family(id) {
      const byParent = new Map();
      for (const n of all()) {
        if (!byParent.has(n.parent)) byParent.set(n.parent, []);
        byParent.get(n.parent).push(n.id);
      }
      const set = new Set([id]);
      for (const k of set) for (const c of byParent.get(k) || []) set.add(c);
      return set;
    }
    function edit(id, parent) {
      const n = node(id) || { title: '', tags: [], parent },
        isRoot = id === doc().root;
      const label = (name, field, max = 140) =>
        `<label>${name}<input id="${field}" maxlength="${max}" value="${e(n[field])}"></label>`;
      const styles = [
        ['', '无图标'],
        ['layers', '图层'],
        ['shield', '盾牌'],
        ['db', '数据'],
        ['target', '目标'],
        ['light', '灵感'],
        ['book-open', '阅读'],
        ['flag', '旗帜'],
        ['star', '星标'],
        ['cal', '日期'],
        ['check', '完成'],
      ];
      const palettes = ['蓝', '青', '橙', '紫', '粉', '灰蓝'];
      const fields = `<label>主题文字<textarea data-focus id="title" rows="2" maxlength="5000">${e(n.title)}</textarea></label>
 <label>说明<textarea id="sub" rows="2" maxlength="5000">${e(n.sub)}</textarea></label>
 <label>标签<input id="tags" placeholder="用逗号分隔多个标签" value="${e(n.tags.join('，'))}" maxlength="500"></label>
 <div class="two">${label('上方小标题', 'over')}${label('右侧文字', 'meta')}</div>
 ${label('底部文字', 'foot', 500)}
 <div class="two"><label>图标<select id="sym">${styles.map(([v, s]) => `<option value="${v}" ${n.icon === v ? 'selected' : ''}>${s}</option>`).join('')}</select></label>
 <label>${isRoot ? '中心主题颜色' : '分支颜色'}<select id="tone"><option value="">${isRoot ? '深蓝' : '自动'}</option>${palettes.map((s, i) => '<option value="' + i + '" ' + (n.color === i ? 'selected' : '') + '>' + s + '</option>').join('')}</select></label></div>
 <label>备注<textarea id="remark" rows="2" maxlength="6000" placeholder="仅在编辑时显示">${e(n.note)}</textarea></label>`;
      pop(
        id ? '编辑节点' : parent === selected ? '添加子主题' : '添加同级主题',
        fields,
        (id && id !== viewRoot() ? btn('remove:' + id, ic('trash', 15) + '删除', 'link danger') : '') +
          fill +
          btn('close', '取消', 'minor') +
          btn('put:' + (id || '') + ':' + (n.parent || ''), '保存', 'solid'),
      );
      $('#title').select();
    }
    function put(id, parent) {
      const val = (id) => $('#' + id).value.trim(),
        title = val('title');
      if (!title) {
        $('#title').focus();
        return;
      }
      const next = {
        ...node(id),
        id: id || uid(),
        parent,
        title,
        sub: val('sub'),
        tags: val('tags')
          .split(/[,，\n]/)
          .map((t) => t.trim())
          .filter(Boolean),
        over: val('over'),
        meta: val('meta'),
        foot: val('foot'),
        note: val('remark'),
        icon: val('sym'),
        color: val('tone') === '' ? undefined : +val('tone'),
      };
      close();
      saveEdit(() => {
        doc().nodes[next.id] = next;
        if (parent) node(parent).fold = false;
      });
      selected = next.id;
      paintTree(selected);
      model.arr.find((a) => a.id === selected)?.el.focus({ preventScroll: true });
    }

    function move() {
      const exclude = family(selected);
      const candidates = all().filter((n) => !exclude.has(n.id) && n.id !== node(selected).parent);
      if (!candidates.length) {
        toast('暂无其他可用的上级主题');
        return;
      }
      findDialog('移到其他主题下', (s) =>
        candidates
          .filter((n) => matchText(fields(n), s))
          .map((n) => ['reparent:' + n.id, n.parent ? node(n.parent).title : doc().name, n.title]),
      );
    }

    function exportGraph(id) {
      const d = items[id],
        v = construct(d, true),
        nodes = [],
        edges = [],
        ids = new Map(v.arr.map((a) => [a.id, uid()]));
      for (const a of v.arr) {
        const n = a.n;
        a.text = [n.over, n.tags.join(' · '), n.title, n.meta, n.sub, n.foot, n.note]
          .filter(Boolean)
          .join('\n\n');
        a.w = 364;
        a.h = 44 + 26 * a.text.split('\n').reduce((s, p) => s + Math.max(1, Math.ceil(p.length / 18)), 0);
      }
      layout(v, 104, 54);
      for (const a of v.arr)
        nodes.push({
          id: ids.get(a.id),
          type: 'text',
          text: a.text,
          x: Math.round(a.x),
          y: Math.round(a.y),
          width: a.w,
          height: a.h,
          color: paint[a.color],
        });
      for (const [a, b] of v.edges)
        edges.push({
          id: uid(),
          fromNode: ids.get(a.id),
          toNode: ids.get(b.id),
          fromSide: 'right',
          toSide: 'left',
          color: paint[b.color],
        });

      confirmBox(
        '导出 Obsidian 画布',
        '在知识库根目录新建 .canvas 文件，保留文字、颜色和连线。同名文件会自动避让。图片和评论仅留在导图中。',
        '新建文件',
        async () => {
          try {
            const path = await exportMindmap(plugin.app.vault, d.name, { nodes, edges });
            new Notice('已导出 ' + path);
          } catch {
            new Notice('未能导出画布，请检查文件名和知识库权限。');
          }
        },
      );
    }

    function action(a, b, c, el) {
      switch (a) {
        case 'create':
          create(+b || 0);
          break;
        case 'template':
          creating = +b;
          $$('.template').forEach((btn, i) => btn.classList.toggle('act', creating === i));
          break;
        case 'make': {
          const name = $('#canvasName').value.trim() || (creating ? blueprints[creating][0] : '未命名画布');
          close();
          register(make(name, creating));
          break;
        }
        case 'open':
          open(b, c);
          break;
        case 'exit':
          exit();
          break;
        case 'group':
          filter = b;
          library();
          break;
        case 'mode':
          style = b;
          library();
          break;
        case 'fav':
          items[b].star = !items[b].star;
          save();
          library();
          break;
        case 'rename':
          rename(b);
          break;
        case 'renamed': {
          const name = $('#canvasName').value.trim();
          if (!name) return $('#canvasName').focus();
          close();
          history.apply(b, () => {
            const d = items[b];
            if (d.nodes[d.root].title === d.name) d.nodes[d.root].title = name;
            d.name = name;
            d.time = Date.now();
          });
          if (canvas.open) paintTree(selected);
          else library();
          break;
        }
        case 'options':
          actions(b, el);
          break;
        case 'duplicate': {
          const d = clone(items[b]);
          d.id = uid();
          d.name = d.name.slice(0, 96) + ' 副本';
          d.star = false;
          register(d);
          break;
        }
        case 'drop':
          confirmBox(
            '删除画布',
            '确认删除「' + items[b].name + '」及全部节点？删除后无法撤销。',
            '删除',
            () => {
              delete items[b];
              history.forget(b);
              save();
              library();
            },
          );
          break;
        case 'export':
          exportGraph(b);
          break;
        case 'findMaps':
          find(false);
          break;
        case 'findNode':
          find(true);
          break;
        case 'locate':
          locate(b);
          break;
        case 'max':
          full = !full;
          canvas.classList.toggle('max', full);
          controls();
          break;

        case 'help':
          help();
          break;
        case 'bullet':
        case 'pick':
          if (!hand) {
            select(b);
            if (model.vertical) ensure(b, true);
          }
          break;
        case 'child':
        case 'parent':
        case 'sibling':
          hand = false;
          model.stage.classList.remove('pan');
          if (b) select(b);
          insert(a);
          break;
        case 'edit':
          if (b) select(b);
          edit(selected);
          break;
        case 'put':
          put(b, c);
          break;
        case 'remove':
          remove(b || selected);
          break;
        case 'move':
          move();
          break;
        case 'copyTree':
          if (selected !== viewRoot()) paste(capture().nodes, true);
          break;
        case 'copy':
        case 'cut':
          copy(a === 'cut');
          break;
        case 'paste':
          paste(clipboard?.nodes);
          break;
        case 'reparent':
          if (scope && !family(scope).has(b)) scope = '';
          relocate(selected, b);
          locate(selected);
          break;
        case 'nodeOptions':
          menu(el);
          break;
        case 'toggle':
          toggle(b || selected);
          restoreFocus();
          break;
        case 'write':
        case 'describe':
          write(a === 'write' ? 'title' : 'sub');
          break;
        case 'done':
          changeNode({ done: !node(selected).done });
          break;
        case 'fmt':
          changeNode({ [b]: !node(selected)[b] });
          break;
        case 'fontSize':
          changeNode({ fontSize: +b || 0 });
          break;
        case 'ink':
          changeNode({ ink: b });
          break;
        case 'highlight':
          changeNode({ highlight: b });
          break;
        case 'style':
          formatMenu(el);
          break;
        case 'photo':
          if (b) select(b);
          photo();
          break;
        case 'upload':
          upload();
          break;
        case 'cutImage':
        case 'copyImage':
          photoBuffer = node(selected).photo;
          if (a === 'cutImage') changeNode({ photo: null });
          else toast('图片已复制，可在其他节点的图片菜单中粘贴');
          break;
        case 'noImage':
          changeNode({ photo: null });
          break;
        case 'pasteImage':
          changeNode({ photo: clone(photoBuffer) });
          break;
        case 'comments':
          if (b) select(b);
          comments();
          break;
        case 'comment': {
          const value = $('#comment').value.trim();
          if (!value) return $('#comment').focus();
          close();
          changeNode({ comments: [...(node(selected).comments || []), value] });
          break;
        }
        case 'uncomment':
          changeNode({ comments: node(selected).comments.filter((_, i) => i !== +b) });
          comments();
          break;
        case 'linkNode': {
          const url =
            'obsidian://zackie-mindmap?' +
            new URLSearchParams({ vault: plugin.app.vault.getName(), map: active, node: selected });
          if (navigator.clipboard)
            navigator.clipboard
              .writeText(url)
              .then(() => toast('节点链接已复制'))
              .catch(() => linkBox(url));
          else linkBox(url);
          break;
        }

        case 'focus':
          focus(b || (scope === selected ? doc().root : selected));
          break;
        case 'viewMap':
          outline = !outline;
          paintTree(selected);
          restoreFocus();
          break;
        case 'structure':
          structure(el);
          break;
        case 'compact':
          compact = true;
          paintTree(selected);
          break;
        case 'layout':
          if (b === 'flow') compact = false;
          saveEdit(() => (doc()[b] = c));
          paintTree(selected);
          restoreFocus();
          break;
        case 'foldAll':
        case 'expandAll': {
          const ids = family(viewRoot()),
            parents = new Set(all().map((n) => n.parent));
          for (const k of ids) node(k).fold = a === 'foldAll' && k !== viewRoot() && parents.has(k);
          selected = viewRoot();
          save();
          paintTree();
          restoreFocus();
          break;
        }
        case 'arrange':
          saveEdit(() =>
            all().forEach((n) => {
              delete n.dx;
              delete n.dy;
            }),
          );
          paintTree(selected);
          break;
        case 'pan':
          hand = !hand;
          controls();
          $('#stage').classList.toggle('pan', hand);
          break;
        case 'in':
        case 'out':
          level(a === 'in');
          break;
        case 'fit':
          frame('', true, true);
          break;
        case 'center':
          center(viewRoot());
          break;
        case 'minus':
        case 'plus':
        case 'one':
          zoom(a === 'one' ? 1 : model.z * (a === 'plus' ? 1.2 : 1 / 1.2));
          break;
        case 'undo':
        case 'redo':
          if (history.step(active, +(a === 'redo'))) {
            if (!node(scope)) scope = '';
            if (!node(selected) || (scope && !family(scope).has(selected))) selected = viewRoot();
            paintTree(selected);
            restoreFocus();
          }
          break;
      }
    }
    function keydown(ev) {
      const k = ev.key,
        cmd = ev.metaKey || ev.ctrlKey,
        s = ev.shiftKey,
        lower = k.toLowerCase(),
        block = () => ev.preventDefault();
      if (editing) {
        if (ev.keyCode === 229 || ev.isComposing) return;
        if (cmd && s && k === 'Enter') {
          block();
          const t = editing.text;
          t.setRangeText('\n', t.selectionStart, t.selectionEnd, 'end');
          t.oninput();
          return;
        }
        if (k === 'Escape') {
          block();
          finish(true);
        } else if (k === 'Tab' || (k === 'Enter' && !s)) {
          block();
          const wasDescription = editing.field === 'sub';
          finish();
          if (k === 'Tab') {
            if (outline) indent(s);
            else insert(s ? 'parent' : 'child');
          } else if (outline && !cmd && !wasDescription) insert('sibling');
        }
        return;
      }
      if (cmd && (lower === 'k' || (lower === 'f' && canvas.open))) {
        block();
        find(canvas.open);
        return;
      }
      if (!canvas.open) return;
      if (k === 'Escape') {
        block();
        if (hand) action('pan');
        else if (scope) focus(doc().root);
        else if (full) action('max');
        else exit();
        return;
      }
      if ((ev.altKey || ev.metaKey || ev.ctrlKey) && (k === '.' || ev.code === 'Period')) {
        block();
        action('toggle');
        return;
      }
      if (cmd) {
        const op = {
          z: s ? 'redo' : 'undo',
          y: 'redo',
          b: 'fmt:bold',
          i: 'fmt:italic',
          u: 'fmt:underline',
          d: 'copyTree',
          enter: 'done',
          '=': 'plus',
          '+': 'plus',
          '-': 'minus',
          0: 'one',
        }[lower];
        if (op) {
          block();
          action(...op.split(':'));
        }
        return;
      }
      if (ev.altKey) {
        if (['ArrowUp', 'ArrowDown'].includes(k)) {
          block();
          const up = k === 'ArrowUp';
          relocate(selected, adjacent(selected, up ? -1 : 1), up ? 'before' : 'after');
        }
        return;
      }
      if (k.startsWith('Arrow')) {
        block();
        navigate(k);
        return;
      }
      if (k === 'Home' || k === 'End') {
        block();
        select(k === 'Home' ? viewRoot() : model.arr.at(-1).id, true);
        return;
      }
      if (k === 'Tab' && outline) {
        block();
        indent(s);
        return;
      }
      if (ev.target.closest('button')?.matches(':focus-visible') && (k === 'Enter' || k === ' ')) return;
      const op = {
        Tab: s ? 'parent' : 'child',
        Enter: s ? 'describe' : 'sibling',
        Delete: 'remove',
        Backspace: 'remove',
        F2: 'write',
        ' ': 'write',
        '+': 'plus',
        '-': 'minus',
        0: 'fit',
        '?': 'help',
      }[k];
      if (op) {
        block();
        if (!ev.repeat || ['minus', 'plus'].includes(op)) action(op);
        return;
      }
      if (ev.keyCode === 229 || k === 'Process' || k === 'Dead') {
        if (!editing) write('title', '');
        return;
      }
      if (k.length === 1) {
        block();
        write('title', k);
      }
    }
    let points = new Map(),
      drag = null,
      pinch = null,
      suppress = 0;
    function clearDrop() {
      for (const t of $$('.dropTarget,.dragging')) {
        t.classList.remove('dropTarget', 'dragging');
        delete t.dataset.where;
      }
      $('.ghost')?.remove();
      model?.stage.classList.remove('grab');
    }
    canvas.addEventListener('pointerdown', (ev) => {
      if (!model || ev.button) return;
      if (editing) {
        if (ev.target === editing.text) return;
        const op = ev.target.closest('[data-do]')?.dataset.do;
        finish();
        ev.preventDefault();
        ev.stopPropagation();
        if (op) {
          const next = canvas.querySelector('[data-do="' + CSS.escape(op) + '"]');
          if (next && !next.disabled) {
            suppress = performance.now() + 120;
            dispatch(next);
          }
        }
        return;
      }
      if (!ev.target.closest('#stage')) return;
      const grip = ev.target.closest('.grip'),
        a = lookup(ev.target.closest('.node')?.dataset.id);
      if (!grip && ev.target.closest('button:not(.bullet)')) return;
      points.set(ev.pointerId, ev);
      if (points.size === 2) {
        const [p, q] = [...points.values()];
        pinch = { dist: Math.hypot(p.clientX - q.clientX, p.clientY - q.clientY), z: model.z };
        clearDrop();
        drag = null;
        return;
      }
      if (points.size > 2) return;
      drag = {
        id: ev.pointerId,
        x: ev.clientX,
        y: ev.clientY,
        left: model.x,
        top: model.y,
        a: !hand && a && a !== model.root && ev.pointerType !== 'touch' ? a : null,
        grip: grip && a,
        empty: !a,
      };
    });
    canvas.addEventListener('pointermove', (ev) => {
      if (!model || !points.has(ev.pointerId)) return;
      points.set(ev.pointerId, ev);
      if (pinch && points.size === 2) {
        const [p, q] = [...points.values()],
          r = model.stage.getBoundingClientRect();
        zoom(
          (pinch.z * Math.hypot(p.clientX - q.clientX, p.clientY - q.clientY)) / Math.max(1, pinch.dist),
          (p.clientX + q.clientX) / 2 - r.x,
          (p.clientY + q.clientY) / 2 - r.y,
          false,
        );
        return;
      }
      const d = drag;
      if (!d || d.id !== ev.pointerId) return;
      const dx = ev.clientX - d.x,
        dy = ev.clientY - d.y;
      if (!d.moved && Math.abs(dx) + Math.abs(dy) < 6) return;
      if (!d.moved) {
        model.stage.setPointerCapture(ev.pointerId);
        model.stage.classList.add('grab');
        d.moved = true;
        if (d.grip) {
          d.w = d.grip.el.querySelector('.attachment').offsetWidth;
        } else if (d.a) {
          d.branch = family(d.a.id);
          d.a.el.classList.add('dragging');
          d.ghost = document.createElement('div');
          d.ghost.className = 'ghost el';
          d.ghost.textContent = d.a.n.title;
          canvas.append(d.ghost);
        }
      }
      if (d.grip) {
        d.newW = clamp(Math.round(d.w + dx / model.z), 42, Math.min(325, d.grip.el.offsetWidth - 30));
        d.grip.el.querySelector('.attachment').style.width = d.newW + 'px';
        positionTree(model);
        connect();
        return;
      }
      if (d.a) {
        const rec = canvas.getBoundingClientRect();
        d.ghost.style.left = ev.clientX - rec.left + 10 + 'px';
        d.ghost.style.top = ev.clientY - rec.top + 12 + 'px';
        const over = root.elementFromPoint(ev.clientX, ev.clientY)?.closest('.node');
        if (d.target !== over) {
          d.target?.classList.remove('dropTarget');
          d.target = null;
        }
        if (over && !d.branch.has(over.dataset.id)) {
          const b = over.getBoundingClientRect(),
            f =
              doc().flow === 'down' && !model.vertical
                ? (ev.clientX - b.left) / b.width
                : (ev.clientY - b.top) / b.height;
          d.where =
            over.dataset.id === viewRoot() ? 'inside' : f < 0.25 ? 'before' : f > 0.75 ? 'after' : 'inside';
          d.target = over;
          over.dataset.where = d.where;
          over.classList.add('dropTarget');
        }
      } else {
        model.x = d.left + dx;
        model.y = d.top + dy;
        custom = true;
        apply();
      }
    });
    function stop(ev) {
      if (!points.delete(ev.pointerId)) return;
      if (pinch) {
        if (points.size === 0) pinch = null;
        suppress = performance.now() + 280;
      }
      const d = drag;
      drag = null;
      if (!model) return;
      if (!d?.moved) {
        if (d?.empty && showTools) {
          selected = viewRoot();
          showTools = false;
          controls();
          $('.node.selected')?.classList.remove('selected');
          restoreFocus();
        }
        return;
      }
      clearDrop();
      suppress = performance.now() + 70;
      if (ev.type === 'pointercancel') {
        refresh();
        return;
      }
      if (d.grip) {
        changeNode({ photo: { ...d.grip.n.photo, width: d.newW } }, d.grip.id);
        return;
      }
      if (d.a) {
        if (d.target) relocate(d.a.id, d.target.dataset.id, d.where);
        else if (!model.vertical && !['both', 'down'].includes(doc().flow)) {
          saveEdit(() => {
            const n = d.a.n;
            n.dx = (n.dx || 0) + ((ev.clientX - d.x) / model.z) * (doc().flow === 'left' ? -1 : 1);
            n.dy = (n.dy || 0) + (ev.clientY - d.y) / model.z;
          });
          refresh(d.a.id, viewRoot());
        } else select(d.a.id);
      }
    }
    canvas.addEventListener('pointerup', stop);
    canvas.addEventListener('pointercancel', stop);
    canvas.addEventListener('click', (ev) => {
      if (ev.target.closest('#stage') && performance.now() < suppress) {
        ev.preventDefault();
        ev.stopPropagation();
      }
    });
    canvas.addEventListener('contextmenu', (ev) => {
      if (!model || !ev.target.closest('#stage') || ev.target === editing?.text) return;
      ev.preventDefault();
      const a = ev.target.closest('.node'),
        at = { getBoundingClientRect: () => ({ right: ev.clientX + 256, bottom: ev.clientY }) };
      if (editing) finish();
      if (a) {
        select(a.dataset.id);
        menu(at);
      } else
        pop(
          '',
          option('foldAll', 'collapse', '折叠所有节点') +
            option('expandAll', 'unfold', '展开所有节点') +
            option('center', 'target', '定位到中心节点') +
            option('plus', 'plus', '画布放大') +
            option('minus', 'minus', '画布缩小') +
            option('one', 'refresh-cw', '重置缩放') +
            option('fit', 'fit', '适合窗口') +
            option('help', 'help', '快捷键'),
          '',
          'pop',
          at,
        );
    });
    canvas.addEventListener('dblclick', (ev) => {
      const a = ev.target.closest('.node');
      if (a && ev.target.closest('.bullet')) return focus(a.dataset.id);
      if (!editing && a && !hand && !ev.target.closest('button')) {
        select(a.dataset.id);
        write(ev.target.closest('p') ? 'sub' : 'title');
      }
    });

    canvas.addEventListener(
      'wheel',
      (ev) => {
        if (!model || !ev.target.closest('#stage') || editing) return;
        ev.preventDefault();
        const r = model.stage.getBoundingClientRect();
        if (
          ev.ctrlKey ||
          ev.metaKey ||
          (!ev.deltaX && Math.abs(ev.deltaY) > 50 && Number.isInteger(ev.deltaY))
        )
          zoom(
            model.z * Math.exp(-ev.deltaY * (ev.ctrlKey ? 0.007 : 0.0016)),
            ev.clientX - r.x,
            ev.clientY - r.y,
            false,
          );
        else {
          model.x -= ev.deltaX;
          model.y -= ev.deltaY;
          custom = true;
          apply();
        }
      },
      { passive: false },
    );
    canvas.addEventListener('cancel', (ev) => {
      ev.preventDefault();
      if (editing) finish(true);
      else if (scope) focus(doc().root);
      else exit();
    });
    window.addEventListener(
      'pagehide',
      () => {
        if (editing) finish();
      },
      { signal },
    );
    dlg.addEventListener('close', () => {
      if (canvas.open && !dlg.open) restoreFocus();
    });
    let timer;
    const observer = new ResizeObserver(() => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (
          canvas.open &&
          !editing &&
          model &&
          (model.w0 !== model.stage.clientWidth || model.h0 !== model.stage.clientHeight)
        )
          paintTree(selected);
      }, 80);
    });
    observer.observe(canvas);
    function destroy() {
      observer.disconnect();
      clearTimeout(timer);
      clearTimeout(toast.t);
      if (editing) finish();
      if (dlg.open) close();
      if (canvas.open) canvas.close();
      model = null;
      active = '';
    }
    return {
      library,
      action,
      keydown,
      jump,
      destroy,
      invalidate: (id) => history.forget(id),
      sort: (value) => {
        sort = value;
        library();
      },
      exit,
    };
  })();

  function dispatch(el) {
    const [a, b, c] = el.dataset.do.split(':');
    if (dlg.open && !['template', 'comment', 'put', 'make', 'renamed'].includes(a)) close();
    if (a !== 'close') Maps.action(a, b, c, el);
  }
  root.addEventListener('click', (ev) => {
    if (ev.target === dlg || ev.target === canvas) {
      const r = ev.target.getBoundingClientRect();
      if (ev.clientX < r.left || ev.clientX > r.right || ev.clientY < r.top || ev.clientY > r.bottom) {
        if (ev.target === dlg) close();
        else Maps.exit();
      }
      return;
    }
    const el = ev.target.closest('[data-do]');
    if (el && !el.disabled) dispatch(el);
  });
  root.addEventListener('change', (ev) => {
    if (ev.target.id === 'sort') Maps.sort(ev.target.value);
  });
  root.addEventListener('keydown', (ev) => {
    if (!canvas.open && !dlg.open) return;
    ev.stopPropagation();
    if (ev.isComposing) return;
    const k = ev.key,
      cmd = ev.ctrlKey || ev.metaKey;
    if (dlg.open) {
      if (
        k === 'Enter' &&
        (ev.target.tagName === 'INPUT' || cmd || (ev.target.id === 'title' && !ev.shiftKey))
      ) {
        ev.preventDefault();
        if (ev.target.id === 'find') $('#results button')?.click();
        else $('.df .solid')?.click();
      }
      return;
    }
    Maps.keydown(ev);
  });
  function update() {
    if (store.conflict || store.unavailable || store.pending || same(snapshot, store.value)) return;
    // Keep open editors and their undo histories stable until the user returns to the gallery.
    if (dlg.open || canvas.open) return;
    for (const k of Object.keys(items)) {
      if (!same(items[k], store.value.maps[k])) Maps.invalidate(k);
      delete items[k];
    }
    snapshot = store.value;
    Object.assign(items, structuredClone(snapshot.maps));
    Maps.library();
  }
  canvas.addEventListener('close', update);
  dlg.addEventListener('close', update);
  Maps.library();
  return {
    ...Maps,
    update,
    search() {
      if (!dlg.open) Maps.action(canvas.open ? 'findNode' : 'findMaps');
    },
  };
}

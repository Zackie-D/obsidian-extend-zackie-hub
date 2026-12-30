const profileButton = $('#rail .profile-photo');
const initials = profileButton.textContent;
function paintProfile() {
  const src = plugin.get('profileImage', '');
  profileButton.innerHTML =
    (src ? '<img alt="" src="' + src + '">' : esc(initials)) +
    '<i class="photo-edit">' +
    icon('camera') +
    '</i>';
  document.documentElement.style.setProperty('--profile-image', src ? 'url("' + src + '")' : 'none');
  document.documentElement.classList.toggle('has-profile-image', !!src);
}
function changeProfile() {
  const previous = plugin.get('profileImage', '');
  show('个人头像', '<div id="photoRoot"></div>', 'profile-editor');
  editProfilePhoto(window, document, $('#photoRoot'), initials, previous, (url) => {
    if (
      plugin.get('profileImage', '') !== previous ||
      safeProfileImage(url) !== url ||
      !plugin.put('profileImage', url)
    )
      return false;
    paintProfile();
    if (page === 'settings') settings();
    toast(url ? '头像已更新' : '已恢复默认头像');
    return true;
  });
}
// The only image that leaves this editor is a small, re-encoded square.
// Keep the source file and all cropping state out of vault storage.
function editProfilePhoto(win, doc, root, initials, current, finish) {
  root.innerHTML = `<div class="photo-pane"><div class="photo-body">
    <div class="photo-round"><span></span><img class="photo-crop" alt="头像预览" draggable="false" tabindex="0" aria-label="拖动或用方向键调整头像" hidden></div>
    <div class="photo-controls" hidden><span>−</span><input type="range" min="1" max="4" step="0.01" value="1" aria-label="缩放头像"><span>+</span></div>
    <input type="file" accept="image/jpeg,image/png,image/webp,image/avif,image/heic,image/heif" hidden>
    <button type="button" class="photo-pick"></button>
    <p class="photo-note" role="status"></p></div>
    <div class="photo-actions"><button type="button" class="photo-clear">恢复默认</button><button type="button" class="photo-cancel">取消</button><button type="button" class="photo-save" disabled>保存</button></div>
  </div>`;
  const find = (selector) => root.querySelector(selector);
  const crop = find('.photo-crop'),
    canvas = doc.createElement('canvas'),
    size = 320;
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d');
  let frame = 0;
  const file = find('[type=file]'),
    zoom = find('[type=range]'),
    note = find('.photo-note');
  const pick = find('.photo-pick'),
    save = find('.photo-save'),
    clear = find('.photo-clear');
  const initial = find('.photo-round span');
  initial.textContent = initials;
  if (current) initial.style.backgroundImage = 'url("' + current + '")';
  let bitmap = null,
    x = 0,
    y = 0,
    grab = null,
    reset = false;
  const valid = () => crop.isConnected;
  const clamp = (n, max) => Math.max(-max, Math.min(max, n));
  function draw() {
    if (!bitmap) return;
    const scale = (size * Number(zoom.value)) / Math.min(bitmap.width, bitmap.height);
    const w = bitmap.width * scale,
      h = bitmap.height * scale;
    x = clamp(x, (w - size) / 2);
    y = clamp(y, (h - size) / 2);
    // A sandbox without allow-scripts may show only the fallback content of
    // a canvas. Display its pixels in an image, leaving the sandbox intact.
    ctx.clearRect(0, 0, size, size);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bitmap, (size - w) / 2 + x, (size - h) / 2 + y, w, h);
    if (!frame)
      frame = win.requestAnimationFrame(() => {
        frame = 0;
        if (valid() && bitmap) crop.src = canvas.toDataURL();
      });
  }
  function refresh() {
    initial.hidden = !!bitmap;
    crop.hidden = !bitmap;
    find('.photo-controls').hidden = !bitmap;
    save.disabled = !(bitmap || reset);
    const hasImage = bitmap || (current && !reset);
    clear.hidden = !hasImage;
    pick.textContent = hasImage ? '更换图片' : '选择图片';
    note.textContent = bitmap ? '拖动调整位置，滑动调节大小' : '选择本地照片作为头像';
  }
  zoom.oninput = draw;
  crop.onpointerdown = (e) => {
    crop.setPointerCapture(e.pointerId);
    grab = { left: e.clientX, top: e.clientY, x, y };
  };
  crop.onlostpointercapture = () => {
    grab = null;
  };
  crop.onpointermove = (e) => {
    if (!grab || !crop.hasPointerCapture(e.pointerId)) return;
    const ratio = size / crop.clientWidth;
    x = grab.x + (e.clientX - grab.left) * ratio;
    y = grab.y + (e.clientY - grab.top) * ratio;
    draw();
  };
  crop.onkeydown = (e) => {
    const delta = { ArrowLeft: [-5, 0], ArrowRight: [5, 0], ArrowUp: [0, -5], ArrowDown: [0, 5] }[e.key];
    if (!delta) return;
    e.preventDefault();
    x += delta[0];
    y += delta[1];
    draw();
  };
  pick.onclick = () => file.click();
  file.onchange = async () => {
    const image = file.files[0];
    if (!image) return;
    file.value = '';
    if (!/^image\/(jpeg|png|webp|avif|heic|heif)$/i.test(image.type)) {
      note.textContent = '请选择 JPG、PNG 或 WebP 等照片格式';
      return;
    }
    if (image.size > 32 * 1024 * 1024) {
      note.textContent = '请选择不超过 32 MB 的图片';
      return;
    }
    save.disabled = clear.disabled = pick.disabled = true;
    note.textContent = '正在读取图片…';
    try {
      const next = await win.createImageBitmap(image);
      if (!valid()) {
        next.close();
        return;
      }
      bitmap?.close();
      bitmap = next;
      zoom.value = '1';
      x = y = 0;
      reset = false;
      draw();
      refresh();
    } catch {
      refresh();
      note.textContent = '无法读取这张图片，请换一张 JPG、PNG 或 WebP 图片';
    } finally {
      clear.disabled = pick.disabled = false;
    }
  };
  clear.onclick = () => {
    bitmap?.close();
    bitmap = null;
    reset = !!current;
    initial.style.backgroundImage = '';
    refresh();
  };
  const dialog = root.closest('dialog');
  const dispose = () => {
    bitmap?.close();
    bitmap = null;
    dialog.removeEventListener('close', dispose);
  };
  dialog.addEventListener('close', dispose, { once: true });
  find('.photo-cancel').onclick = () => dialog.close();
  save.onclick = () => {
    const encoded = reset ? '' : canvas.toDataURL('image/webp', 0.9);
    if (!reset && (!encoded.startsWith('data:image/') || encoded.length > 640000)) {
      note.textContent = '图片处理失败，请更换图片';
      return;
    }
    if (!finish(encoded)) {
      note.textContent = '头像未保存，请检查存储和同步状态';
      return;
    }
    dialog.close();
  };
  refresh();
  pick.focus({ preventScroll: true });
}
// Task lists share the dashboard's todos, status transitions, editor and timeline.
const taskLists = () => plugin.get('todoLists', initialLists);
const listFor = (t, lists = taskLists()) => lists.find((l) => l.id === t?.listId) || lists[0];
const listMarks = ['inbox', 'users', 'layers', 'folder-kanban', 'book-open'];
const listMark = (m) => `<i class="tl-mark mark-${m}">${icon(listMarks[m])}</i>`;
const taskSnapshot = () => ({ items: plugin.get('personalTodos', []), lists: taskLists() });
let undoTasks,
  selectedList = '',
  listSort = plugin.get('listOrder', 'manual'),
  showTimelineCompleted = false,
  showHomeCompleted = false,
  tlQuick = null;
const expandedTasks = new Set(),
  openCompleted = new Set();
const tlSorts = { manual: '我的顺序', ...taskFieldsByOrder, star: '星标优先' };
function orderLabel(order) {
  const { key, descending, labels } = taskOrder(order);
  return tlSorts[key] + (taskOrders.has(order) ? ' · ' + labels[Number(descending)] : '');
}
function orderMenu(anchor, order, fields) {
  const { key, descending, labels } = taskOrder(order);
  const target = anchor.dataset.tl === 'home-sort' ? ':timeline' : '';
  const options = Object.entries(fields).map(([field, label]) => ['tl:order:' + field + target, label]);
  if (taskOrders.has(order)) {
    labels.forEach((label, i) => {
      const checked = descending === !!i;
      const value = checked ? order : order === key ? key + '-reverse' : key;
      options.push(['tl:direction:' + value + target, label + (checked ? icon('check') : '')]);
    });
  }
  menu(anchor, options, 'tl:order:' + key + target);
}
function listSortButton(home = false) {
  const { key, descending } = taskOrder(listSort);
  const manual = key === 'manual';
  const label = manual ? '排序' : tlSorts[key];
  const glyph = manual || key === 'star' || descending ? 'sort' : 'arrow-up-narrow-wide';
  return tlButton(home ? 'home-sort' : 'sort', '待办排序 · ' + orderLabel(listSort),
    icon(glyph) + '<span>' + label + '</span>' + icon('down'),
    (home ? 'flat time-sort' : 'tl-filter tl-sort') + (manual ? '' : ' is-sorted'), 'aria-haspopup="true"');
}
function setListOrder(order) {
  listSort = order;
  if (!plugin.put('listOrder', order)) toast('排序已应用，暂时无法保存偏好');
}
function completedToggle(doneCount, home = false) {
  if (!doneCount) return '';
  const expanded = home ? showHomeCompleted : showTimelineCompleted;
  return tlButton(
    home ? 'home-completed' : 'timeline-completed',
    (expanded ? '收起' : '显示') + '已完成待办，共 ' + doneCount + ' 项',
    icon(expanded ? 'down' : 'right') + '已完成 ' + doneCount,
    home ? 'flat time-history' : 'tl-history',
    'aria-expanded="' + expanded + '"',
  );
}
function timelineHeading(doneCount) {
  if (!doneCount) return '待办 / 执行人';
  return `<span class="trunc">待办<span class="tl-owner-heading"> / 执行人</span></span>${completedToggle(doneCount)}`;
}
function timelineBadge(t) {
  const progress = subtaskProgress(t);
  if (!progress) return `<span class="tl-rank">${badge(t)}</span>`;
  const { done, total, label } = progress;
  return `<span class="tl-rank">${badge(t)}<span class="tl-count" role="img" aria-label="${label}" title="${label}">${total < 10 ? icon('list-checks') : ''}${done}/${total}</span></span>`;
}
function timelineMeter(progress) {
  if (!progress) return '';
  const { done, total } = progress;
  // Dense checklists use a continuous fill. The sticky column always shows the exact count.
  return `<span aria-hidden="true" class="tl-meter${total > 1 && total <= 12 ? ' segmented' : ''}" style="--parts:${total};--filled:${(done / total) * 100}%"></span>`;
}
const tlButton = (action, label, body, cls = '', attrs = '') =>
  `<button type="button" class="${cls}" data-tl="${action}" aria-label="${esc(label)}" title="${esc(label)}" ${attrs}>${body}</button>`;
function rememberTasks(before) {
  undoTasks = { before, after: taskSnapshot() };
}
function undoTaskChange() {
  const snapshot = undoTasks;
  undoTasks = null;
  if (!snapshot || !same(snapshot.after, taskSnapshot())) return toast('待办已更新，无法撤销上次操作');
  if (saveTodos(snapshot.before.items, snapshot.before.lists)) {
    undoTasks = null;
    renderTodos();
    toast('已撤销');
  }
}
function taskNotice(message) {
  toast(message);
  if (page !== 'projects' || !undoTasks) return;
  const out = $('#toast');
  out.insertAdjacentHTML('beforeend', tlButton('undo', '撤销上次操作', '撤销'));
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (out.textContent = ''), 4200);
}
function patchTask(id, mutate, message) {
  const items = readTodos(),
    t = items.find((x) => x.id === id);
  if (!t) return;
  mutate(t);
  if (saveTodos(items)) {
    overview(true);
    taskNotice(message);
  }
}
function subRow(s = {}) {
  return `<div class="tl-sub-input"><input aria-label="完成子任务" type="checkbox" ${s.done ? 'checked' : ''}><input type="text" aria-label="子任务名称" placeholder="输入子任务" maxlength="300" value="${esc(s.name || '')}">${tlButton('drop-sub', '移除子任务', icon('x'))}</div>`;
}
function taskStar(t) {
  const active = t ? t.starred : page === 'projects' && mode === 'star';
  return `<label class="tl-check" title="加星标"><input type="checkbox" aria-label="加星标" id="tl-star" ${active ? 'checked' : ''}>${icon('star')}</label>`;
}
function taskListField(t, listId) {
  const lists = taskLists(),
    chosen = listFor(t || { listId }, lists).id;
  return `<label>所在清单<select id="tl-list">${lists.map((l) => `<option value="${l.id}" ${chosen === l.id ? 'selected' : ''}>${esc(l.name)}</option>`).join('')}</select></label>`;
}
function subtaskFields(t) {
  return `<div class="full"><div id="tl-subs">${(t?.subtasks || []).map(subRow).join('')}</div>${tlButton('add-sub', '添加子任务', icon('plus') + '添加子任务', 'tl-link')}</div>`;
}
function readTaskExtra() {
  return {
    listId: $('#tl-list').value,
    starred: $('#tl-star').checked,
    subtasks: $$('.tl-sub-input')
      .map((row) => ({
        name: row.querySelector('[type=text]').value.trim(),
        done: row.querySelector('[type=checkbox]').checked,
      }))
      .filter((s) => s.name),
  };
}
function listDialog(id = '', remove = false) {
  const lists = taskLists(),
    list = lists.find((l) => l.id === id);
  if (id && !list) return;
  if (remove && lists.length === 1) return toast('请至少保留一份清单');
  let mark = list?.mark ?? lists.length % listMarks.length;
  const other = lists.filter((l) => l.id !== id);
  const count = readTodos().filter((t) => listFor(t, lists).id === id).length;
  const fields = remove
    ? `<p>删除「${esc(list.name)}」后，${count ? '其中的 ' + count + ' 项待办将移入所选清单。' : '其他清单保持不变。'}</p>
 <label ${count ? '' : 'hidden'}>移入清单<select id="tl-move">${other.map((l) => `<option value="${l.id}">${esc(l.name)}</option>`).join('')}</select></label>`
    : `<label>清单名称<input id="tl-name" placeholder="输入清单名称" maxlength="50" value="${esc(list?.name || '')}"></label>
 <div class="tl-marks">${['收件箱', '团队', '项目', '文件夹', '阅读'].map((n, i) => `<button aria-label="${n}" data-mark="${i}" aria-pressed="${mark === i}">${listMark(i)}</button>`).join('')}</div>`;
  show(
    remove ? '删除清单' : id ? '编辑清单' : '新建清单',
    `<div class="tl-fields">${fields}</div>
 <footer><small id="tl-error" role="status"></small><button data-action="close" class="tool">取消</button><button id="tl-confirm" class="tool solid-cta">${remove ? '删除清单' : id ? '保存' : '创建'}</button></footer>`,
    'tl-dialog',
  );
  const input = $('#tl-name'),
    confirm = $('#tl-confirm');
  const error = (message) => {
    $('#tl-error').textContent = message;
    input?.focus();
  };
  for (const b of $$('.tl-marks button'))
    b.onclick = () => {
      mark = +b.dataset.mark;
      $$('.tl-marks button').forEach((el) => el.setAttribute('aria-pressed', String(b === el)));
    };
  confirm.onclick = () => {
    if (!same(lists, taskLists())) return error('清单已在其他位置修改，请重新打开');
    let next = lists.slice(),
      items = readTodos(),
      target = id;
    if (remove) {
      target = $('#tl-move').value;
      items.forEach((t) => {
        if (listFor(t, lists).id === id) t.listId = target;
      });
      next = other;
    } else {
      const name = input.value.trim();
      if (!name) return error('请输入清单名称');
      if (other.some((l) => l.name === name)) return error('清单名称已存在');
      if (id) next = lists.map((l) => (l.id === id ? { id, name, mark } : l));
      else {
        target =
          'list-' +
          Array.from(host.crypto.getRandomValues(new Uint32Array(3)), (n) => n.toString(16)).join('-');
        next.push({ id: target, name, mark });
      }
    }
    if (!saveTodos(items, next)) return error('未能保存，请检查同步状态');
    modal.close();
    mode = 'list';
    tlQuick = null;
    selectedList = target;
    overview(true);
    focusList(target);
    taskNotice(remove ? '清单已删除' : id ? '清单已更新' : '已创建清单');
  };
  if (input) {
    input.onkeydown = (e) => {
      if (!e.isComposing && e.key === 'Enter') {
        e.preventDefault();
        confirm.click();
      }
    };
    input.focus();
    input.select();
  }
}
function listFilters() {
  const choices = (map, current) =>
    Object.entries(map)
      .map(([k, n]) => `<option value="${esc(k)}" ${current === k ? 'selected' : ''}>${esc(n)}</option>`)
      .join('');
  show(
    '筛选待办',
    `<div class="todo-editor">
 <label>执行人<select id="tl-owner">${choices(Object.fromEntries([['', '全部执行人'], ...ownersOf(readTodos()).map((n) => [n, n])]), ownerFilter)}</select></label>
 <label>优先级<select id="tl-priority">${choices({ all: '全部优先级', P0: 'P0', P1: 'P1', P2: 'P2' }, overviewP)}</select></label>
 <label class="full">跟进状态<select id="tl-status">${choices(states, scope)}</select></label></div>
 <footer>${tlButton('reset', '重置筛选', '重置', 'tl-link')}<span class="spacer"></span><button data-action="close" class="tool">取消</button><button class="tool solid-cta" id="tl-apply">应用</button></footer>`,
    'tl-dialog',
  );
  $('#tl-apply').onclick = () => {
    ownerFilter = $('#tl-owner').value;
    overviewP = $('#tl-priority').value;
    scope = $('#tl-status').value;
    if (scope !== 'all') showTimelineCompleted = false;
    modal.close();
    overview();
  };
}
function listTask(t) {
  const kids = t.subtasks || [],
    progress = subtaskProgress(t),
    expanded = expandedTasks.has(t.id);
  const stamp = t.done ? (doneOn(t) ? dateLabel(doneOn(t)) + ' 完成' : '已完成') : dueLabel(t);
  const dateStyle = isLate(t) ? 'late' : matches(t, 'today') ? 'today' : '';
  const info = `<button class="tl-date ${dateStyle}" data-edit="${t.id}" data-field="todoDue" title="${t.due || '设置日期'}">${icon(t.done ? 'calendar-check' : 'calendar-days')}${stamp}</button>
 <label class="tl-priority ${t.priority}">${icon('flag')}${t.priority}<select aria-label="优先级" data-levelid="${t.id}">${priorityOptions(t.priority)}</select></label>
 <button class="tl-owner" data-edit="${t.id}" data-field="todoOwner" title="执行人 · ${esc(t.assignee)}"><i class="${t.assignee === defaultOwner ? 'tl-self' : ''}">${esc(Array.from(t.assignee)[0])}</i><span class="trunc">${esc(t.assignee)}</span></button>`;
  const children = kids.length
    ? tlButton(
        'expand:' + t.id,
        expanded ? '收起子任务' : '展开子任务',
        icon(expanded ? 'down' : 'right') +
          '子任务 ' +
          progress.done + ' / ' + progress.total,
        'tl-fold',
        'aria-expanded="' + expanded + '"',
      ) +
      (expanded
        ? `<div class="tl-kids">${kids.map((s, i) => `<div>${tlButton('sub:' + t.id + ':' + i, (s.done ? '恢复' : '完成') + s.name, icon(s.done ? 'circle-check' : 'circle'), '', 'aria-pressed="' + s.done + '"')}<button data-edit="${t.id}" class="trunc">${esc(s.name)}</button></div>`).join('')}</div>`
        : '')
    : '';
  return `<article class="tl-task" data-task-id="${t.id}" draggable="false">
 ${todoCheck(t)}
 <div class="tl-body">
 <button class="tl-title" data-edit="${t.id}" title="${esc(t.name + ' · ' + states[t.status])}"><strong>${esc(t.name)}</strong>${!t.done && t.note ? '<small>' + esc(t.note) + '</small>' : ''}</button>
 <div class="tl-meta">${info}</div>${children}</div>
 ${tlButton('star:' + t.id, t.starred ? '取消星标' : '加星标', icon('star'), 'tl-star', 'aria-pressed="' + !!t.starred + '"')}</article>`;
}
function listColumn(l, tasks) {
  const done = tasks.filter((t) => t.done),
    open = tasks.filter((t) => !t.done);
  const expanded = scope === 'done' || openCompleted.has(l.id);
  const quick = tlQuick?.id === l.id;
  const add = tlButton('quick:' + l.id, '添加待办到' + l.name, icon('plus') + (mobile ? '' : '添加待办'), 'tl-add');
  return `<section class="tl-list" data-list="${l.id}" aria-label="${esc(l.name)}">
 <div class="tl-head">${listMark(l.mark)}<h2 class="trunc" title="${esc(l.name)}">${esc(l.name)}</h2><span>${open.length}</span>
 ${mobile && !quick ? add : ''}${tlButton('menu:' + l.id, '清单选项 · ' + l.name, icon('more'), 'tl-menu')}</div>
 ${quick ? `<div class="tl-new"><input maxlength="300" placeholder="输入待办，回车保存" aria-label="待办标题" value="${esc(tlQuick.text)}">${tlButton('detail:' + l.id, '设置日期和详情', icon('calendar-plus'))}${tlButton('save:' + l.id, '保存待办', icon('check'))}${tlButton('cancel', '取消添加', icon('x'))}</div>` : mobile ? '' : add}
 ${open.map(listTask).join('')}
 ${done.length ? `<div class="tl-done">${scope === 'done' ? '' : tlButton('completed:' + l.id, expanded ? '收起已完成' : '展开已完成', icon(expanded ? 'down' : 'right') + '已完成　' + done.length, 'tl-fold', 'aria-expanded="' + expanded + '"')}${expanded ? done.map(listTask).join('') : ''}</div>` : ''}
 </section>`;
}
function focusList(id) {
  const area = $('#tl-board'),
    card = area?.querySelector('[data-list="' + id + '"]');
  if (!card) return;
  selectedList = id;
  const delta =
    card.getBoundingClientRect().left -
    area.getBoundingClientRect().left -
    parseFloat(window.getComputedStyle(area).paddingLeft);
  area.scrollBy({ left: delta, behavior: reduced.matches ? 'instant' : 'smooth' });
  markList(id);
}
function markList(id) {
  $$('.tl-groups button').forEach((b) => {
    const match = b.dataset.tl === 'group:' + id;
    b.setAttribute('aria-pressed', String(match));
    if (match) b.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  });
}
function overview(keep = false) {
  const prev = $('#tl-board') || $('.overview-scroll'),
    top = keep ? prev?.scrollTop || 0 : 0,
    left = keep ? prev?.scrollLeft || 0 : 0;
  const items = readTodos(),
    lists = taskLists();
  lastTodos = JSON.stringify(items);
  if (!lists.some((l) => l.id === selectedList)) selectedList = lists[0].id;
  if (!ownersOf(items).includes(ownerFilter)) ownerFilter = '';
  const filtered = items.filter((t) => inOverview(t) && (mode !== 'star' || t.starred));
  const visible = orderedTasks(filtered, listSort);
  const byList = new Map(lists.map((l) => [l.id, []]));
  for (const task of visible) byList.get(listFor(task, lists).id).push(task);
  const filters = [
    ownerFilter,
    overviewP !== 'all' ? overviewP : '',
    scope !== 'all' ? states[scope] : '',
  ].filter(Boolean);
  const tabs = [
    ['list', 'grid', '全部清单'],
    ['star', 'star', '已加星标'],
    ['plan', 'chart-no-axes-gantt', '时间线'],
  ];
  const bar = `<div class="tl-bar"><div class="tl-tabs">${tabs.map(([k, i, title]) => `<button data-display="${k}" aria-pressed="${mode === k}">${icon(i)}${title}</button>`).join('')}</div>
 <span class="spacer"></span>${listSortButton()}
 ${tlButton('filter', '筛选待办', icon('filter') + '<span>筛选</span>' + icon('down'), 'tl-filter')}
 ${mode === 'plan' ? `<button class="tl-primary" data-action="compose" aria-label="新增待办">${icon('plus')}<span>新增待办</span></button>` : tlButton('create', '新建清单', icon('plus') + '<span>新建清单</span>', 'tl-primary')}</div>`;
  const chips = filters.length
    ? `<div class="tl-chips">${tlButton('reset', '清除筛选', '<span class="trunc">' + esc(filters.join(' · ')) + '</span>' + icon('x'))}</div>`
    : '';
  const groups = lists.filter((l) => mode !== 'star' || byList.get(l.id).length || l.id === tlQuick?.id);
  const empty = `<div class="nothing">${icon(mode === 'star' ? 'star' : 'list-checks')}<h3>${mode === 'star' ? '暂无已加星标的待办' : '暂无符合条件的待办'}</h3>${filters.length ? tlButton('reset', '清除筛选', '清除筛选', 'tl-link') : tlButton('all', '全部清单', '全部清单', 'tl-link')}</div>`;
  const body =
    mode === 'plan'
      ? `<section class="overview-sheet glass">${visible.length ? planRows(visible) : empty}</section>`
      : groups.length
        ? `<div class="tl-groups">${groups.map((l) => tlButton('group:' + l.id, l.name, esc(l.name), 'trunc')).join('')}</div>
 <div id="tl-board">${groups.map((l) => listColumn(l, byList.get(l.id))).join('')}</div>`
        : empty;
  $('#page').innerHTML = bar + chips + body;
  const area = $('#tl-board') || $('.overview-scroll');
  if (area) {
    area.scrollLeft = left;
    area.scrollTop = top;
  }
  if (!$('#tl-board')) return;
  if (!groups.some((l) => l.id === selectedList)) selectedList = groups[0].id;
  markList(selectedList);
  if (!keep && selectedList !== groups[0].id) focusList(selectedList);
  wireBoard(area);
}

function taskAction(el) {
  const [action, id, sub] = el.dataset.tl.split(':');
  hidePopup();
  switch (action) {
    case 'undo':
      undoTaskChange();
      break;
    case 'create':
      listDialog();
      break;
    case 'menu': {
      const items = [
        ['rename', '编辑清单'],
        ['detail', '新增带详情的待办'],
        ['delete', '删除清单'],
      ];
      menu(
        el,
        items.map(([k, n]) => ['tl:' + k + ':' + id, n]),
      );
      break;
    }
    case 'rename':
      listDialog(id);
      break;
    case 'delete':
      listDialog(id, true);
      break;
    case 'group':
      focusList(id);
      break;
    case 'home-completed':
      showHomeCompleted = !showHomeCompleted;
      timeline(readTodos(), true);
      $('.time-history')?.focus({ preventScroll: true });
      break;
    case 'timeline-completed':
      showTimelineCompleted = !showTimelineCompleted;
      overview(true);
      $('.tl-history')?.focus({ preventScroll: true });
      break;
    case 'completed':
    case 'expand': {
      const set = action === 'expand' ? expandedTasks : openCompleted;
      if (set.has(id)) set.delete(id);
      else set.add(id);
      overview(true);
      break;
    }
    case 'star':
      patchTask(
        id,
        (t) => {
          t.starred = !t.starred;
        },
        el.getAttribute('aria-pressed') === 'true' ? '已取消星标' : '已加星标',
      );
      break;
    case 'sub':
      patchTask(
        id,
        (t) => {
          t.subtasks = (t.subtasks || []).map((s, i) => (i === Number(sub) ? { ...s, done: !s.done } : s));
        },
        '子任务已更新',
      );
      break;
    case 'add-sub':
      $('#tl-subs').insertAdjacentHTML('beforeend', subRow());
      $('#tl-subs .tl-sub-input:last-child [type=text]').focus();
      break;
    case 'drop-sub':
      el.closest('.tl-sub-input').remove();
      break;
    case 'all':
      mode = 'list';
      overview();
      break;
    case 'home-sort':
    case 'sort':
      orderMenu(el, listSort, tlSorts);
      break;
    case 'order':
    case 'direction': {
      const board = page === 'home' && sub !== 'timeline';
      const current = board ? todoOrder : listSort;
      const order = action === 'order' && taskOrder(current).key === id ? current : id;
      if (board) {
        if (!taskOrders.has(order)) return;
        todoOrder = order;
        if (!plugin.put('todoOrder', order)) toast('排序已应用，暂时无法保存偏好');
        renderTodos();
        $('[data-action=sort]').focus({ preventScroll: true });
      } else {
        if (!taskOrders.has(order) && order !== 'manual' && order !== 'star') return;
        setListOrder(order);
        if (page === 'home') {
          timeline(readTodos(), true);
          $('.time-sort').focus({ preventScroll: true });
          break;
        }
        const left = $('.overview-scroll')?.scrollLeft;
        overview();
        if (left) $('.overview-scroll').scrollLeft = left;
        $('.tl-sort').focus({ preventScroll: true });
      }
      break;
    }
    case 'filter':
      listFilters();
      break;
    case 'reset':
      if (modal.open) modal.close();
      ownerFilter = '';
      scope = overviewP = 'all';
      overview();
      break;
    case 'quick': {
      if (tlQuick?.text.trim() && tlQuick.id !== id) return toast('请先保存或取消正在输入的待办');
      tlQuick = { id, text: '' };
      overview(true);
      $('.tl-new input').focus();
      break;
    }
    case 'detail':
      composeTodo(null, id, tlQuick?.id === id ? tlQuick.text : '');
      break;
    case 'cancel':
      tlQuick = null;
      overview(true);
      break;
    case 'save': {
      const title = tlQuick?.text.trim();
      if (!title) {
        $('.tl-new input')?.focus();
        return;
      }
      commitTodo(
        null,
        {
          name: title,
          assignee: ownerFilter || defaultOwner,
          priority: overviewP === 'all' ? 'P1' : overviewP,
          start: '',
          due: scope === 'today' ? todayKey() : '',
          note: '',
          status: scope === 'doing' ? 'doing' : 'pending',
          listId: id,
          starred: mode === 'star',
        },
        true,
      );
      break;
    }
  }
}
function wireBoard(area) {
  const quick = area.querySelector('.tl-new input');
  if (quick) {
    quick.oninput = () => {
      if (tlQuick) tlQuick.text = quick.value;
    };
    quick.onkeydown = (e) => {
      if (e.isComposing) return;
      if (e.key === 'Enter' || e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        taskAction({ dataset: { tl: e.key === 'Enter' ? 'save:' + tlQuick.id : 'cancel' } });
      }
    };
  }
  let userScroll = false;
  area.onpointerdown =
    area.ontouchstart =
    area.onwheel =
      () => {
        userScroll = true;
      };
  area.onscrollend = () => {
    if (!userScroll) return;
    userScroll = false;
    const edge = area.getBoundingClientRect().left;
    const nearest = Array.from(area.querySelectorAll('.tl-list')).sort(
      (a, b) =>
        Math.abs(a.getBoundingClientRect().left - edge) - Math.abs(b.getBoundingClientRect().left - edge),
    )[0];
    if (nearest) {
      selectedList = nearest.dataset.list;
      markList(selectedList);
    }
  };
  if (mobile) return;

  // Keep transfers inside the iframe. The browser's native drag channel
  // can hand text to the host instead of the neighboring list.
  let drag;
  const clear = () =>
    area
      .querySelectorAll('.tl-target,.tl-before')
      .forEach((n) => n.classList.remove('tl-target', 'tl-before'));
  const stop = () => {
    if (!drag) return;
    clear();
    drag.task.classList.remove('tl-moving');
    drag.hint?.remove();
    drag = null;
  };
  function target(e) {
    const column = document.elementFromPoint(e.clientX, e.clientY)?.closest('.tl-list');
    if (!column || !area.contains(column)) return;
    const next = Array.from(column.querySelectorAll(':scope > .tl-task')).find(
      (b) => b !== drag.task && b.getBoundingClientRect().top + b.offsetHeight / 2 > e.clientY,
    );
    return { column, next };
  }
  area.addEventListener('pointerdown', (e) => {
    if (
      e.button !== 0 ||
      !e.isPrimary ||
      e.pointerType === 'touch' ||
      e.target.closest('select,.tl-meta,.tl-kids,.tl-star,.tl-fold,.todo-toggle')
    )
      return;
    const task = e.target.closest('.tl-list > .tl-task');
    if (task) drag = { task, id: e.pointerId, x: e.clientX, y: e.clientY };
  });
  area.onpointermove = (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    if (!(e.buttons & 1)) return stop();
    if (!drag.hint) {
      if (Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 6) return;
      area.setPointerCapture(e.pointerId);
      drag.task.classList.add('tl-moving');
      const hint = document.createElement('div');
      hint.textContent = drag.task.querySelector('strong').textContent;
      hint.className = 'tl-ghost trunc';
      area.append(hint);
      drag.hint = hint;
    }
    drag.hint.style.transform = 'translate(' + (e.clientX + 14) + 'px,' + (e.clientY + 12) + 'px)';
    const rect = area.getBoundingClientRect();
    if (e.clientX < rect.left + 36) area.scrollLeft -= 16;
    if (e.clientX > rect.right - 36) area.scrollLeft += 16;
    if (e.clientY < rect.top + 36) area.scrollTop -= 16;
    if (e.clientY > rect.bottom - 36) area.scrollTop += 16;
    const hit = target(e);
    clear();
    hit?.column.classList.add('tl-target');
    hit?.next?.classList.add('tl-before');
  };
  area.onpointercancel = area.onlostpointercapture = stop;
  area.onpointerup = (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    if (!drag.hint) return stop();
    const hit = target(e),
      id = drag.task.dataset.taskId;
    stop();
    if (!hit) return;
    const items = readTodos(),
      pos = items.findIndex((t) => t.id === id);
    if (pos < 0) return;
    const [task] = items.splice(pos, 1);
    task.listId = hit.column.dataset.list;
    const index = items.findIndex((t) => t.id === hit.next?.dataset.taskId);
    items.splice(index < 0 ? items.length : index, 0, task);
    if (saveTodos(items)) {
      if (listSort !== 'manual') setListOrder('manual');
      overview(true);
      taskNotice('待办已移动');
    }
  };
}
document.addEventListener('keydown', (e) => {
  if (
    page === 'projects' &&
    !modal.open &&
    undoTasks &&
    (e.metaKey || e.ctrlKey) &&
    e.key.toLowerCase() === 'z' &&
    !e.shiftKey &&
    !e.isComposing &&
    !e.target.closest('input,textarea,select,[contenteditable]')
  ) {
    e.preventDefault();
    e.stopPropagation();
    undoTaskChange();
  }
});

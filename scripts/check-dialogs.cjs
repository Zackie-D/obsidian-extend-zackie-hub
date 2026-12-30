// Optional browser regression test. Run after the build, with Playwright and Chrome available.
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { chromium } = require('playwright');
const dist = join(__dirname, '../dist/zackie-workbench');
const source = readFileSync(join(dist, 'main.js'), 'utf8');

async function openWorkbench(page, mobile) {
  // Mount the actual editor in the same sandbox as the plugin. Keep all changes in memory.
  await page.route('http://localhost/', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<meta name="viewport" content="width=device-width,initial-scale=1"><body style="margin:0"><iframe sandbox="allow-same-origin" style="width:100vw;height:100dvh;border:0"></iframe></body>',
    }),
  );
  await page.goto('http://localhost/');
  await page.evaluate(
    async ({ source, mobile }) => {
      const api = {
        Plugin: class {},
        ItemView: class {},
        Platform: { isMobile: mobile, isDesktopApp: !mobile },
        getAllTags: () => [],
        getIcon: () => document.createElementNS('http://www.w3.org/2000/svg', 'svg'),
      };
      const { mount, collect, workbenchData, VIEW_HTML } = new Function(
        'require',
        'module',
        source + '\nreturn {mount,collect,workbenchData,VIEW_HTML};',
      )(() => api, {});
      const frame = document.querySelector('iframe');
      await new Promise((resolve) => {
        frame.onload = resolve;
        frame.srcdoc = VIEW_HTML;
      });
      const app = {
        plugins: { plugins: {} },
        vault: {
          getName: () => 'Test',
          getMarkdownFiles: () => [],
          getFileByPath: () => null,
          getAbstractFileByPath: () => null,
          getAllLoadedFiles: () => [],
        },
        metadataCache: { resolvedLinks: {}, getFileCache: () => ({}) },
        workspace: { getRecentFiles: () => [], getLeavesOfType: () => [] },
      };
      const data = (window.data = workbenchData({
        schema: 1,
        events: [],
        light: true,
        personalTodos: [
          { id: 'sample', name: 'Review the final presentation and confirm the next steps', note: 'Long note\n'.repeat(100), assignee: 'Owner' },
        ],
      }));
      data.usage = false;
      const readOnlyStore = (value) => ({ value, listeners: new Set(), reload: async () => {} });
      const plugin = {
        manifest: { version: 'test' },
        plans: readOnlyStore({
          schema: 1, lines: ['Team'], goals: [], tasks: [], markers: [], range: null, pitch: 'auto',
        }),
        mindmaps: readOnlyStore({ maps: [] }),
        app,
        get: (key, fallback) => data[key] ?? fallback,
        put(key, value) {
          data[key] = value;
          return true;
        },
        onExternalSettingsChange: async () => {},
        record() {},
        tintRibbon() {},
        dataFile: () => '',
        target: () => '',
        syncLabel: () => '',
      };
      const desk = { app, frame, contentEl: document.body, setSurface() {}, refresh() {} };
      desk.ui = mount(frame.contentWindow, frame.contentDocument, await collect(app), plugin, desk);
      window.libraryCheck = { vault: app.vault, desk, collect };
      const d = frame.contentDocument;
      d.querySelector('#nav [data-nav=projects]').click();
      d.querySelector('.tl-title').click();
    },
    { source, mobile },
  );
}

async function check(page, mobile) {
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await openWorkbench(page, mobile);
  const measure = async () => {
    const issues = await page.evaluate(async () => {
      const d = document.querySelector('iframe').contentDocument;
      const modal = d.querySelector('dialog[open]');
      await Promise.all(modal.getAnimations().map((animation) => animation.finished));
      const frame = modal.getBoundingClientRect(),
        body = modal.querySelector('.todo-editor');
      const issues = [];
      if (
        modal.scrollHeight > modal.clientHeight + 1 ||
        body.scrollWidth > body.clientWidth + 1 ||
        body.clientHeight < 48
      )
        issues.push('outer scrolling or body overflow');
      for (const button of modal.querySelectorAll('footer button')) {
        const b = button.getBoundingClientRect();
        if (
          b.bottom > frame.bottom - 5 ||
          b.top < frame.top ||
          !button.contains(d.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2))
        )
          issues.push(button.textContent);
      }
      for (const field of body.querySelectorAll('select')) {
        const style = d.defaultView.getComputedStyle(field);
        if (parseFloat(style.paddingRight) < 30 || style.backgroundImage === 'none') issues.push(field.id);
      }
      return issues;
    });
    assert.deepEqual(issues, [], JSON.stringify(page.viewportSize()));
  };
  const sizes = mobile
    ? [
        [393, 852],
        [824, 915],
        [784, 345],
        [320, 568],
      ]
    : [
        [2187, 1204],
        [1366, 650],
        [1024, 728],
        [740, 500],
      ];
  for (const [width, height] of sizes) {
    await page.setViewportSize({ width, height });
    await measure();
  }
  await page.evaluate(() => {
    const d = document.querySelector('iframe').contentDocument;
    for (let i = 0; i < 16; i++) d.querySelector('[data-tl=add-sub]').click();
    d.activeElement.value = 'Last subtask';
    d.querySelector('#tl-star').click();
  });
  await measure();
  await page.evaluate(() =>
    document.querySelector('iframe').contentDocument.querySelector('#commitTodo').click(),
  );
  const saved = await page.evaluate(() => window.data.personalTodos[0]);
  assert.equal(saved.subtasks[0].name, 'Last subtask');
  assert.equal(saved.starred, true);
  await checkTimeline(page, mobile);
  await checkTaskTools(page, mobile);
  await checkTimelineCompleted(page, mobile);
  if (mobile) await checkMobilePages(page);
  await checkLibraries(page, mobile);
  await checkHomeTimeline(page, mobile);
  assert.deepEqual(errors, []);
}

// The assignee and the note are both <small> elements. Only the assignee
// belongs at the trailing edge of the sticky timeline column.
async function checkTimeline(page, mobile) {
  const frame = page.frameLocator('iframe');
  await frame.locator('[data-display=plan]').evaluate((el) => el.click());
  for (const width of mobile ? [393, 820] : [1440, 2040]) {
    await page.setViewportSize({ width, height: 860 });
    for (const days of [7, 14, 30]) {
      await frame.locator('[data-zoom="' + days + '"]').evaluate((el) => el.click());
      const result = await frame.locator('.plan-name').first().evaluate((row) => {
        const title = row.querySelector('.overview-name strong').getBoundingClientRect();
        const note = row.querySelector('.overview-name small').getBoundingClientRect();
        const owner = row.querySelector(':scope > small').getBoundingClientRect();
        return {
          visible: note.width > 0,
          aligned: Math.abs(title.left - note.left) < 1 && Math.abs(title.width - note.width) < 1,
          contained:
            note.top >= title.bottom &&
            note.bottom <= row.getBoundingClientRect().bottom &&
            (!owner.width || note.right < owner.left),
        };
      });
      const label = width + 'px, ' + days + ' days';
      assert.equal(result.visible, !mobile || width >= 620, label);
      if (result.visible) assert.ok(result.aligned && result.contained, label);
    }
  }
}

// Use the saved task from the editor check. No file or real task is modified.
async function checkTaskTools(page, mobile) {
  const frame = page.frameLocator('iframe');
  const click = (selector) => frame.locator(selector).first().evaluate((el) => el.click());
  await page.evaluate(() => {
    const date = (offset) => {
      const day = new Date();
      day.setDate(day.getDate() + offset);
      return [day.getFullYear(), String(day.getMonth() + 1).padStart(2, '0'), String(day.getDate()).padStart(2, '0')].join('-');
    };
    Object.assign(window.data.personalTodos[0], {
      priority: 'P1', due: date(2), start: date(-1), created: 30, status: 'doing',
      subtasks: [{ name: 'First', done: false }, { name: 'Second', done: false }],
    });
    window.data.personalTodos.push(
      { id: 'point', name: 'Point', priority: 'P0', due: date(0), created: 10, starred: true,
        subtasks: [{ name: 'Check', done: true }] },
      { id: 'undated', name: 'Undated', priority: 'P2', created: 20 },
    );
  });
  const order = (id) => frame.locator(id).evaluateAll((nodes) => nodes.map((n) => n.dataset.edit));
  await click('[data-display=list]');
  await click('[data-tl=sort]');
  await click('[data-choice="tl:order:default"]');
  assert.deepEqual(await order('.tl-title'), ['point', 'sample', 'undated']);
  await click('[data-tl="expand:sample"]');
  await click('[data-tl="sub:sample:0"]');
  await click('[data-display=star]');
  assert.deepEqual(await order('.tl-title'), ['point', 'sample']);
  await click('[data-display=plan]');
  const meter = frame.locator('.plan-line .todo-bar[data-edit=sample] .tl-meter');
  assert.equal(await meter.evaluate((el) => el.style.getPropertyValue('--filled')), '50%');
  assert.match(await frame.locator('.plan-line .todo-bar[data-edit=sample]').getAttribute('aria-label'), /1 \/ 2/);
  assert.equal(await frame.locator('.plan-name .tl-count').count(), 2);
  assert.equal(await frame.locator('.plan-line .point .tl-meter').count(), 1);
  await click('[data-tl=sort]');
  await click('[data-choice="tl:order:created"]');
  assert.deepEqual(await order('.overview-name'), ['sample', 'undated', 'point']);
  await click('[data-tl=sort]');
  await click('[data-choice="tl:direction:created-reverse"]');
  assert.deepEqual(await order('.overview-name'), ['point', 'undated', 'sample']);
  await click('[data-tl=filter]');
  await click('[data-tl=reset]');
  assert.deepEqual(await order('.overview-name'), ['point', 'undated', 'sample']);
  for (const width of mobile ? [320, 360, 393, 740, 820] : [1024, 1366, 1920]) {
    await page.setViewportSize({ width, height: 840 });
    const metrics = await frame.locator('.tl-bar').evaluate((bar) => {
      const rows = [...bar.ownerDocument.querySelectorAll('.overview-name')];
      const left = rows.map((n) => n.getBoundingClientRect().left);
      return [bar.scrollWidth - bar.clientWidth, Math.max(...left) - Math.min(...left)];
    });
    assert.ok(metrics.every((n) => n <= 1), width + 'px, toolbar overflow and title offset ' + metrics);
  }
  await click('.plan-line .todo-bar[data-edit=sample]');
  await click('.tl-sub-input [type=checkbox]');
  await click('#commitTodo');
  assert.equal(await meter.evaluate((el) => el.style.getPropertyValue('--filled')), '0%');
  await click('[data-display=list]');
  await click('[data-tl=sort]');
  await click('[data-choice="tl:order:manual"]');
  assert.deepEqual(await order('.tl-title'), ['sample', 'point', 'undated']);
}

// Completion visibility belongs to the timeline, independently of the list folds.
async function checkTimelineCompleted(page, mobile) {
  const frame = page.frameLocator('iframe');
  const click = (selector) => frame.locator(selector).first().evaluate((el) => el.click());
  const rows = () => frame.locator('.overview-name').evaluateAll((buttons) => buttons.map((b) => b.dataset.edit));
  const toggle = frame.locator('[data-tl=timeline-completed]');
  const toggleHistory = async () => {
    const { x, y, width, height } = await toggle.boundingBox();
    const center = [x + width / 2, y + height / 2];
    if (mobile) await page.touchscreen.tap(...center);
    else await page.mouse.click(...center);
  };
  const filter = async (status, priority = 'all') => {
    await click('[data-tl=filter]');
    await frame.locator('#tl-status').selectOption(status);
    await frame.locator('#tl-priority').selectOption(priority);
    await click('#tl-apply');
  };
  await click('[data-display=plan]');
  assert.equal(await toggle.count(), 0);
  await click('.plan-name [data-toggle=sample]');
  assert.deepEqual(await rows(), ['point', 'undated']);
  assert.match(await toggle.textContent(), /已完成 1/);
  assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
  for (const width of mobile ? [320, 393, 540, 820] : [1024, 1440]) {
    await page.setViewportSize({ width, height: 820 });
    const fits = await toggle.evaluate((button) => {
      const heading = button.parentElement;
      const rect = button.getBoundingClientRect();
      const bounds = heading.getBoundingClientRect();
      const label = heading.querySelector('.trunc');
      return rect.right <= bounds.right && rect.bottom <= bounds.bottom && rect.left >= bounds.left &&
        label.clientWidth >= label.scrollWidth && label.getBoundingClientRect().right <= rect.left &&
        button.ownerDocument.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)?.closest('button') === button;
    });
    assert.ok(fits, 'Completed control fits the sticky header at ' + width);
  }
  await click('[data-tl=sort]');
  await click('[data-choice="tl:order:default"]');
  assert.deepEqual(await rows(), ['point', 'undated']);
  await toggleHistory();
  assert.deepEqual(await rows(), ['point', 'sample', 'undated']);
  assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
  await click('[data-zoom="30"]');
  await click('[data-action=gnext]');
  assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
  await toggleHistory();
  await click('.plan-name [data-toggle=point]');
  assert.match(await toggle.textContent(), /已完成 2/);
  await filter('all', 'P1');
  assert.deepEqual(await rows(), []);
  assert.match(await toggle.textContent(), /已完成 1/);
  await toggleHistory();
  assert.deepEqual(await rows(), ['sample']);
  await filter('done');
  assert.equal(await toggle.count(), 0);
  assert.deepEqual(await rows(), ['point', 'sample']);
  await click('[data-tl=reset]');
  assert.deepEqual(await rows(), ['undated']);
  await click('.plan-name [data-toggle=undated]');
  assert.equal(await frame.locator('.tl-all-done').count(), 1);
  await toggleHistory();
  assert.deepEqual(await rows(), ['point', 'sample', 'undated']);
  await click('.plan-name [data-toggle=point]');
  await click('[data-display=list]');
  assert.equal(await frame.locator('.tl-title[data-edit=point]').count(), 1);
  assert.equal(await frame.locator('.tl-done .tl-title').count(), 0);
  await click('[data-display=plan]');
  assert.deepEqual(await rows(), ['point']);
  assert.match(await toggle.textContent(), /已完成 2/);
}

// The home calendar shares the list order, but neither its expansion state nor the board order.
async function checkHomeTimeline(page, mobile) {
  const frame = page.frameLocator('iframe');
  const click = (selector) => frame.locator(selector).first().evaluate((el) => el.click());
  const home = () => click('#nav [data-nav=home]');
  const rows = () => frame.locator('#timelineRows .lane-name').evaluateAll((nodes) => nodes.map((n) => n.dataset.edit));
  const toggle = frame.locator('.time-history');
  const choose = async (key) => {
    await click('.time-sort');
    await click(`[data-choice="tl:${key}:timeline"]`);
  };
  await page.evaluate(() => {
    const today = new Date();
    const due = [today.getFullYear(), String(today.getMonth() + 1).padStart(2, '0'), String(today.getDate()).padStart(2, '0')].join('-');
    window.data.personalTodos = [
      { id: 'open', name: 'Open', created: 10, priority: 'P2', due },
      { id: 'closed', name: 'Closed', created: 30, priority: 'P1', done: true, status: 'done', finished: 40 },
      { id: 'later', name: 'Later', created: 20, priority: 'P0', due: '2099-01-01' },
    ];
  });
  await home();
  assert.deepEqual(await rows(), ['later', 'open']);
  assert.match(await toggle.textContent(), /已完成 1/);
  assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
  assert.equal(await frame.locator('.time-corner').getAttribute('data-total'), '2');
  await click('.time-history');
  assert.deepEqual(await rows(), ['later', 'closed', 'open']);
  await choose('order:created');
  assert.deepEqual(await rows(), ['closed', 'later', 'open']);
  await choose('direction:created-reverse');
  await click('[data-action=forward]');
  await click('[data-action=range]');
  assert.deepEqual(await rows(), ['open', 'later', 'closed']);
  assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
  assert.equal(await frame.locator('#sortName').textContent(), '优先级');
  await click('[data-action=sort]');
  await click('[data-choice="tl:order:due"]');
  assert.equal(await frame.locator('#sortName').textContent(), '截止日期');
  assert.equal(await page.evaluate(() => window.data.listOrder), 'created-reverse');
  assert.deepEqual(await rows(), ['open', 'later', 'closed']);
  for (const width of mobile ? [320, 360, 393, 540, 740, 820] : [320, 701, 768, 1024, 1120, 1366, 1920]) {
    await page.setViewportSize({ width, height: 840 });
    const fits = await frame.locator('.time-head').evaluate((head) => {
      const bounds = head.getBoundingClientRect();
      const controls = [...head.querySelectorAll('h2, #month, button')].filter((n) => n.offsetWidth);
      const title = head.querySelector('h2').getBoundingClientRect();
      const tools = head.querySelector('.time-tools').getBoundingClientRect();
      return title.right <= tools.left && controls.every((n) => {
        const rect = n.getBoundingClientRect();
        return rect.left >= bounds.left - 1 && rect.right <= bounds.right + 1 &&
          rect.top >= bounds.top - 1 && rect.bottom <= bounds.bottom + 1 && n.scrollWidth <= n.clientWidth + 1;
      });
    });
    assert.ok(fits, 'Home timeline tools fit at ' + width);
  }
  await click('.time-history');
  assert.deepEqual(await rows(), ['open', 'later']);
  await click('.time-history');
  await click('#nav [data-nav=projects]');
  await click('[data-display=plan]');
  assert.equal(await frame.locator('.tl-history').getAttribute('aria-expanded'), 'false');
  assert.match(await frame.locator('.tl-sort').getAttribute('title'), /创建时间.*从早到晚/);
  await home();
  assert.deepEqual(await rows(), ['open', 'later']);
  await click('#todoList [data-toggle=open]');
  assert.deepEqual(await rows(), ['later']);
  assert.match(await toggle.textContent(), /已完成 2/);
  await click('#todoList [data-toggle=later]');
  assert.match(await frame.locator('.no-lane').textContent(), /全部完成/);
  await click('.time-history');
  assert.deepEqual(await rows(), ['open', 'later', 'closed']);
  await page.evaluate(() => { window.data.personalTodos = []; });
  await click('[data-action=today]');
  assert.equal(await toggle.count(), 0);
  assert.match(await frame.locator('.no-lane').textContent(), /暂无待办/);
}


async function checkLibraries(page, mobile) {
  const frame = page.frameLocator('iframe');
  const click = (selector) => frame.locator(selector).first().evaluate((el) => el.click());
  const nav = await frame.locator('#nav [data-nav]').evaluateAll((nodes) => nodes.map((n) => n.dataset.nav));
  assert.deepEqual(nav.slice(4, 7), ['library', 'technical', 'galaxy']);
  await page.evaluate(async () => {
    const files = ['Wiki/README', 'Wiki/Tools/API/Guide', 'Wiki/Tools/FAQ', 'Wiki-old/Unrelated', 'Work/Other'];
    const { vault, desk, collect } = window.libraryCheck;
    vault.getMarkdownFiles = () => files.map((path, i) => ({
      basename: path.split('/').pop(), path: path + '.md', extension: 'md', stat: { mtime: 1000 + i },
    }));
    vault.getFileByPath = (path) => vault.getMarkdownFiles().find((f) => f.path === path);
    vault.cachedRead = async (f) => '## Test\n\n' + f.basename;
    desk.ui.updateIndex(await collect(desk.app), true);
  });
  if (mobile) {
    await click('#mobileDock [data-action=more-mobile]');
    await click('dialog [data-nav=technical]');
  } else await click('#nav [data-nav=technical]');
  assert.equal(await frame.locator('.doc-entry').count(), 3);
  await click('.tree-link[title="Tools"]');
  assert.equal(await frame.locator('.doc-entry').count(), 2);
  await click('.tree-link[title="Tools/API"]');
  assert.equal(await frame.locator('.doc-entry strong').textContent(), 'Guide');
  await click('[data-action=libsort]');
  await click('[data-action=libsearch]');
  assert.equal(await frame.locator('#results .hit').count(), 3);
  assert.equal(await frame.locator('[data-searchscope=technical]').getAttribute('aria-pressed'), 'true');
  await click('dialog [data-action=close]');
  await click('#nav [data-nav=library]');
  assert.equal(await frame.locator('.doc-entry').count(), 5);
  assert.match(await frame.locator('[data-action=libsort]').textContent(), /最近更新/);
  await click('#nav [data-nav=technical]');
  assert.equal(await frame.locator('.doc-entry strong').textContent(), 'Guide');
  assert.match(await frame.locator('[data-action=libsort]').textContent(), /按标题/);
  await frame.locator('.technical-picker').selectOption({ label: 'Work' });
  assert.equal(await frame.locator('.doc-entry strong').textContent(), 'Other');
}

// Exercise the same instance through folding and rotation, including the short
// viewport where a fixed minimum page height used to cover the bottom actions.
async function checkMobilePages(page) {
  const frame = page.frameLocator('iframe');
  const open = async (name, selector) => {
    await frame.locator('#nav [data-nav=' + name + ']').evaluate((el) => el.click());
    await frame.locator(selector).first().waitFor({ state: 'visible', timeout: 3000 });
  };
  const measure = async (selector) =>
    frame.locator(selector).first().evaluate(async (el) => {
      // Measure the settled page, after the navigation slide has finished.
      await Promise.allSettled(el.getAnimations().filter((a) => a.effect.getTiming().iterations !== Infinity).map((a) => a.finished));
      const r = el.getBoundingClientRect();
      return { y: r.y, bottom: r.bottom, height: r.height, overflow: el.scrollWidth - el.clientWidth };
    });
  for (const [width, height] of [[320, 640], [393, 852], [820, 880], [740, 360]]) {
    await page.setViewportSize({ width, height });
    const dock = await measure('#mobileDock');
    await open('home', '#todoList');
    assert.ok((await measure('#todoList')).y < 220, 'Home tasks should appear near the top');
    await open('projects', '.tl-head .tl-add');
    assert.ok((await measure('.tl-head')).height <= 46);
    await frame.locator('.tl-add').first().evaluate((el) => el.click());
    await frame.locator('.tl-new input').first().waitFor({ state: 'visible' });
    await frame.locator('[data-tl=cancel]').first().evaluate((el) => el.click());
    await frame.locator('[data-display=plan]').evaluate((el) => el.click());
    const header = await measure('.plan-header');
    assert.ok(header.height <= 56 && header.overflow <= 1, 'Date and zoom share a row');
    await open('library', '.library');
    assert.ok((await measure('.section-tools')).height <= 44);
    await open('inbox', '.masonry-scroll');
    assert.ok((await measure('#page')).bottom <= dock.y);
    await open('settings', '.settings');
    const settings = await measure('.settings');
    assert.ok(settings.bottom <= dock.y && settings.overflow <= 1, 'Settings must scroll vertically');
    await open('galaxy', '.galaxy-empty');
    assert.ok((await measure('#page')).bottom <= dock.y);
    await open('mindmaps', '.libtop');
    assert.ok((await measure('.libtop')).overflow <= 1);
    await open('planning', '#planner #grid');
    for (const mode of ['q', 'm']) {
      await frame.locator('#planner [data-mode=' + mode + ']').first().evaluate((el) => el.click());
      const tools = await measure('#planner #tools');
      const grid = await measure('#planner #grid');
      assert.ok(tools.overflow <= 1 && tools.height <= 100, 'Keep planning controls together');
      assert.ok(grid.height >= 134 && grid.bottom <= dock.y, 'Keep space for the timeline');
    }
  }
}


(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    for (const mobile of [false, true]) {
      const page = await browser.newPage({
        isMobile: mobile,
        hasTouch: mobile,
        viewport: mobile ? { width: 393, height: 852 } : { width: 2187, height: 1204 },
      });
      await check(page, mobile);
      await page.close();
      console.log(mobile ? 'Mobile dialogs, sorting, progress, libraries and pages passed' : 'Desktop dialogs, sorting, progress and libraries passed');
    }
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});

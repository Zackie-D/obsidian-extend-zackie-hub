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
          { id: 'sample', name: 'Example', note: 'Long note\n'.repeat(100), assignee: 'Owner' },
        ],
      }));
      data.usage = false;
      const plugin = {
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
  assert.deepEqual(errors, []);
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
      console.log(mobile ? 'Mobile dialogs passed' : 'Desktop dialogs passed');
    }
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});

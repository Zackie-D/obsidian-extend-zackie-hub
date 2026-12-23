import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { Script } from 'node:vm';

const root = new URL('../', import.meta.url);
const read = (path) => readFile(new URL(path, root), 'utf8');
const manifestText = await read('manifest.json');
const manifest = JSON.parse(manifestText);
const versions = JSON.parse(await read('versions.json'));
const pkg = JSON.parse(await read('package.json'));

assert.equal(manifest.id, 'zackie-workbench');
assert.equal(pkg.name, manifest.id);
assert.match(manifest.version, /^\d+\.\d+\.\d+$/);
assert.equal(pkg.version, manifest.version);
assert.equal(versions[manifest.version], manifest.minAppVersion);
if (process.env.GITHUB_REF_TYPE === 'tag') {
  assert.equal(process.env.GITHUB_REF_NAME, manifest.version, 'Tag must equal manifest.version');
}

// Insert literally. The UI contains dollar signs, quotes and Markdown expressions.
function inline(source, token, replacement) {
  const parts = source.split(token);
  assert.equal(parts.length, 2, `Expected exactly one ${token}`);
  return parts[0] + replacement + parts[1];
}

const template = inline(await read('src/view.html'), '/* @workbench-css */', await read('src/workbench.css'));
const listTemplate = inline(template, '/* @task-lists-css */', await read('src/task-lists.css'));
const planTemplate = inline(listTemplate, '/* @planning-css */', await read('src/planning.css'));
const html = inline(planTemplate, '/* @mindmaps-css */', await read('src/mindmaps.css'));
assert.doesNotMatch(html, /<script\b/i);
const listsSource = inline(await read('src/plugin.js'), '/* @task-lists */', await read('src/task-lists.js'));
const planSource = inline(listsSource, '/* @planning */', await read('src/planning.js'));
const source = inline(planSource, '/* @mindmaps */', await read('src/mindmaps.js'));
const bundle = inline(source, "require('./view.html')", JSON.stringify(html));
new Script(bundle, { filename: 'main.js' });
const output = new URL(`dist/${manifest.id}/`, root);
await mkdir(output, { recursive: true });
await writeFile(new URL('main.js', output), bundle);
await writeFile(new URL('manifest.json', output), manifestText);
console.log(`Built ${manifest.id} ${manifest.version} in dist/${manifest.id}/`);

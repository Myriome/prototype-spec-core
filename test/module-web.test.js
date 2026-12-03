'use strict';

const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs/promises');
const path = require('node:path');
const { test } = require('node:test');
const { createPreview } = require('../core/server');
const { loadWorkspace } = require('../core/workspace');
const { moduleFixture } = require('../test-support/module-fixture');

test('命令行按需提供模型正文并拒绝过期版本', async t => {
  const { root, spec } = await moduleFixture(t);
  const cli = path.resolve(__dirname, '../bin/prototype.js');
  const read = (...args) => spawnSync(process.execPath, [cli, 'context', '--workspace', root, '--page', 'record', ...args], { encoding: 'utf8' });
  const first = read();
  assert.equal(first.status, 0, first.stderr);
  const context = JSON.parse(first.stdout);
  assert.match(context.html, /已登记记录可供核对/);
  assert.doesNotMatch(context.html, /仅核对页的操作说明/);
  const next = read('--section', 'page:check', '--revision', context.revision);
  assert.equal(next.status, 0, next.stderr);
  assert.match(JSON.parse(next.stdout).html, /仅核对页/);
  await fs.appendFile(spec, '\n');
  assert.equal(read('--section', 'page:check', '--revision', context.revision).status, 1);
});

test('已登记同一模块的页面不能绑定不同正文，同一正文不能登记两个模块', async t => {
  const { root } = await moduleFixture(t);
  const file = path.join(root, 'prototype.json');
  const manifest = JSON.parse(await fs.readFile(file, 'utf8'));
  for (const page of manifest.pages) page.module = 'registration';
  manifest.pages[1].spec = 'specs/另一本.md';
  await fs.writeFile(file, JSON.stringify(manifest));
  assert.throws(() => loadWorkspace(root), /模块.*规格/u);
  manifest.pages[1].spec = manifest.pages[0].spec;
  manifest.pages[1].module = 'registration-other';
  await fs.writeFile(file, JSON.stringify(manifest));
  assert.throws(() => loadWorkspace(root), /规格.*模块/u);
});

async function preview(t, root) {
  const server = createPreview(loadWorkspace(root));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  return 'http://127.0.0.1:' + server.address().port + '/_prototype/specs/';
}

test('正式预览按页返回，模型取材与跨章读取绑定同版', async t => {
  const { root } = await moduleFixture(t);
  const base = await preview(t, root);
  const response = await fetch(base + 'record');
  assert.equal(response.status, 200);
  const view = await response.json();
  assert.match(view.html, /仅登记页/);
  assert.doesNotMatch(view.html, /仅核对页/);
  assert.deepEqual(view.annotations.map(item => item.id), ['record-action']);
  const context = await (await fetch(base + 'record?section=context&revision=' + view.revision)).json();
  assert.match(context.html, /完成登记与核对/);
  assert.match(context.html, /已登记记录可供核对/);
  assert.match(context.html, /登记成功后可以查到/);
  assert.doesNotMatch(context.html, /仅核对页|核对成功后显示/);
  const flow = await (await fetch(base + 'record?section=flow&revision=' + view.revision)).json();
  assert.match(flow.html, /已登记记录可供核对/);
  assert.doesNotMatch(flow.html, /仅登记页/);
  assert.equal((await fetch(base + 'record?section=unknown')).status, 404);
});

test('下载必须携带受检版本，两页全文逐字节一致，改版时阻断旧下载和节选', async t => {
  const { root, spec, bytes } = await moduleFixture(t);
  const base = await preview(t, root);
  const revision = createHash('sha256').update(bytes).digest('hex');
  for (const id of ['record', 'check']) {
    const response = await fetch(base + id + '/download?revision=' + revision);
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-disposition'), /attachment/);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes);
  }
  assert.equal((await fetch(base + 'record/download')).status, 400);
  await fs.appendFile(spec, '\r\n');
  for (const route of ['record/download?', 'check?section=flow&']) {
    assert.equal((await fetch(base + route + 'revision=' + revision)).status, 409);
  }
});

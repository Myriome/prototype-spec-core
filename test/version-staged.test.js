'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { inspectStagedVersions } = require('../core/version-staged');

function run(repo, ...args) {
  const result = spawnSync('git', args, { cwd: repo, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
}
function repoFixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'prototype-stage-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  run(root, 'init', '-q');
  run(root, 'config', 'user.name', 'Test');
  run(root, 'config', 'user.email', 'test@example.invalid');
  fs.mkdirSync(path.join(root, 'specs'));
  fs.mkdirSync(path.join(root, 'pages'));
  const write = (name, data) => fs.writeFileSync(path.join(root, name), data);
  const manifest = { schemaVersion: 1, title: '测试', pages: [
    { id: 'record', title: '登记', entry: 'pages/record.html', spec: 'specs/module.md' },
    { id: 'check', title: '核对', entry: 'pages/check.html', spec: 'specs/module.md' }
  ] };
  write('prototype.json', JSON.stringify(manifest));
  write('pages/record.html', '<button data-interaction-id="save">保存</button>');
  write('pages/check.html', '<button data-interaction-id="check">核对</button>');
  const spec = ['# 模块','## 1. 功能概述','概述','## 2. 业务流程与权限','权限',
    '## 3. 页面与操作规则','### 登记 [page:record]','登记正文','### 核对 [page:check]','核对正文',
    '## 4. 验收条件','验收','## 交互标注点',
    '### [page:record]','| ID | 名称 | 操作说明 | 预期结果 |','| --- | --- | --- | --- |',
    '| save | 保存 | 点击 | 显示 |','### [page:check]',
    '| ID | 名称 | 操作说明 | 预期结果 |','| --- | --- | --- | --- |','| check | 核对 | 点击 | 显示 |'].join('\n');
  write('specs/module.md', spec);
  return { root, write, spec };
}

test('初始提交的既有标注无基线，不能当作新增', async t => {
  const { root } = repoFixture(t);
  run(root, 'add', '.');
  const result = await inspectStagedVersions(root);
  assert.equal(result.recognized, true);
  assert.equal(result.modules.length, 1);
  assert.equal(result.modules[0].changes.baselineKnown, false);
  assert.equal(result.modules[0].after.annotations.length, 2);
});

test('按 Git 暂存内容读取多页规格，忽略后续未暂存编辑', async t => {
  const { root, write, spec } = repoFixture(t);
  run(root, 'add', '.');
  run(root, 'commit', '-qm', 'base');
  write('specs/module.md', spec.replace('| save | 保存 | 点击 | 显示 |',
    '| save | 保存 | 点击 | 已保存 |\n| send | 发送 | 点击 | 已发送 |'));
  write('pages/record.html', '<button data-interaction-id="save">已保存</button>');
  run(root, 'add', 'specs/module.md', 'pages/record.html');
  write('specs/module.md', spec + '\n工作区未暂存内容');
  const result = await inspectStagedVersions(root);
  assert.equal(result.modules.length, 1);
  const { changes, after, htmlChangedPages } = result.modules[0];
  assert.deepEqual(htmlChangedPages, ['record']);
  assert.equal(changes.added[0].after.id, 'send');
  assert.equal(changes.modified[0].after.expected, '已保存');
  assert.doesNotMatch(after.markdown, /工作区未暂存内容/);
  assert.equal(after.annotations.filter(item => item.page === 'check').length, 1);
});

test('只改页面或未登记文件都不假定无业务变化', async t => {
  const { root, write } = repoFixture(t);
  run(root, 'add', '.');
  run(root, 'commit', '-qm', 'base');
  write('pages/check.html', '<button>变更</button>');
  write('readme.txt', '其他');
  run(root, 'add', '.');
  const result = await inspectStagedVersions(root);
  assert.deepEqual(result.modules[0].htmlChangedPages, ['check']);
  assert.ok(result.unmappedPaths.includes('readme.txt'));
  assert.match(result.diagnostics[0], /人工确认/);
});

test('未登记的工作区不能自动判定无功能变化', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'prototype-stage-unknown-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  run(root, 'init', '-q');
  fs.writeFileSync(path.join(root, 'other.txt'), '业务');
  run(root, 'add', '.');
  const result = await inspectStagedVersions(root);
  assert.equal(result.recognized, false);
  assert.deepEqual(result.unmappedPaths, ['other.txt']);
});

'use strict';

const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

async function moduleFixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'prototype-module-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  for (const dir of ['pages', 'specs']) await fs.mkdir(path.join(root, dir));
  const pages = [
    { id: 'record', title: '登记', entry: 'pages/record.html', spec: 'specs/登记.md' },
    { id: 'check', title: '核对', entry: 'pages/check.html', spec: 'specs/登记.md' }
  ];
  await fs.writeFile(path.join(root, 'prototype.json'), JSON.stringify({ schemaVersion: 1, title: '登记与核对', pages }));
  for (const page of pages) {
    await fs.writeFile(path.join(root, page.entry), [
      '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/_prototype/ui.css">',
      '<script defer src="/_prototype/drawer.js"></script>',
      '<button data-interaction-id="' + (page.id === 'record' ? 'record-save' : 'check-action') + '">' + page.title + '</button>'
    ].join('\n'));
  }
  const spec = path.join(root, pages[0].spec);
  const markdown = [
    '# 登记与核对', '', '## 1. 功能概述', '完成登记与核对。', '',
    '## 2. 业务流程与权限', '### 交接条件', '已登记记录可供核对。', '',
    '## 3. 页面与操作规则', '### 3.1 登记 [page:record]', '仅登记页的操作说明。[交接条件](#交接条件)', '',
    '### 3.2 核对 [page:check]', '仅核对页的操作说明。', '',
    '## 4. 验收条件', '### 登记结果 [page:record]', '登记成功后可以查到记录。', '',
    '### 核对结果 [page:check]', '核对成功后显示完成。', '',
    '## 交互标注点', '### [page:record]', '',
    '| 标注编码 | ID | 名称 | 操作说明 | 预期结果 |', '| --- | --- | --- | --- | --- |',
    '| A01 | record-action | 保存登记 | 点击保存 | 显示登记结果 |', '',
    '#### record-action', '- 控件 ID：record-save', '- 区域：登记栏', '- 前置条件：记录可编辑', '- 扩展备注：', '```json',
    JSON.stringify([{ name: '计算算法与口径', value: '按原值保留\n计数单位为条', condition: '首次登记', source: '原标注 A01' }]),
    '```', '', '### [page:check]', '',
    '| 标注编码 | ID | 名称 | 操作说明 | 预期结果 |', '| --- | --- | --- | --- | --- |',
    '| A01 | check-action | 核对提交 | 点击核对 | 显示核对结果 |', ''
  ].join('\r\n');
  const bytes = Buffer.from('\uFEFF' + markdown);
  await fs.writeFile(spec, bytes);
  return { root, spec, bytes };
}

module.exports = { moduleFixture };

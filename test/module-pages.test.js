'use strict';

const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { readSpecification, verifyPage, inspectModule } = require('../core/specification');
const { loadWorkspace } = require('../core/workspace');

const assets = '<link rel="stylesheet" href="/_prototype/ui.css"><script defer src="/_prototype/drawer.js"></script>';
const notes = [
  { name: '计算算法与口径', value: '第一行\n第二行 | 净值', condition: '结算时', source: '旧表#第3行' },
  { name: '状态', value: '停用', condition: '到期后', source: '旧表#第4行' }
];
function annotation(id, number) {
  return ['| 标注编码 | ID | 名称 | 操作说明 | 预期结果 | 全局编号 |',
    '| --- | --- | --- | --- | --- | --- |',
    '| A01 | ' + id + ' | 操作 | 点击 | 回显 | ' + number + ' |'].join('\n');
}
const body = [
  '# 合成规格', '## 1. 功能概述', '业务概述正文', '## 2. 业务流程与权限', '流程公共正文',
  '## 3. 页面与操作规则', '### 3.1 登记 [page:record]', '登记页局部规则',
  '### 3.2 核对 [page:check]', '核对页局部规则', '## 4. 验收条件',
  '### 共用验收', '通用验收内容', '### 登记验收 [page:record]', '登记验收内容',
  '### 核对验收 [page:check]', '核对验收内容', '## 交互标注点',
  '### [page:record]', annotation('save', 'AN-QA-000001'),
  '### [page:check]', annotation('check', 'AN-QA-000002')
].join('\n');

async function project(t, markdown = body, ids = ['record', 'check']) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'prototype-spec-'));
  const pages = ids.map(id => ({ id, title: id, entry: 'pages/' + id + '.html', spec: 'specs/module.md' }));
  const children = ['prototype.json', 'specs/module.md', ...pages.map(page => page.entry)];
  t.after(async () => {
    for (const file of children) await fs.rm(path.join(root, file), { force: true });
    for (const dir of ['specs', 'pages']) await fs.rmdir(path.join(root, dir));
    await fs.rmdir(root);
  });
  await Promise.all(['pages', 'specs'].map(dir => fs.mkdir(path.join(root, dir))));
  await fs.writeFile(path.join(root, 'prototype.json'), JSON.stringify({ schemaVersion: 1, title: '合成模块', pages }));
  await fs.writeFile(path.join(root, 'specs/module.md'), markdown);
  for (const page of pages) await fs.writeFile(path.join(root, page.entry),
    assets + '<button data-interaction-id="' + (page.id === 'record' ? 'save' : 'check') + '">操作</button>');
  const workspace = loadWorkspace(root);
  return { workspace, page: workspace.pages.get('record'), file: path.join(root, 'specs/module.md') };
}

test('多页同源时锚点、正文与页内编码按页读取，全局编号跨页唯一', async t => {
  const { workspace, page, file } = await project(t);
  const ids = new Map();
  for (const p of workspace.pages.values()) assert.equal(verifyPage(workspace, p, undefined, ids), 1);
  const result = await readSpecification(workspace, page);
  assert.deepEqual(result.annotations.map(a => [a.id, a.code]), [['save','A01']]);
  assert.match(result.html, /登记页局部规则/u);
  assert.doesNotMatch(result.html, /核对页局部规则|业务概述正文|核对验收内容/u);
  assert.ok(result.sections.some(s => s.id === 'page:check'));
  const context = await readSpecification(workspace, page, { section: 'context' });
  for (const term of ['登记页局部规则','业务概述正文','流程公共正文','通用验收内容','登记验收内容']) assert.ok(context.html.includes(term), term);
  assert.doesNotMatch(context.html, /核对页局部规则|核对验收内容/u);
  const other = await readSpecification(workspace, page, { section: 'page:check' });
  assert.match(other.html, /核对页局部规则/u);
  assert.doesNotMatch(other.html, /登记页局部规则/u);
  await fs.writeFile(file, body.replace('AN-QA-000002','AN-QA-000001'));
  const across = new Map();
  assert.throws(() => {
    for (const p of workspace.pages.values()) verifyPage(workspace, p, undefined, across);
  }, /全局编号.*重复/u);
});

test('具名扩展备注逐字段保留原值、条件和来源，能同时显示标准详情', async t => {
  const source = body.replace('### [page:check]',
    ['#### save', '- 前置条件：已有草稿','- 扩展备注：','~~~json',JSON.stringify(notes,null,2),'~~~','### [page:check]'].join('\n'));
  const { workspace, page, file } = await project(t, source);
  const card = (await readSpecification(workspace, page)).annotations[0];
  assert.deepEqual(card.extensionNotes, notes);
  assert.deepEqual(card.details, [{label:'前置条件', text:'已有草稿'}]);
  await fs.writeFile(file, source.replace('"source":', '"discarded":'));
  await assert.rejects(readSpecification(workspace, page), /扩展备注/u);
});

test('旧单页正文错列提示定位，模块阻断，多列、少列、合法空和转义均可区分', async t => {
  const table = ['| 区域 | 状态 | 类型 | 控制 |','| --- | --- | --- | --- |',
    '| 登记区 | | 待核对 | 数据项 | 只读 |','| 核对区 | 待核对 | 只读 |',
    '| 正常\\|区域 | | 数据项 | 只读 |','','~~~md','| 忽略 |','~~~'].join('\n');
  const source = ['# 登记','## 状态控制',table,'## 交互标注点',annotation('save', 'AN-QA-000001')].join('\n');
  const { workspace, page, file } = await project(t, source, ['record']);
  const old = await readSpecification(workspace, page);
  assert.equal(old.warnings.length, 2);
  assert.match(old.warnings[0], /状态控制.*第 5 行.*4.*5/u);
  assert.match(old.warnings[1], /状态控制.*第 6 行.*4.*3/u);
  assert.equal(verifyPage(workspace, page), 1);
  const module = await project(t, body.replace('登记页局部规则','登记页局部规则\n\n'+table));
  assert.throws(() => verifyPage(module.workspace, module.page), /表格.*4.*5/u);
  await fs.writeFile(file, source.replace('| 登记区 | |','| 登记区 |').replace('| 核对区 |','| 核对区 | |'));
  assert.deepEqual((await readSpecification(workspace, page)).warnings, []);
});

test('规格读取绑定原始字节版本，拒绝过期切片与无归属章节', async t => {
  const source = '\uFEFF' + body.replace(/\n/gu, '\r\n');
  const { workspace, page, file } = await project(t, source);
  const result = await readSpecification(workspace, page);
  assert.equal(result.revision, createHash('sha256').update(source).digest('hex'));
  assert.deepEqual(inspectModule(workspace,page).pageIds, ['record','check']);
  await fs.writeFile(file, body);
  await assert.rejects(readSpecification(workspace,page,{revision:result.revision}), {code:'ESTALE'});
  await assert.rejects(readSpecification(workspace,page,{section:'page:unknown'}), {code:'ENOSECTION'});
  for (const changed of [
    body.replace('3.2 核对 [page:check]', '3.2 核对 [page:extra]'),
    body.replace('### [page:check]', '### [page:unknown]'),
    body.replace('## 4. 验收条件', '## 其他事项')
  ]) {
    await fs.writeFile(file, changed);
    assert.throws(() => inspectModule(workspace,page), /章节|页面|登记|验收/u);
  }
});

test('模块稳定锚点引向具体章节，未设置标注的页可阅读', async t => {
  const source = body.replace('流程公共正文', '#### R-01\n流程公共正文')
    .replace('登记页局部规则', '登记页局部规则[查看共用规则](#r-01)')
    .replace(annotation('check', 'AN-QA-000002'), '');
  const { workspace, page } = await project(t, source);
  const drawer = await readSpecification(workspace, page);
  assert.match(drawer.html, /data-spec-section="flow"/u);
  assert.match(drawer.html, /href="#prototype-spec-heading-r-01"/u);
  const rule = await readSpecification(workspace, page, {section:'flow'});
  assert.match(rule.html, /id="prototype-spec-heading-r-01"/u);
  assert.deepEqual((await readSpecification(workspace, workspace.pages.get('check'))).annotations, []);
});

test('模块标注的稳定ID与控件ID可独立保留，显式单页模块也核验结构', async t => {
  const source = body.replace('| A01 | save |','| A01 | mark-save |')
    .replace('### [page:check]', ['#### mark-save', '- 区域：登记信息', '- 控件 ID：save',
      '- 规则编号：R-01、R-02', '### [page:check]'].join('\n'));
  const { workspace, page, file } = await project(t, source);
  assert.equal(verifyPage(workspace, page), 1);
  const card = (await readSpecification(workspace, page)).annotations[0];
  assert.equal(card.id, 'mark-save');
  assert.equal(card.controlId, 'save');
  assert.equal(card.region, '登记信息');
  assert.deepEqual(card.ruleIds, ['R-01', 'R-02']);
  await fs.writeFile(file, source.replace('- 控件 ID：save', '- 控件 ID：missing'));
  assert.throws(() => verifyPage(workspace,page), /缺少页面标注 missing/u);
  const legacy = await project(t, '# 普通单页', ['record']);
  legacy.page.module = 'explicit-module';
  await assert.rejects(readSpecification(legacy.workspace,legacy.page), /章节/u);
});

test('正式模块引用重名或自动后缀锚点时列出原位置并阻断，旧单页保留自动编号', async t => {
  const source = body.replace('登记页局部规则','#### 操作规则\n登记页局部规则')
    .replace('核对页局部规则','#### 操作规则\n核对页局部规则');
  const {workspace, page, file} = await project(t, source);
  for (const ref of ['操作规则', '操作规则-2']) {
    await fs.writeFile(file,source.replace('流程公共正文','流程公共正文[复查](#' + ref + ')'));
    assert.throws(() => verifyPage(workspace,page), /锚点.*歧义.*第 8 行.*第 11 行/u);
  }
  const legacy = await project(t,'# 说明\n## 同名\n文本\n## 同名\n[跳转](#同名-2)', ['record']);
  const old = await readSpecification(legacy.workspace,legacy.page);
  assert.match(old.html,/id="prototype-spec-heading-同名-2"/u);
});

test('正式规则和交接页链接可定位，context 递归补取外页所需条款并去重', async t => {
  const source = body.replace('流程公共正文', '- 规则 [R-00] 所有页面共用本规则。[来源:S-00]')
    .replace('登记页局部规则','- 动作 [A-01] 移交核对。[规则:R-00] [规则:R-01] [交接页:check]')
    .replace('核对页局部规则', [
      '- 规则 [R-01] 跨页显示核对结果。[规则:R-02] [规则:R-00] [来源:S-01]',
      '- 规则 [R-02] 校验核对数量。[规则:R-01] [来源:S-02]',
      '- 规则 [R-03] 不相关条款体积很大。[来源:S-03]'
    ].join('\n'));
  const { workspace, page } = await project(t,source);
  const view = await readSpecification(workspace,page);
  assert.match(view.html,/href="#prototype-spec-rule-R-01" data-spec-section="page:check"/u);
  assert.match(view.html,/href="#prototype-spec-rule-R-00" data-spec-section="flow"/u);
  assert.match(view.html,/data-spec-section="page:check"[^>]*>\[交接页:check\]/u);
  const other = await readSpecification(workspace,page,{section:'page:check'});
  assert.match(other.html,/id="prototype-spec-rule-R-01"/u);
  const context = await readSpecification(workspace,page,{section:'context'});
  for (const term of ['所有页面共用本规则','跨页显示核对结果','校验核对数量']) {
    assert.equal(context.html.split(term).length,2,term);
  }
  assert.doesNotMatch(context.html,/不相关条款体积很大/u);
});

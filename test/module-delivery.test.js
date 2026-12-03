'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');

const cli = path.join(__dirname, '..', 'bin', 'prototype.js');
const spec = 'specs/module.md';
const sourceText = '已登记的独立动作：保存登记。\n当前决定：保存后显示登记结果。\n';
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const { loadWorkspace } = require('../core/workspace');
const body = [
  '# 登记模块', '', '## 1. 功能概述', '经办人保存登记。', '',
  '## 2. 业务流程与权限', '- 规则 [R-01] 保存后显示登记结果。[来源:S-01]', '',
  '## 3. 页面与操作规则', '### 3.1 登记 [page:record]',
  '- 动作 [A-01] 经办人点击保存后读取登记结果。[规则:R-01] [标注:save]', '',
  '## 4. 验收条件', '### 4.1 正常登记 [page:record]',
  '- 验收 [AC-01] 填完必填项并保存，页面显示该次登记结果。[规则:R-01]', '',
  '## 交互标注点', '### [page:record]', '',
  '| ID | 名称 | 操作说明 | 预期结果 |', '| --- | --- | --- | --- |',
  '| save | 保存 | 填完后点击保存 | 显示登记结果 |', ''
].join('\n');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'prototype-delivery-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const folder of ['pages', 'specs', 'review']) fs.mkdirSync(path.join(root, folder));
  const write = (name, data) => fs.writeFileSync(path.join(root, name), data);
  function register(scope, migration = 'none') {
    const manifest = JSON.parse(fs.readFileSync(path.join(root, 'prototype.json')));
    manifest.deliveryScopes = { [spec]: { migration, scope: [{ file: 'review/scope.json', sha256: sha(scope) }] } };
    write('prototype.json', JSON.stringify(manifest));
  }
  write('prototype.json', JSON.stringify({ schemaVersion: 1, title: '登记', pages: [
    { id: 'record', title: '登记', entry: 'pages/record.html', spec }
  ] }));
  write('pages/record.html', '<link rel="stylesheet" href="/_prototype/ui.css"><script defer src="/_prototype/drawer.js"></script><button data-interaction-id="save">保存</button>');
  write(spec, body);
  write('review/decision.txt', sourceText);
  const ledger = JSON.stringify({ requirements: [
    { page: 'record', id: 'A-01', title: '保存登记', acceptance: [{ id: 'AC-01', text: '显示本次结果' }] }
  ] });
  write('review/scope.json', ledger);
  register(ledger);
  const receipt = {
    spec, revision: sha(body), author: 'designer', reviewer: 'independent-reviewer', verdict: '通过',
    pages: ['record'], actions: [{ page: 'record', id: 'A-01' }], checks: '页面静检 + 登记行为复核',
    scope: [{ file: 'scope.json', sha256: sha(ledger) }],
    sources: [{ id: 'S-01', file: 'decision.txt', sha256: sha(sourceText), kind: '已确认要求',
      line: 2, quote: '当前决定：保存后显示登记结果。' }],
    rules: [{ id: 'R-01', verdict: '通过', reason: '现行决定明确规定显示结果。', sources: ['S-01'] }]
  };
  const reviewPath = 'review/result.json';
  function reviewSections() {
    const { inspectDeliveryOutline } = require('../core/module-delivery');
    const ws = loadWorkspace(root);
    const outline = inspectDeliveryOutline(ws, ws.pages.get('record'));
    receipt.scopeRevision = outline.scopeRevision;
    receipt.sections = outline.sections.map(part => ({
      id: part.id, sha256: part.sha256, verdict: '通过', reason: '受检范围 ' + part.title + ' 已回读本次决定及实际操作。'
    }));
  }
  reviewSections();
  function check(review = receipt, name = reviewPath) {
    if (review) write(name, JSON.stringify(review));
    const args = [cli, 'verify-delivery', '--workspace', root, '--page', 'record'];
    if (review) args.push('--review', name);
    const run = spawnSync(process.execPath, args, { encoding: 'utf8' });
    return { code: run.status, log: run.stdout + run.stderr };
  }
  return { check, receipt, write, root, register, reviewSections };
}

function blocked(outcome, pattern) {
  assert.equal(outcome.code, 1, outcome.log);
  assert.match(outcome.log, pattern);
}

test('正式交付绑定来源、覆盖、锚点和独立复核到唯一规格版本', t => {
  const f = fixture(t);
  const out = f.check();
  assert.equal(out.code, 0, out.log);
  assert.match(out.log, /通过/u);
});

test('旧页面校验可通过的单标注样本缺少正式章节及审核时阻断交付', t => {
  const f = fixture(t);
  f.write(spec, '# 登记\n\n规则只见于旧代码。\n\n' + body.slice(body.indexOf('## 交互标注点')).replace('### [page:record]\n', ''));
  const previewCheck = spawnSync(process.execPath, [cli, 'verify', '--workspace', f.root], { encoding: 'utf8' });
  assert.equal(previewCheck.status, 0, previewCheck.stderr);
  blocked(f.check(null), /模块|章节|独立复核/u);
  f.write(spec, body);
  blocked(f.check(null), /独立复核/u);
});

test('可访问但不适用的历史实现、失效位置或指纹均不能支撑正式规则', t => {
  const { check, receipt, write } = fixture(t);
  const evidence = receipt.sources[0];
  evidence.kind = '历史参考';
  blocked(check(), /R-01.*已确认/u);
  evidence.kind = '已确认要求';
  evidence.line = 1;
  blocked(check(), /S-01.*位置/u);
  evidence.line = 2;
  write('review/decision.txt', sourceText + '更新来源。');
  blocked(check(), /S-01.*指纹/u);
});

test('同一编写者自审、存疑、未复核及规格换版阻断交付', t => {
  const { check, receipt, write } = fixture(t);
  receipt.reviewer = receipt.author;
  blocked(check(), /独立/u);
  receipt.reviewer = 'independent-reviewer';
  receipt.rules[0].verdict = '存疑';
  blocked(check(), /R-01.*存疑/u);
  receipt.rules = [];
  blocked(check(), /R-01/u);
  write(spec, body.replace('经办人保存登记。', '经办人保存本次登记。'));
  blocked(check(), /版本|指纹/u);
});

test('实际动作、规则、验收和控件的引用必须成链', t => {
  const { check, receipt, write } = fixture(t);
  const replace = (from, to) => {
    const next = body.replace(from, to);
    write(spec, next);
    receipt.revision = sha(next);
  };
  replace('[标注:save]', '[标注:other]');
  blocked(check(), /other/u);
  replace('结果。[规则:R-01]', '结果。[规则:R-99]');
  blocked(check(), /R-99/u);
  replace('## 3.', '- 规则 [R-02] 新规则。[来源:S-01]\n\n## 3.');
  blocked(check(), /R-02/u);
  replace('- 验收 [AC-01]', '已移除验收');
  blocked(check(), /验收/u);
  write(spec, body);
  receipt.revision = sha(body);
  receipt.actions = [{ page: 'record', id: 'A-01' }, { page: 'record', id: 'A-02' }];
  blocked(check(), /A-02/u);
});

test('审核回执不能放在可预览的公共资源目录', t => {
  const { check, receipt } = fixture(t);
  blocked(check(receipt, 'pages/review.json'), /公开|预览/u);
});

test('正文与审核范围一起删除动作时，独立台账仍能定位待补的已登记动作', t => {
  const { check, receipt, write, register } = fixture(t);
  const ledger = JSON.stringify({ actions: [
    { page: 'record', id: 'A-01' }, { page: 'record', id: 'A-02' }
  ] });
  write('review/scope.json', ledger);
  register(ledger);
  receipt.scope[0].sha256 = sha(ledger);
  blocked(check(), /A-02/u);
});

test('迁移保留每个控件的原字段名、类型、值、条件、原位置和等义标准字段', t => {
  const { check, receipt, write, register, reviewSections } = fixture(t);
  const notes = ['save', 'cancel'].map((id, index) => ({
    name: '统计口径', value: { 值: index + 1, 单位: '次' }, condition: '可编辑', source: '旧清单 ' + id
  }));
  const original = notes.map(note => JSON.stringify(note)).concat('旧登记页 save 的控件标题为保存。').join('\n');
  write('review/original.txt', original);
  const legacyAnnotations = ['save', 'cancel'].map((id, index) => {
    receipt.sources.push({ id: 'OLD-' + id, kind: '历史参考', file: 'original.txt',
      sha256: sha(original), line: index + 1, quote: JSON.stringify(notes[index]) });
    return { page: 'record', id, code: 'A0' + (index + 1), fields: [
      { ...notes[index], sourceId: 'OLD-' + id, target: '扩展备注' }
    ] };
  });
  receipt.sources.push({ id: 'OLD-title', kind: '历史参考', file: 'original.txt',
    sha256: sha(original), line: 3, quote: '旧登记页 save 的控件标题为保存。' });
  legacyAnnotations[0].fields.push({ name: '控件标题', value: '保存', condition: '',
    source: '旧登记页 save 的控件标题', sourceId: 'OLD-title', target: '名称' });
  const scope = JSON.stringify({ actions: [{ page: 'record', id: 'A-01' }], legacyAnnotations });
  write('review/scope.json', scope);
  register(scope, 'baseline');
  receipt.scope[0].sha256 = sha(scope);
  write('pages/record.html', '<link rel="stylesheet" href="/_prototype/ui.css"><script defer src="/_prototype/drawer.js"></script><button data-interaction-id="save">保存</button><button data-interaction-id="cancel">取消</button>');
  function migrate(first, second) {
    const details = (id, note) => note ? '\n#### ' + id + '\n- 扩展备注：\n~~~json\n' + JSON.stringify([note]) + '\n~~~\n' : '';
    const next = body.replace('[标注:save]', '[标注:save] [标注:cancel]')
      .replace('| ID | 名称', '| 标注编码 | ID | 名称')
      .replace('| --- | --- | --- | --- |', '| --- | --- | --- | --- | --- |')
      .replace('| save |', '| A01 | save |') +
      '| A02 | cancel | 取消 | 点击取消 | 返回 |\n' + details('save', first) + details('cancel', second);
    write(spec, next);
    receipt.revision = sha(next);
    reviewSections();
  }
  migrate(...notes);
  const first = check();
  assert.equal(first.code, 0, first.log);
  migrate(notes[1], notes[0]);
  blocked(check(), /save.*统计口径/u);
  migrate({ ...notes[0], value: '1' }, notes[1]);
  blocked(check(), /save.*统计口径/u);
  migrate(null, notes[1]);
  blocked(check(), /save.*统计口径/u);
});

test('他页规则须有显式交接，标注的显式规则须与其控件及动作相符', t => {
  const { check, receipt, write, register, reviewSections } = fixture(t);
  write('prototype.json', JSON.stringify({ schemaVersion: 1, title: '登记', pages: [
    { id: 'record', title: '登记', entry: 'pages/record.html', spec },
    { id: 'view', title: '读取', entry: 'pages/view.html', spec }
  ] }));
  write('pages/view.html', '<link rel="stylesheet" href="/_prototype/ui.css"><script defer src="/_prototype/drawer.js"></script><button data-interaction-id="view-outcome">读取结果</button>');
  const ledger = JSON.stringify({ actions: [{ page: 'record', id: 'A-01' }, { page: 'view', id: 'A-02' }] });
  write('review/scope.json', ledger);
  register(ledger);
  receipt.scope[0].sha256 = sha(ledger);
  receipt.pages.push('view');
  receipt.actions.push({ page: 'view', id: 'A-02' });
  receipt.rules.push({ id: 'R-02', verdict: '通过', reason: '确认决定明确结果可见。', sources: ['S-01'] });
  const next = body.replace('## 4. 验收条件', [
    '### 3.2 读取 [page:view]', '- 规则 [R-02] 页面显示保存结果。[来源:S-01]',
    '- 动作 [A-02] 点击读取后显示结果。[规则:R-02] [标注:read]', '','## 4. 验收条件'
  ].join('\n')).replace('该次登记结果。[规则:R-01]', '该次登记结果。[规则:R-01] [规则:R-02]') +
  '\n### [page:view]\n\n| ID | 名称 | 操作说明 | 预期结果 |\n| --- | --- | --- | --- |\n| read | 读取 | 点击 | 显示结果 |\n\n#### read\n- 控件ID：view-outcome\n- 规则编号：R-02\n';
  const run = markdown => { write(spec, markdown); receipt.revision = sha(markdown); reviewSections(); return check(); };
  blocked(run(next), /R-02.*交接/u);
  const handoff = next.replace('该次登记结果。[规则:R-01]', '该次登记结果。[交接页:view] [规则:R-01]');
  const good = run(handoff);
  assert.equal(good.code, 0, good.log);
  blocked(run(handoff.replace('规则编号：R-02', '规则编号：R-01')), /read.*R-01/u);
});

test('复核记录换成删掉历史字段的台账，正式交付按登记基线阻断', t => {
  const { check, receipt, register, write } = fixture(t);
  const reduced = JSON.stringify({ actions: [{ page: 'record', id: 'A-01' }] });
  const baseline = JSON.stringify({ actions: [{ page: 'record', id: 'A-01' }],
    legacyAnnotations: [{ page: 'record', id: 'save', fields: [{ name: '状态', value: '已登记' }] }] });
  write('review/scope.json', baseline);
  register(baseline, 'baseline');
  write('review/reduced.json', reduced);
  receipt.scope = [{ file: 'reduced.json', sha256: sha(reduced) }];
  blocked(check(), /登记.*台账|台账.*登记/u);
  register(reduced, 'baseline');
  write('review/scope.json', reduced);
  receipt.scope = [{ file: 'scope.json', sha256: sha(reduced) }];
  blocked(check(), /原标注|迁移/u);
});

test('只改规格总指纹不能让新增的无编号正文复用旧逐节审核', t => {
  const { check, receipt, write, reviewSections } = fixture(t);
  const next = body.replace('经办人保存登记。', '经办人保存登记。\n\n| 字段 | 必填 |\n| --- | --- |\n| 名称 | 是 |');
  write(spec, next);
  receipt.revision = sha(next);
  blocked(check(), /章节.*功能概述/u);
  reviewSections();
  const updated = check();
  assert.equal(updated.code, 0, updated.log);
});

test('登记台账与回执引用一起换版时，旧审核仍绑定原迁移范围', t => {
  const { check, receipt, write, register, reviewSections } = fixture(t);
  const actions = [{ page: 'record', id: 'A-01' }];
  const legacyAnnotations = [{ page: 'record', id: 'save', fields: [{
    name: '原控件名', value: '保存', target: '名称', condition: '', source: '旧标注 save', sourceId: 'OLD'
  }] }];
  const original = '旧标注 save 的原控件名为保存。';
  write('review/old.txt', original);
  receipt.sources.push({ id: 'OLD', file: 'old.txt', sha256: sha(original), kind: '历史参考', line: 1, quote: original });
  const registerScope = (ledger, migration) => {
    const source = JSON.stringify(ledger);
    register(source, migration);
    write('review/scope.json', source);
    receipt.scope[0].sha256 = sha(source);
  };
  registerScope({ actions, legacyAnnotations }, 'baseline');
  reviewSections();
  const before = check();
  assert.equal(before.code, 0, before.log);
  registerScope({ actions }, 'none');
  blocked(check(), /受审基线|范围指纹/u);
  reviewSections();
  const after = check();
  assert.equal(after.code, 0, after.log);
});

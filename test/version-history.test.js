'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { compareSnapshots, createHistory, freezeVersion, reviseVersion } = require('../core/version-history');

const annotation = (id, name, notes = []) => ({
  page: 'record', id, name, extensionNotes: notes
});
const snapshot = (markdown, annotations) => ({ markdown, annotations });

test('无历史基线时保留快照并明确无法判断新增', () => {
  const first = snapshot('正文', [annotation('save', '保存')]);
  const history = reviseVersion(createHistory('training'), {
    mode: 'new', id: 'v1', title: '第一版', snapshot: first
  });
  assert.equal(history.versions[0].changes.baselineKnown, false);
  assert.deepEqual(history.versions[0].changes.added, []);
  first.annotations[0].name = '改变输入';
  assert.equal(history.versions[0].snapshot.annotations[0].name, '保存');
});

test('连续更新草稿一直对比上一版并保留退出标注的完整字段', () => {
  const notes = [{ name: '口径', value: { unit: '次' }, condition: '编辑时', source: '旧表第3行' }];
  const before = snapshot('第一版', [annotation('save', '保存', notes), annotation('delete', '删除')]);
  let history = reviseVersion(createHistory('training'), { mode: 'new', id: 'v1', title: '第一版', snapshot: before });
  history = freezeVersion(history, { id: 'v1', evidence: '测试基准记录 T-1' });
  history = reviseVersion(history, {
    mode: 'new', id: 'v2', title: '第二版',
    snapshot: snapshot('第二版初稿', [annotation('save', '暂存', notes), annotation('create', '创建')])
  });
  history = reviseVersion(history, {
    mode: 'update', snapshot: snapshot('第二版终稿', [annotation('save', '保存并提交', notes), annotation('create', '创建')])
  });
  const { changes, baseId } = history.versions[1];
  assert.equal(baseId, 'v1');
  assert.equal(changes.modified[0].before.name, '保存');
  assert.equal(changes.modified[0].after.name, '保存并提交');
  assert.deepEqual(changes.modified[0].after.extensionNotes, notes);
  assert.equal(changes.added[0].after.id, 'create');
  assert.equal(changes.retired[0].before.id, 'delete');
  assert.equal(changes.documentChanged, true);
  assert.equal(history.versions[0].snapshot.markdown, '第一版');
});

test('按页面和稳定 ID 比较，保留独立控件和扩展字段的变化', () => {
  const previous = snapshot('相同', [annotation('save', '保存', [{ name: '状态', value: 1, condition: '', source: '表' }])]);
  const next = snapshot('相同', [
    annotation('save', '保存', [{ name: '状态', value: '1', condition: '', source: '表' }]),
    { ...annotation('save', '核对'), page: 'check' }
  ]);
  const diff = compareSnapshots(previous, next);
  assert.equal(diff.documentChanged, false);
  assert.equal(diff.modified.length, 1);
  assert.equal(diff.added[0].after.page, 'check');
  assert.equal(diff.modified[0].before.extensionNotes[0].value, 1);
  assert.equal(diff.modified[0].after.extensionNotes[0].value, '1');
  assert.throws(() => compareSnapshots(previous, snapshot('', [next.annotations[0], next.annotations[0]])), /重复/u);
});

test('冻结后保护版本及基线，不接受重复编号或缺失状态依据', () => {
  const current = snapshot('正文', []);
  let history = reviseVersion(createHistory('training'), { mode: 'new', id: 'v1', title: '第一版', snapshot: current });
  const next = reviseVersion(history, { mode: 'new', id: 'v2', title: '第二版', snapshot: current });
  assert.equal(next.versions[0].status, 'frozen');
  assert.equal(next.versions[0].evidence, '选择新建版本时固定');
  assert.equal(next.versions[1].baseId, 'v1');
  assert.equal(history.versions[0].status, 'draft');
  assert.throws(() => freezeVersion(history, { id: 'v1', evidence: '' }), /依据/u);
  history = freezeVersion(history, { id: 'v1', evidence: '测试确认' });
  assert.throws(() => reviseVersion(history, { mode: 'update', snapshot: current }), /不可更新/u);
  assert.throws(() => reviseVersion(history, { mode: 'new', id: 'v1', title: '重复', snapshot: current }), /重复/u);
  assert.equal(history.versions[0].status, 'frozen');
});

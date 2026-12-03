'use strict';
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const gate = require('../core/git-version-gate');

function repository(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'version-gate-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  git('init', '-q');
  git('config', 'user.email', 'test@example.invalid');
  git('config', 'user.name', 'Test');
  return { root, git };
}

test('每次提交新建唯一确认记录，历史记录保持原样', t => {
  const { root, git } = repository(t);
  fs.writeFileSync(path.join(root, 'a'), 'first');
  git('add', 'a');
  const before = gate.prepare(root, 'records');
  assert.equal(before.head, null);
  assert.match(before.diff, /first/);
  const first = gate.confirm(root, 'records', before.fingerprint, 'new', '首版');
  gate.verify(root, 'records');
  git('commit', '-qm', 'first');
  gate.verifyCommit(root, 'HEAD', 'records');
  fs.writeFileSync(path.join(root, 'a'), 'second');
  git('add', 'a');
  const second = gate.confirm(root, 'records', gate.prepare(root, 'records').fingerprint, 'update', '续改');
  assert.notEqual(first.recordPath, second.recordPath);
  git('commit', '-qm', 'second');
  gate.verifyCommit(root, 'HEAD', 'records');
  assert.equal(fs.existsSync(path.join(root, first.recordPath)), true);
});

test('遗漏、重复、修改历史记录以及确认后变动都会阻断', t => {
  const { root, git } = repository(t);
  fs.writeFileSync(path.join(root, 'a'), 'first');
  git('add', 'a');
  assert.throws(() => gate.verify(root, 'records'), /确认记录/);
  const first = gate.confirm(root, 'records', gate.prepare(root, 'records').fingerprint, 'new', '首版');
  fs.writeFileSync(path.join(root, 'records', 'extra.json'), '{}');
  git('add', 'records/extra.json');
  assert.throws(() => gate.verify(root, 'records'), /只新增一条/);
  git('reset', '-q', '--', 'records/extra.json');
  git('commit', '-qm', 'first');
  fs.writeFileSync(path.join(root, 'a'), 'second');
  git('add', 'a');
  fs.writeFileSync(path.join(root, first.recordPath), '人工修改');
  git('add', first.recordPath);
  assert.throws(() => gate.confirm(root, 'records', gate.prepare(root, 'records').fingerprint, 'update', '续改'), /暂存/);
  assert.throws(() => gate.verify(root, 'records'), /只新增一条/);
});

test('锁及符号链接防止冲突与越界', t => {
  const { root, git } = repository(t);
  fs.writeFileSync(path.join(root, 'a'), 'a');
  git('add', 'a');
  const token = gate.prepare(root, 'records').fingerprint;
  fs.writeFileSync(path.join(root, '.git', 'prototype-version-confirm.lock'), 'occupied');
  assert.throws(() => gate.confirm(root, 'records', token, 'new', '确认'), /确认.*进行/);
  fs.unlinkSync(path.join(root, '.git', 'prototype-version-confirm.lock'));
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'version-outside-'));
  t.after(() => fs.rmSync(outside, { recursive: true, force: true }));
  try { fs.symlinkSync(outside, path.join(root, 'escape'), 'junction'); }
  catch (error) { t.skip('系统无法建立目录链接：' + error.code); return; }
  const escapeToken = gate.prepare(root, 'escape').fingerprint;
  assert.throws(() => gate.confirm(root, 'escape', escapeToken, 'new', '确认'), /链接/);
});

test('确认目录仅接受直接子级 UUID 普通文件', t => {
  const { root, git } = repository(t);
  fs.writeFileSync(path.join(root, 'a'), 'first');
  git('add', 'a');
  const confirmed = gate.confirm(root, 'records', gate.prepare(root, 'records').fingerprint, 'new', '首版');
  const saved = fs.readFileSync(path.join(root, confirmed.recordPath));
  git('reset', '-q', '--', confirmed.recordPath);
  fs.mkdirSync(path.join(root, 'records', 'nested'));
  fs.writeFileSync(path.join(root, 'records', 'nested', path.basename(confirmed.recordPath)), saved);
  git('add', 'records/nested');
  assert.throws(() => gate.verify(root, 'records'), /UUID/);
  git('reset', '-q', '--', 'records/nested');
  fs.writeFileSync(path.join(root, 'records', 'manual.json'), saved);
  git('add', 'records/manual.json');
  assert.throws(() => gate.verify(root, 'records'), /UUID/);
});

test('暂存完成后发生错误时安全撤销本次新增记录', t => {
  const { root, git } = repository(t);
  fs.writeFileSync(path.join(root, 'a'), 'first');
  git('add', 'a');
  const token = gate.prepare(root, 'records').fingerprint;
  const recordDirectory = path.join(fs.realpathSync.native(root), 'records') + path.sep;
  const read = fs.readFileSync;
  let count = 0;
  fs.readFileSync = function (file, ...args) {
    if (typeof file === 'string' && file.startsWith(recordDirectory) && file.endsWith('.json')) {
      count += 1;
      if (count === 2) throw new Error('模拟暂存后读取失败');
    }
    return read.call(this, file, ...args);
  };
  try {
    assert.throws(() => gate.confirm(root, 'records', token, 'new', '确认'), /模拟暂存后/);
  } finally {
    fs.readFileSync = read;
  }
  assert.equal(git('diff', '--cached', '--name-only', '--', 'records'), '');
  assert.deepEqual(fs.readdirSync(path.join(root, 'records')), []);
  assert.equal(git('diff', '--cached', '--name-only', '--', 'a'), 'a');
});

test('确认后篡改版本内容并重算校验和仍被本地票据阻断', t => {
  const { root, git } = repository(t);
  fs.writeFileSync(path.join(root, 'a'), 'first');
  git('add', 'a');
  const data = gate.confirm(root, 'records', gate.prepare(root, 'records').fingerprint, 'new', '首版', { feature: 'v1' });
  const file = path.join(root, data.recordPath);
  const altered = JSON.parse(fs.readFileSync(file));
  altered.versions.feature = 'v2';
  delete altered.checksum;
  altered.checksum = createHash('sha256').update(JSON.stringify(altered)).digest('hex');
  fs.writeFileSync(file, JSON.stringify(altered));
  git('add', data.recordPath);
  assert.throws(() => gate.verify(root, 'records'), /票据/);
});

test('人工确认票据绑定实际暂存索引', t => {
  const { root, git } = repository(t);
  fs.writeFileSync(path.join(root, 'a'), 'first');
  git('add', 'a');
  gate.confirm(root, 'records', gate.prepare(root, 'records').fingerprint, 'new', '首版');
  const alternate = path.join(root, '.git', 'other-index');
  fs.copyFileSync(path.join(root, '.git', 'index'), alternate);
  const previous = process.env.GIT_INDEX_FILE;
  process.env.GIT_INDEX_FILE = alternate;
  try { assert.throws(() => gate.verify(root, 'records'), /票据/); }
  finally {
    if (previous === undefined) delete process.env.GIT_INDEX_FILE;
    else process.env.GIT_INDEX_FILE = previous;
  }
  assert.equal(gate.verify(root, 'records').comment, '首版');
});

test('启用 CRLF 转换时确认记录暂存与票据保持一致', t => {
  const { root, git } = repository(t);
  git('config', 'core.autocrlf', 'true');
  fs.writeFileSync(path.join(root, 'a'), 'first');
  git('add', 'a');
  gate.confirm(root, 'records', gate.prepare(root, 'records').fingerprint, 'new', '首版');
  assert.equal(gate.verify(root, 'records').comment, '首版');
});

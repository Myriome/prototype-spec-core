'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { inspectStagedVersions } = require('../core/version-staged');
const { currentTarget, previousHistories, buildHistories, inspectVersionChanges,
  verifyVersionContents } = require('../core/version-workflow');
const gate = require('../core/git-version-gate');

test('暂存规格形成版本并累计对比基线，确认记录与两次真实提交对应', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'version-flow-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const alternateRoot = process.platform === 'win32'
    ? root.replace(/^[A-Z](?=:)/iu, drive => drive === drive.toUpperCase() ? drive.toLowerCase() : drive.toUpperCase())
    : root;
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  git('init', '-q');
  git('config', 'user.name', 'test');
  git('config', 'user.email', 'test@example.invalid');
  fs.mkdirSync(path.join(root, 'pages'));
  fs.mkdirSync(path.join(root, 'specs'));
  assert.throws(() => gate.prepare(path.join(root, 'pages'), '.versions'), /仓库根目录/u);
  fs.writeFileSync(path.join(root, 'prototype.json'), JSON.stringify({
    schemaVersion: 1, title: '样本',
    pages: [{ id: 'one', title: '登记', entry: 'pages/one.html', spec: 'specs/one.md' }]
  }));
  fs.writeFileSync(path.join(root, 'pages/one.html'), '<button data-interaction-id="save">保存</button>');
  const spec = value => '# 登记\n\n## 交互标注点\n\n| ID | 名称 | 操作说明 | 预期结果 |\n| --- | --- | --- | --- |\n| save | 保存 | 点击 | ' + value + ' |\n';
  fs.writeFileSync(path.join(root, 'specs/one.md'), spec('显示成功'));
  git('add', '.');
  let analysis = await inspectStagedVersions(root);
  let history = buildHistories({}, analysis, 'new', { 'specs/one.md': { id: 'v1', title: '登记' } });
  const first = gate.prepare(alternateRoot, '.versions');
  gate.confirm(alternateRoot, '.versions', first.fingerprint, 'new', '建立首版', history);
  gate.verify(root, '.versions');
  git('commit', '-qm', 'first');
  assert.equal(previousHistories(root, '.versions')['specs/one.md'].versions[0].id, 'v1');
  fs.writeFileSync(path.join(root, 'specs/one.md'), spec('显示完成'));
  git('add', 'specs/one.md');
  analysis = await inspectStagedVersions(root);
  history = buildHistories(previousHistories(root, '.versions'), analysis, 'update', {});
  assert.equal(history['specs/one.md'].versions.length, 1);
  assert.equal(history['specs/one.md'].versions[0].snapshot.annotations[0].expected, '显示完成');
  const record = gate.confirm(root, '.versions', gate.prepare(root, '.versions').fingerprint, 'update', '修改反馈', history);
  await verifyVersionContents(root, '.versions', currentTarget(root), record);
  const tampered = structuredClone(record);
  tampered.versions['specs/one.md'].versions[0].snapshot.annotations[0].expected = '未确认结果';
  await assert.rejects(verifyVersionContents(root, '.versions', currentTarget(root), tampered), /快照.*不一致/u);
  gate.verify(root, '.versions');
  git('commit', '-qm', 'second');
  assert.equal(previousHistories(root, '.versions')['specs/one.md'].versions[0].snapshot.annotations[0].expected, '显示完成');
  gate.verifyCommit(root, 'HEAD', '.versions');
  const cli = path.resolve(__dirname, '../bin/version-commit.js');
  const run = (command, ...args) => execFileSync(process.execPath, [cli, command, alternateRoot, ...args], {
    cwd: root, encoding: 'utf8', stdio: 'pipe'
  });
  assert.match(run('check-commit'), /通过/u);
  assert.match(run('install-hook'), /已安装/u);
  assert.match(execFileSync(process.execPath, [cli, 'install-hook', root], { encoding: 'utf8' }), /已安装/u);
  const acceptedBase = git('rev-parse', 'HEAD');
  fs.writeFileSync(path.join(root, 'shared.js'), '未登记的公共代码');
  git('add', 'shared.js');
  await assert.rejects(inspectVersionChanges(root, '.versions', currentTarget(root)), /shared\.js/u);
  assert.throws(() => git('commit', '-qm', '未确认'), /确认记录/u);
  fs.writeFileSync(path.join(root, 'version-impact.json'), JSON.stringify({
    'shared.js': { modules: ['specs/one.md'], reason: '登记页共用脚本' }
  }));
  git('add', 'version-impact.json');
  analysis = await inspectVersionChanges(root, '.versions', currentTarget(root));
  assert.deepEqual(analysis.modules[0].mappedPaths, ['shared.js']);
  const latest = previousHistories(root, '.versions');
  assert.throws(() => buildHistories(latest, analysis, 'no-change', {}), /版本操作/u);
  history = buildHistories(latest, analysis, 'new', { 'specs/one.md': { id: 'v2', title: '登记脚本更新' } });
  gate.confirm(root, '.versions', gate.prepare(root, '.versions').fingerprint, 'new', '登记功能脚本更新', history);
  git('commit', '-qm', 'third');
  assert.match(run('check-commit'), /通过/u);
  assert.match(run('check-range', '.versions', acceptedBase, 'HEAD'), /已检查 1 个提交/u);
  fs.writeFileSync(path.join(root, 'shared.js'), '未经确认的修改');
  git('add', 'shared.js');
  git('commit', '--no-verify', '-qm', 'skip-local-hook');
  assert.throws(() => run('check-range', '.versions', acceptedBase, 'HEAD'), /确认记录/u);
});

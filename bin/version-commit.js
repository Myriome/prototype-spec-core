#!/usr/bin/env node
'use strict';

const path = require('node:path');
const fs = require('node:fs');
const readline = require('node:readline/promises');
const { stdin, stdout } = require('node:process');
const gate = require('../core/git-version-gate');
const { git, currentTarget, previousHistories, inspectVersionChanges, buildHistories,
  verifyVersionContents } = require('../core/version-workflow');
const { compareSnapshots } = require('../core/version-history');

function changeTable(changes, date) {
  if (!changes.baselineKnown) return '此前无已确认版本，首次记录完整快照。';
  const describe = annotation => annotation ? JSON.stringify(annotation) : '—';
  const cell = value => value.replaceAll('|', '\\|').replace(/\r?\n/gu, ' ');
  const rows = ['| 日期 | 修改内容 | 修改前 | 修改后 |', '| --- | --- | --- | --- |'];
  for (const [kind, items] of [['新增', changes.added], ['修改', changes.modified], ['退出', changes.retired]]) {
    for (const { before, after } of items) {
      const item = after ?? before;
      rows.push('| ' + [date, kind + ' ' + item.page + ' / ' + item.id, describe(before), describe(after)].map(cell).join(' | ') + ' |');
    }
  }
  if (changes.documentChanged) rows.push('| ' + date + ' | 规格正文 | 上一版本正文 | 本次暂存正文，详见文件差异 |');
  return rows.length > 2 ? rows.join('\n') : '规格正文和交互标注无变化，核对关联文件的变更说明。';
}

function installHook(root, recordPath) {
  if (path.resolve(git(root, ['rev-parse', '--show-toplevel']).trim()) !== root) {
    throw new Error('请指定 Git 仓库根目录');
  }
  const parent = path.resolve(root, git(root, ['rev-parse', '--git-path', 'hooks']).trim());
  if (!fs.existsSync(parent)) fs.mkdirSync(parent, { recursive: true });
  const hook = path.join(parent, 'pre-commit');
  const quote = value => "'" + value.replaceAll("'", "'\\''") + "'";
  const command = [process.execPath, __filename, 'check', root, recordPath]
    .map(value => quote(value.replaceAll('\\', '/'))).join(' ');
  const script = '#!/bin/sh\nexec ' + command + '\n';
  try { fs.writeFileSync(hook, script, { flag: 'wx', mode: 0o755 }); }
  catch (error) {
    if (error.code !== 'EEXIST' || fs.lstatSync(hook).isSymbolicLink() || fs.readFileSync(hook, 'utf8') !== script) {
      throw new Error('无法安装提交钩子，须保留已有文件：' + hook, { cause: error });
    }
  }
  console.log('提交检查已安装：' + hook);
}

async function checkCommit(root, directory, revision) {
  const commit = git(root, ['rev-parse', '--verify', '--end-of-options', revision + '^{commit}']).trim();
  const record = gate.verifyCommit(root, commit, directory);
  const tree = git(root, ['rev-parse', commit + '^{tree}']).trim();
  await verifyVersionContents(root, directory, { head: record.head, tree }, record);
}

async function main() {
  const [command, directory, recordPath = '.versions', commit, last] = process.argv.slice(2);
  if (!command || !directory || !/^[.a-zA-Z0-9_-]+$/u.test(recordPath) || ['.', '..', '.git'].includes(recordPath.toLowerCase())) {
    throw new Error('用法：node bin/version-commit.js preview|review|install-hook|check|check-commit|check-range <仓库根目录> [.versions] [提交或起点] [终点]');
  }
  const root = path.resolve(directory);
  if (command === 'check') {
    const target = currentTarget(root);
    const record = gate.verify(root, recordPath);
    if (record.head !== target.head) throw new Error('提交基准已变化');
    await verifyVersionContents(root, recordPath, target, record);
    const current = currentTarget(root);
    if (current.head !== target.head || current.tree !== target.tree) throw new Error('检查期间暂存内容已变化');
    console.log('已确认的暂存内容通过检查。');
    return;
  }
  if (command === 'check-commit') {
    await checkCommit(root, recordPath, commit || 'HEAD');
    console.log('已确认的提交内容通过检查。');
    return;
  }
  if (command === 'check-range') {
    if (!commit || !last) throw new Error('请提供检查起点和终点提交');
    const resolve = revision => git(root, ['rev-parse', '--verify', '--end-of-options', revision + '^{commit}']).trim();
    const from = resolve(commit);
    const to = resolve(last);
    git(root, ['merge-base', '--is-ancestor', from, to]);
    const commits = git(root, ['rev-list', '--reverse', from + '..' + to]).split(/\s+/u).filter(Boolean);
    for (const id of commits) await checkCommit(root, recordPath, id);
    console.log('已检查 ' + commits.length + ' 个提交。');
    return;
  }
  if (command === 'install-hook') return installHook(root, recordPath);
  if (!['review', 'preview'].includes(command)) throw new Error('未知命令：' + command);
  if (command === 'review' && (!stdin.isTTY || !stdout.isTTY)) throw new Error('请在交互终端由确认人操作。');
  const draft = gate.prepare(root, recordPath);
  if (!draft.files.length) throw new Error('暂存区没有需要确认的更改。');
  const target = currentTarget(root);
  if (target.head !== draft.head) throw new Error('提交基准已变化');
  const analysis = await inspectVersionChanges(root, recordPath, target);
  const histories = previousHistories(root, recordPath, target.head);
  console.log('受影响模块\n' + JSON.stringify(analysis.modules.map(({ moduleId, changes, diagnostics, mappedPaths }) =>
    ({ moduleId, changes, diagnostics, mappedPaths })), null, 2));
  console.log('暂存变更\n' + draft.diff);
  console.log('确认指纹 ' + draft.fingerprint);
  if (command === 'preview') return;
  const prompt = readline.createInterface({ input: stdin, output: stdout });
  try {
    const mode = (await prompt.question('选择 1 更新最近版本，2 生成新版本，3 无功能版本变化：')).trim();
    const selected = { '1': 'update', '2': 'new', '3': 'no-change' }[mode];
    if (!selected) throw new Error('未选择版本操作');
    if (selected === 'no-change' && analysis.modules.length) throw new Error('已发现模块变化，请更新或新建版本');
    if (selected !== 'no-change' && !analysis.modules.length) throw new Error('没有可识别的模块变更，无法生成版本');
    const choices = Object.create(null);
    const date = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai',
      year: 'numeric', month: 'long', day: 'numeric' }).format();
    for (const module of analysis.modules) {
      if (!module.after) throw new Error(module.moduleId + ' 规格退出须先核定');
      const previous = histories[module.moduleId];
      const latest = previous?.versions?.at(-1);
      if (selected === 'update' && (!latest || latest.status !== 'draft')) {
        throw new Error(module.moduleId + ' 没有可更新的草稿版本，请新建版本');
      }
      const base = selected === 'update' ? previous.versions.at(-2)?.snapshot ?? null : latest?.snapshot ?? null;
      console.log('版本变更 ' + module.moduleId + '（日期为本次审核日期）\n' + changeTable(compareSnapshots(base, module.after), date));
      choices[module.moduleId] = { date };
      if (selected === 'new') {
        const id = (await prompt.question(module.moduleId + ' 新版本编号：')).trim();
        const title = (await prompt.question(module.moduleId + ' 新版本名称：')).trim();
        choices[module.moduleId] = { id, title, date };
      }
    }
    const nextHistories = selected === 'no-change' ? histories :
      buildHistories(histories, analysis, selected, choices);
    const description = (await prompt.question('输入本次确认的变更说明：')).trim();
    if (!description) throw new Error('变更说明不能为空');
    const approval = (await prompt.question('确认上述暂存内容和版本操作？输入 确认 后继续：')).trim();
    if (approval !== '确认') throw new Error('未确认提交内容');
    const reviewed = currentTarget(root);
    if (reviewed.head !== target.head || reviewed.tree !== target.tree) throw new Error('确认期间暂存内容已变化');
    const record = gate.confirm(root, recordPath, draft.fingerprint, selected, description, nextHistories);
    console.log('确认记录已写入暂存区：' + record.recordPath);
  } finally {
    prompt.close();
  }
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });

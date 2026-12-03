'use strict';

const { spawnSync } = require('node:child_process');
const { isDeepStrictEqual } = require('node:util');
const { createHistory, reviseVersion } = require('./version-history');
const { inspectStagedVersions } = require('./version-staged');

function git(repo, args) {
  const result = spawnSync('git', args, {
    cwd: repo, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, GIT_LITERAL_PATHSPECS: '1' }
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error('Git 读取失败：' + result.stderr.trim());
  return result.stdout;
}

function currentTarget(repo) {
  const result = spawnSync('git', ['rev-parse', '--verify', '-q', 'HEAD'], { cwd: repo, encoding: 'utf8' });
  if (result.error) throw result.error;
  if (![0, 1].includes(result.status)) throw new Error('无法读取 HEAD：' + result.stderr.trim());
  const head = result.status === 0 ? result.stdout.trim() : null;
  return { head, tree: git(repo, ['write-tree']).trim() };
}

function previousHistories(repo, directory, head) {
  if (head === undefined) {
    const result = spawnSync('git', ['rev-parse', '--verify', '-q', 'HEAD'], { cwd: repo, encoding: 'utf8' });
    if (result.error) throw result.error;
    if (result.status === 1) return {};
    if (result.status !== 0) throw new Error('无法读取 HEAD：' + result.stderr.trim());
    head = result.stdout.trim();
  }
  if (head === null) return {};
  const names = git(repo, ['log', '--first-parent', '-1', '--format=', '--name-only', '-z',
    '--diff-filter=A', head, '--', directory + '/']).split('\0').filter(Boolean);
  if (!names.length) return {};
  if (names.length !== 1 || !names[0].startsWith(directory + '/') || !names[0].endsWith('.json')) {
    throw new Error('无法确定最近的版本确认记录');
  }
  let record;
  const raw = git(repo, ['show', head + ':' + names[0]]);
  try { record = JSON.parse(raw); } catch { throw new Error('版本确认记录格式错误'); }
  if (record.recordPath !== names[0] || !record.versions || Array.isArray(record.versions) ||
      typeof record.versions !== 'object') throw new Error('最近一条版本确认记录缺少有效历史');
  return record.versions;
}

async function inspectVersionChanges(repo, directory, target) {
  const analysis = await inspectStagedVersions(repo, target);
  if (!analysis.recognized || analysis.blocked) throw new Error(analysis.diagnostics.join('；'));
  const unmapped = analysis.unmappedPaths.filter(file => !file.startsWith(directory + '/'));
  if (unmapped.length) throw new Error('以下变更尚未登记功能归属或维护依据：\n' + unmapped.join('\n'));
  return analysis;
}

function buildHistories(previous, analysis, mode, choices) {
  if (mode === 'no-change' && !analysis.modules.length) return previous;
  if (!['new', 'update'].includes(mode) || !analysis.modules.length) throw new Error('版本操作与已识别的功能变化不符');
  const result = structuredClone(previous);
  for (const module of analysis.modules) {
    if (!module.after) throw new Error(module.moduleId + ' 的规格已退出，请先核定退出范围');
    const existing = Object.hasOwn(result, module.moduleId) ? result[module.moduleId] : createHistory(module.moduleId);
    const choice = Object.hasOwn(choices, module.moduleId) ? choices[module.moduleId] : {};
    if (existing.moduleId !== module.moduleId) throw new Error('历史模块归属不符：' + module.moduleId);
    const next = reviseVersion(existing, {
      mode,
      id: mode === 'new' ? choice.id : undefined,
      title: mode === 'new' ? choice.title : undefined,
      date: choice.date,
      snapshot: module.after
    });
    Object.defineProperty(result, module.moduleId, { value: next, enumerable: true, configurable: true, writable: true });
  }
  return result;
}

async function verifyVersionContents(repo, directory, target, record) {
  const analysis = await inspectVersionChanges(repo, directory, target);
  const previous = previousHistories(repo, directory, target.head);
  const choices = Object.fromEntries(analysis.modules.map(({ moduleId }) => {
    const versions = record.versions?.[moduleId]?.versions;
    const version = Array.isArray(versions) ? versions.at(-1) : null;
    return [moduleId, { id: version?.id, title: version?.title, date: version?.date }];
  }));
  const expected = buildHistories(previous, analysis, record.mode, choices);
  if (!isDeepStrictEqual(expected, record.versions)) throw new Error('确认记录中的版本快照与提交内容或历史基线不一致');
}

module.exports = { git, currentTarget, previousHistories, inspectVersionChanges, buildHistories, verifyVersionContents };

'use strict';

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { loadWorkspace, segments } = require('./workspace');
const { readSpecification } = require('./specification');
const { compareSnapshots } = require('./version-history');

function git(repo, args, optional = false) {
  const result = spawnSync('git', args, { cwd: repo, maxBuffer: 64 * 1024 * 1024 });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    if (optional) return null;
    throw new Error('Git 读取失败：' + result.stderr.toString('utf8').trim());
  }
  return result.stdout;
}

function entries(repo, target) {
  const args = target === 'index' ? ['ls-files', '--stage', '-z'] :
    ['ls-tree', '-r', '-z', '--full-tree', target];
  const output = git(repo, args).toString('utf8');
  const files = new Map();
  for (const row of output.split('\0').filter(Boolean)) {
    const tab = row.indexOf('\t');
    const meta = row.slice(0, tab).split(' ');
    const file = row.slice(tab + 1);
    if (target === 'index' && meta[2] !== '0') throw new Error('暂存区有未解决的冲突：' + file);
    const mode = meta[0];
    const oid = target === 'index' ? meta[1] : meta[2];
    files.set(file, { mode, oid });
  }
  return files;
}

function readBlob(repo, files, name, required = true) {
  const entry = files.get(name);
  if (!entry) {
    if (!required) return null;
    throw new Error('暂存或基线缺少登记文件：' + name);
  }
  if (!['100644', '100755'].includes(entry.mode)) {
    throw new Error('登记文件不是普通文件：' + name);
  }
  return git(repo, ['cat-file', 'blob', entry.oid]);
}

async function readSnapshot(repo, files) {
  const manifestBytes = readBlob(repo, files, 'prototype.json', false);
  if (manifestBytes === null) return null;
  let manifest;
  try { manifest = JSON.parse(manifestBytes.toString('utf8').replace(/^\uFEFF/u, '')); }
  catch { throw new Error('prototype.json 无法解析'); }
  if (!Array.isArray(manifest?.pages)) throw new Error('prototype.json 缺少页面清单');
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'prototype-staged-'));
  try {
    fs.writeFileSync(path.join(temp, 'prototype.json'), manifestBytes);
    for (const page of manifest.pages) {
      const parts = segments(page?.spec);
      const file = path.join(temp, ...parts);
      if (!fs.existsSync(file)) {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, readBlob(repo, files, page.spec), { flag: 'wx' });
      }
    }
    const workspace = loadWorkspace(temp);
    const modules = new Map();
    for (const page of workspace.pages.values()) {
      if (!modules.has(page.spec)) {
        modules.set(page.spec, {
          spec: page.spec,
          moduleId: page.module ?? page.spec,
          pages: [],
          snapshot: { markdown: fs.readFileSync(path.join(temp, ...segments(page.spec)), 'utf8'), annotations: [] }
        });
      }
      const module = modules.get(page.spec);
      if (module.moduleId !== (page.module ?? page.spec)) throw new Error('规格对应多个模块：' + page.spec);
      readBlob(repo, files, page.entry);
      module.pages.push({ id: page.id, entry: page.entry, title: page.title, moduleId: module.moduleId });
      const { annotations } = await readSpecification(workspace, page);
      module.snapshot.annotations.push(...annotations.map(annotation => ({ ...annotation, page: page.id })));
    }
    return modules;
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

async function inspectStagedVersions(repo, target) {
  const root = git(repo, ['rev-parse', '--show-toplevel']).toString('utf8').trim();
  if (path.resolve(root) !== path.resolve(repo)) throw new Error('请在 Git 仓库根目录执行');
  const head = target ? target.head : git(repo, ['rev-parse', '--verify', 'HEAD'], true)?.toString('utf8').trim() ?? null;
  const tree = target ? target.tree : git(repo, ['write-tree']).toString('utf8').trim();
  const staged = entries(repo, tree);
  const previous = head ? entries(repo, head) : new Map();
  const allPaths = new Set([...previous.keys(), ...staged.keys()]);
  const changedPaths = [...allPaths].filter(name => {
    const a = previous.get(name), b = staged.get(name);
    return a?.oid !== b?.oid || a?.mode !== b?.mode;
  }).sort();
  const before = await readSnapshot(repo, previous);
  const after = await readSnapshot(repo, staged);
  if (!target && (git(repo, ['write-tree']).toString('utf8').trim() !== tree ||
      (git(repo, ['rev-parse', '--verify', 'HEAD'], true)?.toString('utf8').trim() ?? null) !== head)) {
    throw new Error('读取期间暂存区或 HEAD 已变化，请重新检查');
  }
  if (!before && !after) return {
    recognized: false, diagnostics: ['未在暂存区或 HEAD 找到 prototype.json，无法自动判断功能变化。'],
    changedPaths, modules: [], unmappedPaths: changedPaths
  };
  const routingBytes = readBlob(repo, staged, 'version-impact.json', false);
  let routing = {};
  if (routingBytes) {
    try { routing = JSON.parse(routingBytes.toString('utf8')); }
    catch { throw new Error('version-impact.json 无法解析'); }
    if (!routing || Array.isArray(routing) || typeof routing !== 'object') throw new Error('版本影响清单须按文件路径登记');
  }
  const modules = [];
  const relatedPaths = new Set();
  const moduleIds = new Set();
  for (const spec of new Set([...(before?.keys() ?? []), ...(after?.keys() ?? [])])) {
    const oldModule = before?.get(spec), newModule = after?.get(spec);
    const oldPages = oldModule?.pages ?? [], newPages = newModule?.pages ?? [];
    const moduleId = newModule?.moduleId ?? oldModule.moduleId;
    if (moduleIds.has(moduleId)) throw new Error('模块 ID 对应多份规格：' + moduleId);
    moduleIds.add(moduleId);
    const mappedPaths = changedPaths.filter(file => Array.isArray(routing[file]?.modules) &&
      routing[file].modules.includes(moduleId));
    const htmlChangedPages = [...new Set([...oldPages, ...newPages]
      .filter(page => changedPaths.includes(page.entry)).map(page => page.id))];
    const affected = changedPaths.includes(spec) || htmlChangedPages.length || mappedPaths.length ||
      (changedPaths.includes('prototype.json') && JSON.stringify(oldPages) !== JSON.stringify(newPages));
    if (!affected) continue;
    relatedPaths.add(spec);
    for (const file of mappedPaths) {
      if (typeof routing[file].reason !== 'string' || !routing[file].reason.trim()) throw new Error('缺少文件影响范围依据：' + file);
      relatedPaths.add(file);
    }
    for (const page of [...oldPages, ...newPages]) relatedPaths.add(page.entry);
    if (changedPaths.includes('prototype.json')) relatedPaths.add('prototype.json');
    modules.push({
      spec, moduleId,
      pages: newPages, before: oldModule?.snapshot ?? null, after: newModule?.snapshot ?? null,
      changes: newModule ? compareSnapshots(oldModule?.snapshot ?? null, newModule.snapshot) : null,
      htmlChangedPages, mappedPaths,
      diagnostics: !newModule ? ['该规格已从暂存清单移除，须核对是否整体退出。'] :
        htmlChangedPages.length ? ['页面实现发生变化，需核对规格与标注是否同步。'] : []
    });
  }
  for (const file of changedPaths) {
    const rule = Object.hasOwn(routing, file) ? routing[file] : null;
    if (rule?.modules?.some(id => !moduleIds.has(id))) throw new Error('文件登记到未知模块：' + file);
    if (rule?.maintenance === true && typeof rule.reason === 'string' && rule.reason.trim() &&
        !rule.modules?.length && !relatedPaths.has(file)) relatedPaths.add(file);
  }
  if (changedPaths.includes('version-impact.json') &&
      (Object.keys(routing).length || previous.has('version-impact.json'))) relatedPaths.add('version-impact.json');
  const unmappedPaths = changedPaths.filter(name => !relatedPaths.has(name));
  return { recognized: true, diagnostics: unmappedPaths.length
    ? ['存在未映射到登记页面或规格的更改，须人工确认其功能影响。'] : [],
  changedPaths, modules, unmappedPaths };
}

module.exports = { inspectStagedVersions };

'use strict';

const { isDeepStrictEqual } = require('node:util');

function required(value, name) {
  if (typeof value !== 'string' || !value.trim()) throw new Error(name + '不能为空');
  return value.trim();
}

function annotationMap(snapshot) {
  if (!snapshot || typeof snapshot.markdown !== 'string' || !Array.isArray(snapshot.annotations)) {
    throw new Error('版本快照需要规格正文和标注清单');
  }
  const items = new Map();
  for (const annotation of snapshot.annotations) {
    const page = required(annotation?.page, '标注页面');
    const id = required(annotation?.id, '标注 ID');
    const key = JSON.stringify([page, id]);
    if (items.has(key)) throw new Error('页面标注重复：' + page + ' / ' + id);
    items.set(key, annotation);
  }
  return items;
}

// null is an unknown baseline. It does not imply all existing items were added.
function compareSnapshots(before, after) {
  const current = annotationMap(after);
  if (before === null) {
    return { baselineKnown: false, documentChanged: null, added: [], modified: [], retired: [] };
  }
  const previous = annotationMap(before);
  const added = [];
  const modified = [];
  const retired = [];
  for (const [key, oldItem] of previous) {
    const newItem = current.get(key);
    if (!newItem) retired.push({ before: structuredClone(oldItem), after: null });
    else if (!isDeepStrictEqual(oldItem, newItem)) {
      modified.push({ before: structuredClone(oldItem), after: structuredClone(newItem) });
    }
  }
  for (const [key, newItem] of current) {
    if (!previous.has(key)) added.push({ before: null, after: structuredClone(newItem) });
  }
  return {
    baselineKnown: true,
    documentChanged: before.markdown !== after.markdown,
    added,
    modified,
    retired
  };
}

function createHistory(moduleId) {
  return { schemaVersion: 1, moduleId: required(moduleId, '模块 ID'), versions: [] };
}

function checkHistory(history) {
  if (!history || history.schemaVersion !== 1 || !Array.isArray(history.versions)) {
    throw new Error('版本记录格式无效');
  }
  required(history.moduleId, '模块 ID');
  const ids = new Set();
  for (const [index, version] of history.versions.entries()) {
    required(version.id, '版本 ID');
    required(version.title, '版本名称');
    if (ids.has(version.id)) throw new Error('版本 ID 重复：' + version.id);
    if (!['draft', 'frozen'].includes(version.status)) throw new Error('版本状态无效：' + version.id);
    if (version.baseId !== (history.versions[index - 1]?.id ?? null)) {
      throw new Error('版本基线不连续：' + version.id);
    }
    if (version.status === 'draft' && index !== history.versions.length - 1) {
      throw new Error('草稿只能是最近版本');
    }
    if (version.status === 'frozen' && !version.evidence?.trim()) {
      throw new Error('冻结版本缺少依据：' + version.id);
    }
    annotationMap(version.snapshot);
    ids.add(version.id);
  }
}

function reviseVersion(history, { mode, id, title, date, snapshot }) {
  checkHistory(history);
  annotationMap(snapshot);
  if (!['new', 'update'].includes(mode)) throw new Error('请选择新建或更新版本');
  const result = structuredClone(history);
  const versions = result.versions;
  const latest = versions.at(-1);
  let version;
  if (mode === 'update') {
    if (!latest || latest.status !== 'draft') throw new Error('最近版本不可更新，请新建版本');
    if (id !== undefined && id !== latest.id) throw new Error('只能更新最近版本：' + latest.id);
    version = latest;
    if (title !== undefined) version.title = required(title, '版本名称');
    if (date !== undefined) version.date = required(date, '版本日期');
    version.snapshot = structuredClone(snapshot);
  } else {
    const versionId = required(id, '版本 ID');
    if (versions.some(item => item.id === versionId)) throw new Error('版本 ID 重复：' + versionId);
    const versionTitle = required(title, '版本名称');
    if (latest?.status === 'draft') {
      latest.status = 'frozen';
      latest.evidence = '选择新建版本时固定';
    }
    version = {
      id: versionId,
      title: versionTitle,
      status: 'draft',
      baseId: latest?.id ?? null,
      snapshot: structuredClone(snapshot)
    };
    if (date !== undefined) version.date = required(date, '版本日期');
    versions.push(version);
  }
  const base = versions.length > 1 ? versions.at(-2).snapshot : null;
  version.changes = compareSnapshots(base, version.snapshot);
  return result;
}

function freezeVersion(history, { id, evidence }) {
  checkHistory(history);
  const result = structuredClone(history);
  const latest = result.versions.at(-1);
  if (!latest || latest.id !== id || latest.status !== 'draft') throw new Error('只能冻结最近的草稿版本');
  latest.status = 'frozen';
  latest.evidence = required(evidence, '冻结依据');
  return result;
}

module.exports = { compareSnapshots, createHistory, freezeVersion, reviseVersion };

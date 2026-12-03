'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const MarkdownIt = require('markdown-it');
const { publicFiles } = require('./assets');
const { headings } = require('./module-spec');
const { inspectModule, readSpecification, verifyPage } = require('./specification');
const { regularFile } = require('./workspace');

const markdownParser = new MarkdownIt({ html: false });
const ruleTags = { 来源: 'sources', 规则: 'rules', 标注: 'markers', 交接页: 'handoffs' };
const evidenceKinds = new Set(['已确认要求', '现行行为', '历史参考']);
const textDocument = /\.(?:md|txt|csv|tsv|json|ya?ml)$/iu;
const officeDocument = /\.(?:docx?|xlsx?|pdf|pptx?)$/iu;

// Cover the entire source, including prose, tables, and text before the first chapter.
function sectionIndex(markdown) {
  const heads = headings(markdownParser.parse(markdown, {})).filter(h => h.level === 2 || h.level === 3);
  const lines = markdown.match(/[^\r\n]*(?:\r\n|\r|\n|$)/gu);
  if (lines.at(-1) === '') lines.pop();
  const starts = [{ id: 'front', title: '文档基本信息', line: 0 }];
  let chapter = '';
  const counts = new Map();
  for (const head of heads) {
    if (head.level === 2) chapter = head.title;
    const label = head.level === 2 ? chapter : chapter + '/' + head.title;
    const n = (counts.get(label) ?? 0) + 1;
    counts.set(label, n);
    starts.push({ id: n === 1 ? label : label + '#' + n, title: head.title, line: head.line });
  }
  return starts.flatMap(({ id, title, line }, i) => {
    const end = starts[i + 1]?.line ?? lines.length;
    if (end === line) return [];
    const sha256 = createHash('sha256').update(lines.slice(line, end).join('')).digest('hex');
    return [{ id, title, firstLine: line + 1, lastLine: end, sha256 }];
  });
}

function scopeRevision(workspace, page, pageIds) {
  const baseline = workspace.deliveryScopes?.[page.spec];
  if (!Array.isArray(baseline?.scope) || !baseline.scope.length ||
      !['none', 'baseline'].includes(baseline.migration)) {
    throw new Error('正式交付缺少已登记的动作台账和迁移范围');
  }
  const files = baseline.scope.map(({ file, sha256 }) => {
    if (typeof file !== 'string' || !/^[a-f0-9]{64}$/u.test(sha256)) throw new Error('预登记台账的路径或指纹无效');
    return [file, sha256];
  }).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
  const snapshot = JSON.stringify([page.spec, [...pageIds].sort(), baseline.migration, files]);
  return createHash('sha256').update(snapshot).digest('hex');
}

function inspectDeliveryOutline(workspace, page) {
  const { markdown, revision, pageIds } = inspectModule(workspace, page);
  return { revision, scopeRevision: scopeRevision(workspace, page, pageIds), sections: sectionIndex(markdown) };
}

function requireText(value, field) {
  if (typeof value !== 'string' || !value.trim()) throw new Error('缺少' + field);
  return value.trim();
}

function list(value, field) {
  if (!Array.isArray(value)) throw new Error(field + '须为清单');
  return value;
}

function unique(map, key, value, field) {
  if (map.has(key)) throw new Error(field + '重复：' + key);
  map.set(key, value);
}

function matchSet(expected, received, field) {
  const actual = new Set(received);
  if (received.length !== actual.size) throw new Error(field + '有重复记录');
  const missing = [...expected].filter(id => !actual.has(id));
  const extra = received.filter(id => !expected.has(id));
  if (missing.length || extra.length) {
    throw new Error(field + '不一致（缺少 ' + missing.join('、') + '；多出 ' + extra.join('、') + '）');
  }
}

// Parse visible list entries only. Quoted examples and code fences cannot declare rules.
function catalog(markdown) {
  const tokens = markdownParser.parse(markdown, {});
  const rules = new Map();
  const actions = new Map();
  const acceptances = new Map();
  let chapter;
  let page;
  for (const [index, token] of tokens.entries()) {
    if (token.type === 'heading_open' && token.level === 0) {
      const title = tokens[index + 1].content;
      if (token.tag === 'h2') {
        chapter = /^([1-4])[.．、\s]/u.exec(title)?.[1];
        page = undefined;
      }
      if (token.tag === 'h3') page = /\[page:([a-z][a-z0-9-]*)\]\s*$/u.exec(title)?.[1];
    }
    if (token.type !== 'inline' || tokens[index - 1]?.type !== 'paragraph_open' ||
        tokens[index - 2]?.type !== 'list_item_open' || tokens[index - 2].level !== 1) continue;
    const loc = '第 ' + (token.map[0] + 1) + ' 行';
    const match = /^(规则|动作|验收)\s+\[([^\s[\]#]+)\]\s+([\s\S]+)$/u.exec(token.content);
    if (!match) continue;
    const [, type, id, description] = match;
    const record = { id, page: chapter === '2' ? undefined : page, sources: [], rules: [], markers: [], handoffs: [] };
    const pattern = /\[(来源|规则|标注|交接页)[:：]([^\s[\]#]+)\]/gu;
    // Inline code is illustrative and cannot supply a live evidence or rule reference.
    for (const child of token.children) {
      if (child.type !== 'text') continue;
      for (const [, name, ref] of child.content.matchAll(pattern)) record[ruleTags[name]].push(ref);
    }
    if (!description.replace(pattern, '').trim()) throw new Error(type + ' ' + id + ' 缺少说明（' + loc + '）');
    if (type === '规则') {
      if (chapter !== '2' && chapter !== '3') throw new Error(id + ' 规则应位于第 2 或第 3 章');
      if (!record.sources.length) throw new Error(id + ' 缺少来源引用');
      unique(rules, id, record, '规则');
    } else if (type === '动作') {
      if (chapter !== '3' || !page) throw new Error(id + ' 动作缺少第 3 章的页面归属');
      unique(actions, page + '#' + id, record, '动作');
    } else {
      if (chapter !== '4') throw new Error(id + ' 验收应位于第 4 章');
      unique(acceptances, id, record, '验收');
    }
  }
  if (!rules.size || !actions.size || !acceptances.size) throw new Error('模块缺少可核对的规则、页面动作或验收');
  return { rules, actions, acceptances };
}

function inside(file, base) {
  const relative = path.relative(base, file);
  return !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep);
}

function readJson(bytes, label) {
  try { return JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/u, '')); }
  catch { throw new Error(label + ' JSON 无法解析'); }
}

function checkedFile(record, base, workspace, label, excluded) {
  const name = requireText(record?.file, label + '文件');
  let file;
  try { file = fs.realpathSync(path.resolve(base, name)); }
  catch { throw new Error(label + '文件不存在：' + name); }
  if ((!inside(file, workspace.root) && !inside(file, base)) ||
      excluded.has(file) || !fs.statSync(file).isFile()) {
    throw new Error(label + '文件不能作为本次独立依据：' + name);
  }
  const bytes = fs.readFileSync(file);
  if (record.sha256 !== createHash('sha256').update(bytes).digest('hex')) {
    throw new Error(label + '文件指纹不符：' + name);
  }
  return { file, bytes };
}

function checkQuote(record, bytes, label) {
  const { line, quote } = record;
  if (!Number.isSafeInteger(line) || line < 1 || typeof quote !== 'string' || !quote.trim()) {
    throw new Error(label + '须提供起始行和原文');
  }
  const lines = bytes.toString('utf8').replace(/^\uFEFF/u, '').split(/\r\n?|\n/u);
  const quoted = quote.split(/\r\n?|\n/u);
  if (lines.slice(line - 1, line - 1 + quoted.length).join('\n') !== quoted.join('\n')) {
    throw new Error(label + '原文位置不符（第 ' + line + ' 行）');
  }
}

function evidenceIndex(entries, readFile) {
  const sources = new Map();
  for (const entry of list(entries, '来源')) {
    const id = requireText(entry?.id, '来源编号');
    unique(sources, id, entry, '来源编号');
    const { file, bytes } = readFile(entry, id);
    if (!evidenceKinds.has(entry.kind)) throw new Error(id + ' 来源类型无效');
    if (entry.kind === '已确认要求' && !textDocument.test(file) && !officeDocument.test(file)) {
      throw new Error(id + ' 实现资料不适合作为已确认要求，需引用适用的业务决定');
    }
    if (officeDocument.test(file)) {
      requireText(entry.locator, id + '原件章节、单元格或页码');
      const extract = readFile(entry.extract, id + '摘录');
      checkQuote(entry.extract, extract.bytes, id + '摘录');
    } else {
      checkQuote(entry, bytes, id);
    }
  }
  return sources;
}

function verifyScope(doc, review, pageIds, readFile, baseline, workspace) {
  if (!baseline || !['baseline', 'none'].includes(baseline.migration) || !baseline.scope?.length) {
    throw new Error('正式交付缺少已登记的动作台账和迁移范围');
  }
  const registered = new Set();
  for (const source of baseline.scope) {
    const file = fs.realpathSync(regularFile(workspace.root, source.file));
    registered.add(file + '\n' + source.sha256);
  }
  const checked = list(review.scope, '来源动作台账').map(record => {
    const data = readFile(record, '来源动作台账');
    return { ...data, sha256: record.sha256 };
  });
  matchSet(registered, checked.map(item => item.file + '\n' + item.sha256), '已登记的来源动作和迁移台账');
  matchSet(new Set(pageIds), list(review.pages, '受检页面'), '受检页面');
  matchSet(new Set(doc.actions.keys()), list(review.actions, '受检动作').map(action => action?.page + '#' + action?.id), '受检动作');
  const actions = new Set();
  const legacy = new Map();
  for (const { bytes } of checked) {
    const ledger = readJson(bytes, '来源动作台账');
    for (const annotation of list(ledger?.legacyAnnotations ?? [], '原标注字段清单')) {
      if (!pageIds.includes(annotation?.page)) continue;
      if (!Array.isArray(annotation.fields) || !annotation.fields.length) throw new Error(annotation.id + ' 原标注缺少逐字段基线');
      unique(legacy, annotation.page + '#' + requireText(annotation.id, '原标注 ID'), annotation, '原标注');
    }
    for (const item of list(ledger?.actions ?? ledger?.requirements, '来源动作台账条目')) {
      if (!pageIds.includes(item?.page)) continue;
      const id = item.page + '#' + requireText(item.id, '台账动作编号');
      actions.add(id);
      for (const ac of list(item.acceptance ?? [], '台账验收')) {
        if (!doc.acceptances.has(ac?.id)) throw new Error(id + ' 缺少台账验收 ' + ac?.id);
        const acceptance = doc.acceptances.get(ac.id);
        if (acceptance.page && acceptance.page !== item.page && !acceptance.handoffs.includes(item.page)) {
          throw new Error(id + ' 的台账验收 ' + ac.id + ' 缺少到 ' + item.page + ' 的交接说明');
        }
        const applicable = doc.actions.get(id);
        if (applicable && !acceptance.rules.some(rule => applicable.rules.includes(rule))) {
          throw new Error(id + ' 的规则 ' + applicable.rules.join('、') + ' 与台账验收 ' + ac.id + ' 未对应');
        }
      }
    }
  }
  if (baseline.migration === 'baseline' && !legacy.size) throw new Error('已登记迁移缺少适用页面的原标注字段基线');
  if (baseline.migration === 'none' && legacy.size) throw new Error('原标注清单与已登记的无迁移范围不符');
  matchSet(actions, [...doc.actions.keys()], '来源动作覆盖');
  return legacy;
}

function verifyMigration(legacy, annotations, sources) {
  const noteFields = ['name', 'value', 'condition', 'source'];
  const standard = new Map([['标注编码', 'code'], ['全局编号', 'number'], ['名称', 'name'],
    ['操作说明', 'action'], ['预期结果', 'expected'], ['区域', 'region'], ['控件ID', 'controlId']]);
  const remaining = new Map([...annotations].map(([key, item]) => [key, [...(item.extensionNotes ?? [])]]));
  for (const [key, old] of legacy) {
    const current = annotations.get(key);
    if (!current) throw new Error(key + ' 原标注没有对应条目');
    for (const field of ['number', 'code', 'controlId']) {
      const actual = field === 'controlId' ? (current.controlId ?? current.id) : current[field];
      if (Object.hasOwn(old, field) && old[field] !== actual) throw new Error(key + ' 原标注的 ' + field + ' 已变化');
    }
    for (const field of list(old.fields, key + '原字段')) {
      const label = key + ' ' + requireText(field?.name, '原字段名');
      if (!sources.has(field.sourceId)) throw new Error(label + ' 缺少原始来源 ' + field.sourceId);
      if (typeof field.condition !== 'string' || !Object.hasOwn(field, 'value')) throw new Error(label + ' 缺少原值或条件');
      requireText(field.source, label + '原位置');
      if (field.target === '扩展备注') {
        const notes = remaining.get(key);
        const index = notes.findIndex(note => noteFields.every(prop => isDeepStrictEqual(note[prop], field[prop])));
        if (index < 0) throw new Error(label + ' 扩展备注缺失或与原字段的值、条件、位置不符');
        notes.splice(index, 1);
      } else {
        const prop = standard.get(field.target);
        const value = prop ? (prop === 'controlId' ? current.controlId ?? current.id : current[prop]) :
          current.details?.find(detail => detail.label === field.target)?.text;
        if (!isDeepStrictEqual(value, field.value)) throw new Error(label + ' 与标准字段 ' + field.target + ' 的值不符');
        if (field.condition && !current.details?.some(detail => detail.label === '前置条件' && detail.text === field.condition)) {
          throw new Error(label + ' 的适用条件未保留');
        }
      }
    }
  }
  for (const [key, notes] of remaining) {
    if (notes.length) throw new Error(key + ' 扩展备注 ' + notes[0].name + ' 缺少原字段对照');
  }
}

async function verifyCoverage(workspace, pageIds, doc, revision) {
  const registeredNumbers = new Map();
  const annotations = new Map();
  const covered = new Set();
  const markerRules = new Map();
  for (const id of pageIds) {
    const page = workspace.pages.get(id);
    verifyPage(workspace, page, publicFiles(workspace), registeredNumbers);
    const specification = await readSpecification(workspace, page, { revision });
    for (const item of specification.annotations) {
      const key = id + '#' + item.id;
      annotations.set(key, item);
      for (const rule of item.ruleIds ?? []) {
        if (!doc.rules.has(rule)) throw new Error(key + ' 引用未登记规则 ' + rule);
        covered.add(key);
      }
    }
  }
  const accepted = new Set();
  for (const item of [...doc.rules.values(), ...doc.actions.values(), ...doc.acceptances.values()]) {
    for (const id of item.handoffs) if (!pageIds.includes(id)) throw new Error(item.id + ' 交接页未登记：' + id);
    for (const ref of item.rules) {
      const target = doc.rules.get(ref);
      if (!target) throw new Error(item.id + ' 引用未登记规则 ' + ref);
      if (item.page && target.page && item.page !== target.page && !item.handoffs.includes(target.page)) {
        throw new Error(item.id + ' 跨页引用 ' + ref + ' 缺少到 ' + target.page + ' 的交接说明');
      }
    }
    for (const ref of item.markers) {
      const key = item.page + '#' + ref;
      if (!annotations.has(key)) throw new Error(item.id + ' 标注或实际控件无法定位 ' + key);
      covered.add(key);
      if (!markerRules.has(key)) markerRules.set(key, new Set());
      const ruleIds = doc.rules.get(item.id) === item ? [item.id] : item.rules;
      for (const rule of ruleIds) markerRules.get(key).add(rule);
    }
  }
  for (const [key, annotation] of annotations) {
    if (!covered.has(key)) throw new Error('标注缺少规则或动作关联：' + key);
    for (const id of annotation.ruleIds ?? []) {
      const related = markerRules.get(key);
      const target = doc.rules.get(id);
      if ((related && !related.has(id)) || (target.page && !key.startsWith(target.page + '#') && !related?.has(id))) {
        throw new Error(key + ' 的规则编号 ' + id + ' 与正文动作或交接不符');
      }
    }
  }
  for (const item of [...doc.actions.values(), ...doc.acceptances.values()]) {
    if (!item.rules.length) throw new Error(item.id + ' 缺少对应规则');
  }
  for (const item of doc.acceptances.values()) for (const ref of item.rules) accepted.add(ref);
  for (const id of doc.rules.keys()) if (!accepted.has(id)) throw new Error(id + ' 缺少验收覆盖');
  return annotations;
}

function verifyDecisions(doc, review, sources) {
  const records = new Map();
  for (const row of list(review.rules, '逐规则独立审核')) {
    const id = requireText(row?.id, '审核规则编号');
    unique(records, id, row, '逐规则独立审核');
  }
  matchSet(new Set(doc.rules.keys()), [...records.keys()], '独立审核规则');
  for (const rule of doc.rules.values()) {
    const row = records.get(rule.id);
    if (row.verdict !== '通过') throw new Error(rule.id + ' 独立审核结论：' + (row.verdict || '缺失'));
    requireText(row.reason, rule.id + '证据适用理由');
    matchSet(new Set(rule.sources), list(row.sources, rule.id + '审核来源'), rule.id + '审核来源');
    for (const id of rule.sources) if (!sources.has(id)) throw new Error(rule.id + ' 来源未登记：' + id);
    if (!rule.sources.some(id => sources.get(id).kind === '已确认要求')) {
      throw new Error(rule.id + ' 缺少适用且已确认的业务要求或变更依据');
    }
  }
}

function verifySections(markdown, recorded) {
  const entries = new Map();
  for (const entry of list(recorded, '逐章节复核')) unique(entries, entry?.id, entry, '章节复核');
  const expected = sectionIndex(markdown);
  matchSet(new Set(expected.map(item => item.id)), [...entries.keys()], '独立审核章节');
  for (const part of expected) {
    const review = entries.get(part.id);
    if (part.sha256 !== review.sha256) throw new Error('章节 ' + part.id + ' 原文有变更，须独立复核');
    if (review.verdict !== '通过') throw new Error('章节 ' + part.id + ' 审核结论：' + (review.verdict || '缺失'));
    requireText(review.reason, part.id + ' 章节复核理由');
  }
}

async function verifyDelivery(workspace, page, reviewPath) {
  if (!reviewPath) throw new Error('缺少受检版本的独立复核记录');
  const file = fs.realpathSync(path.resolve(workspace.root, reviewPath));
  const relative = path.relative(workspace.root, file);
  if (inside(file, workspace.root) && publicFiles(workspace)(relative.split(path.sep))) {
    throw new Error('独立复核记录须放在预览公开范围之外');
  }
  const review = readJson(fs.readFileSync(file), '独立复核记录');
  if (review?.spec !== page.spec) throw new Error('独立复核记录对应的规格与本模块不一致');
  const { markdown, revision, pageIds, warnings } = inspectModule(workspace, page);
  if (warnings?.length) throw new Error(warnings.join('；'));
  if (review.revision !== revision) throw new Error('独立复核对应的规格版本指纹已经变化');
  const author = requireText(review.author, '编写者');
  const reviewer = requireText(review.reviewer, '独立审核者');
  if (author.normalize('NFKC').toLowerCase() === reviewer.normalize('NFKC').toLowerCase()) throw new Error('独立审核者须与编写者不同');
  if (review.verdict !== '通过') throw new Error('独立复核总体结论：' + (review.verdict || '缺失'));
  requireText(review.checks, '程序检查引用');
  const excluded = new Set([file, fs.realpathSync(regularFile(workspace.root, page.spec))]);
  const readFile = (record, label) => checkedFile(record, path.dirname(file), workspace, label, excluded);
  const doc = catalog(markdown);
  const legacy = verifyScope(doc, review, pageIds, readFile, workspace.deliveryScopes?.[page.spec], workspace);
  if (review.scopeRevision !== scopeRevision(workspace, page, pageIds)) {
    throw new Error('独立复核的受审基线与当前登记范围不一致，请重新核对页面、迁移范围和台账版本');
  }
  const sources = evidenceIndex(review.sources, readFile);
  verifyDecisions(doc, review, sources);
  const annotations = await verifyCoverage(workspace, pageIds, doc, revision);
  verifyMigration(legacy, annotations, sources);
  verifySections(markdown, review.sections);
  if (createHash('sha256').update(fs.readFileSync(regularFile(workspace.root, page.spec))).digest('hex') !== revision) {
    throw new Error('检查期间规格版本已变化，请按新版本复核');
  }
  return { spec: page.spec, revision, pages: pageIds.length, rules: doc.rules.size,
    actions: doc.actions.size, acceptances: doc.acceptances.size, reviewer };
}

module.exports = { inspectDeliveryOutline, verifyDelivery };

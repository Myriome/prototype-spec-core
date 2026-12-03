'use strict';

const fs = require('node:fs');
const { createHash } = require('node:crypto');
const MarkdownIt = require('markdown-it');
const { identifier, publicPath, regularFile, segments } = require('./workspace');
const { builtInRoute, publicFiles } = require('./assets');
const { inspectPage } = require('./page-html');
const { headings, linkModuleRecords, moduleLayout, sectionTokens, tableWarnings } = require('./module-spec');

const heading = '## 交互标注点';
const tableHeader = ['ID', '名称', '操作说明', '预期结果'];
const codeHeader = '标注编码';
const numberHeader = '全局编号';
const annotationCode = /^[A-Z](?:0[1-9]|[1-9][0-9]+)$/u;
const annotationNumber = /^AN-[A-Z][A-Z0-9]{1,7}-(?!000000)[0-9]{6}$/u;
const typeDefinitions = {
  K: { name: '指标', actionLabel: '查看方式', expectedLabel: '指标表现',
    fields: ['计算口径', '时间窗口', '统计范围'] },
  C: { name: '图表', actionLabel: '查看方式', expectedLabel: '图表表现',
    fields: ['图表口径', '联动规则', '数据范围'] },
  A: { name: '业务动作', actionLabel: '操作说明', expectedLabel: '预期结果',
    fields: ['权限与拦截', '状态变化', '关联流程'] },
  F: { name: '查询与筛选', actionLabel: '筛选方式', expectedLabel: '结果表现',
    fields: ['筛选范围', '组合条件', '重置规则', '关联字典'] },
  T: { name: '表格与列表', actionLabel: '查看方式', expectedLabel: '列表表现',
    fields: ['数据范围', '字段口径', '行操作'] },
  M: { name: '弹窗与抽屉', actionLabel: '打开方式', expectedLabel: '弹层表现',
    fields: ['打开条件', '关闭规则', '草稿保留'] },
  I: { name: '其他交互', actionLabel: '操作说明', expectedLabel: '预期结果', fields: [] },
  E: { name: '录入与配置', actionLabel: '录入方式', expectedLabel: '录入结果',
    fields: ['关联字典', '录入约束', '回填与保留'] },
  S: { name: '状态与反馈', actionLabel: '观察方式', expectedLabel: '状态反馈',
    fields: ['判定条件', '状态变化', '关联字典'] },
  N: { name: '导航与跳转', actionLabel: '进入方式', expectedLabel: '到达表现',
    fields: ['跳转目标', '携带信息', '返回行为', '关联流程'] }
};
const annotationTypes = Object.freeze(Object.fromEntries(
  Object.entries(typeDefinitions).map(([code, { name, actionLabel, expectedLabel }]) =>
    [code, Object.freeze({ name, actionLabel, expectedLabel })])
));
const commonDetailFields = ['前置条件', '异常反馈'];
const annotationCategories = [
  ['K', /kpi|metric|stat/iu, /指标|翻牌器/u],
  ['C', /chart|trend|gauge|map|graph|visual/iu, /图|走势|仪表盘|分布|排名/u],
  ['A', /action|btn|submit|retry|export|sync|ops|^page-(?:primary|feedback)$/iu,
    /操作|重试|导出|同步|保存|提交|新建|新增|刷新/u],
  ['F', /filter|query|search/iu, /筛选|查询|检索/u],
  ['T', /table|list|grid/iu, /列表|表格|清单/u],
  ['M', /modal|drawer|dialog/iu, /弹窗|抽屉|向导/u]
];
const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const origin = 'http://prototype.invalid';
const renderer = new MarkdownIt({ html: false }).disable('image');

function escapeHtml(value) {
  return value.replace(/[&<>"']/gu, character => entities[character]);
}

renderer.validateLink = href => {
  if (href.startsWith('//') || /[\\\x00-\x20]/u.test(href) || !URL.canParse(href, origin)) return false;
  return ['http:', 'https:', 'mailto:'].includes(new URL(href, origin).protocol);
};
renderer.renderer.rules.fence = (tokens, index) =>
  '<pre><code>' + escapeHtml(tokens[index].content) + '</code></pre>\n';

function cells(line) {
  const text = line.trim();
  if (!text.startsWith('|') || !text.endsWith('|')) return [];
  return text.slice(1, -1).split(/(?<!\\)\|/u).map(cell => cell.replace(/\\\|/gu, '|').trim());
}

function annotationRows(lines) {
  const [header = [], divider = [], ...rows] = lines.filter(line => line.trim()).map(cells);
  const hasCode = header[0] === codeHeader;
  const hasNumber = header.at(-1) === numberHeader;
  const columns = [...(hasCode ? [codeHeader] : []), ...tableHeader, ...(hasNumber ? [numberHeader] : [])];
  if (header.length !== columns.length || !columns.every((cell, index) => header[index] === cell) ||
      divider.length !== columns.length || !divider.every(cell => /^:?-{3,}:?$/u.test(cell)) || !rows.length) {
    throw new Error('交互标注表需要 ID、名称、操作说明、预期结果四列及至少一行，可添加首列标注编码和末列全局编号');
  }
  const ids = new Set();
  const codes = new Set();
  const numbers = new Set();
  const nextByCategory = new Map();
  const items = rows.map(row => {
    const [rawId, name, action, expected] = hasCode ? row.slice(1) : row;
    const id = rawId?.replace(/^`([^`]+)`$/u, '$1');
    if (row.length !== columns.length || !identifier.test(id) || !name || !action || !expected || ids.has(id)) {
      throw new Error('交互标注字段无效或 ID 重复：' + (id || '未填写'));
    }
    ids.add(id);
    const code = hasCode ? row[0].replace(/^`([^`]+)`$/u, '$1').toUpperCase() : '';
    if (code) {
      if (!annotationCode.test(code) || !Object.hasOwn(typeDefinitions, code[0]) || codes.has(code)) {
        throw new Error('交互标注编码无效或重复：' + code + '（' + id + '）');
      }
      codes.add(code);
      const category = code[0];
      const next = BigInt(code.slice(1)) + 1n;
      if (next > (nextByCategory.get(category) ?? 1n)) nextByCategory.set(category, next);
    }
    const item = { id, name, action, expected, code };
    const number = hasNumber ? row.at(-1).replace(/^`([^`]+)`$/u, '$1').toUpperCase() : '';
    if (number) {
      if (!annotationNumber.test(number) || numbers.has(number)) {
        throw new Error('交互标注全局编号无效或重复：' + number + '（' + id + '）');
      }
      numbers.add(number);
      item.number = number;
    }
    return item;
  });
  for (const item of items) {
    if (item.code) continue;
    const category = annotationCategories.find(([, id, name]) => id.test(item.id) || name.test(item.name))?.[0] ?? 'I';
    const next = nextByCategory.get(category) ?? 1n;
    item.code = category + String(next).padStart(2, '0');
    nextByCategory.set(category, next + 1n);
  }
  return items;
}

function readExtensionNotes(lines, start, end, position) {
  let line = start;
  while (line < end && !lines[line].trim()) line++;
  const fence = /^\s*(~{3,}|\x60{3,})json\s*$/u.exec(lines[line] || '');
  if (!fence) throw new Error('扩展备注需要 JSON 围栏：' + position);
  const close = new RegExp('^\\s*' + fence[1][0] + '{' + fence[1].length + ',}\\s*$','u');
  const first = ++line;
  while (line < end && !close.test(lines[line])) line++;
  if (line === end) throw new Error('扩展备注 JSON 围栏未闭合：' + position);
  let notes;
  try { notes = JSON.parse(lines.slice(first, line).join('\n')); }
  catch { throw new Error('扩展备注不是有效 JSON：' + position); }
  const fields = ['name', 'value', 'condition', 'source'];
  if (!Array.isArray(notes) || !notes.length || !notes.every(note =>
    note && Object.keys(note).every(key => fields.includes(key)) &&
    typeof note.name === 'string' && note.name.trim() && typeof note.source === 'string' && note.source.trim() &&
    typeof note.condition === 'string' && Object.hasOwn(note, 'value'))) {
    throw new Error('扩展备注须逐条保留 name、value、condition 和 source：' + position);
  }
  return { notes, line };
}

function applyAnnotationDetails(items, lines, blocks, sectionEnd, moduleFields) {
  const byId = new Map(items.map(item => [item.id, item]));
  for (const [index, { id, line }] of blocks.entries()) {
    const item = byId.get(id);
    if (!item) throw new Error('交互标注详情找不到对应 ID：' + id + '（第 ' + (line + 1) + ' 行）');
    if (item.details || item.extensionNotes) throw new Error('交互标注详情重复：' + id + '（第 ' + (line + 1) + ' 行）');
    const allowed = new Set([...commonDetailFields, ...typeDefinitions[item.code[0]].fields]);
    if (moduleFields) for (const key of ['控件ID', '区域', '规则编号']) allowed.add(key);
    const labels = new Set();
    const details = [];
    const end = blocks[index + 1]?.line ?? sectionEnd;
    for (let fieldLine = line + 1; fieldLine < end; fieldLine += 1) {
      const raw = lines[fieldLine];
      if (!raw.trim()) continue;
      if (/^-\s+扩展备注\s*[：:]\s*$/u.test(raw)) {
        if (item.extensionNotes) throw new Error('扩展备注重复：' + id);
        const extension = readExtensionNotes(lines, fieldLine + 1, end, id + ' 第 ' + (fieldLine + 1) + ' 行');
        item.extensionNotes = extension.notes;
        fieldLine = extension.line;
        continue;
      }
      const match = /^-[ \t]+([^：:]+?)[ \t]*[：:][ \t]*(\S.*)$/u.exec(raw.trimEnd());
      const position = id + '（第 ' + (fieldLine + 1) + ' 行）';
      if (!match) throw new Error('交互标注详情须使用「- 字段名：文字」：' + position);
      const [, rawLabel, text] = match;
      const label = rawLabel === '控件 ID' ? '控件ID' : rawLabel;
      if (!allowed.has(label)) throw new Error('交互标注 ' + item.code + ' 不支持详情字段「' + label + '」：' + position);
      if (labels.has(label)) throw new Error('交互标注详情字段重复「' + label + '」：' + position);
      labels.add(label);
      if (label === '控件ID') {
        if (!identifier.test(text.trim())) throw new Error('控件ID格式无效：' + position);
        item.controlId = text.trim();
      }
      if (label === '区域') item.region = text;
      if (label === '规则编号') item.ruleIds = text.trim().split(/[\s、,，]+/u);
      details.push({ label, text });
    }
    if (!details.length && !item.extensionNotes) throw new Error('交互标注详情至少填写一个字段：' + id + '（第 ' + (line + 1) + ' 行）');
    if (details.length) item.details = details;
  }
}

function checkFences(tokens) {
  for (const { type, content, map } of tokens) {
    if (type !== 'fence') continue;
    const [start, end] = map;
    // A closed fence spans the content lines plus both delimiters.
    if (end - start !== content.split('\n').length + 1) {
      throw new Error('Markdown 代码围栏未闭合（第 ' + (start + 1) + ' 行）');
    }
  }
}

function prepareTokens(tokens, specPath, checkLink, layout) {
  const fragments = new Map();
  const slugLines = new Map();
  const nextSuffixes = new Map();
  const inline = [];
  let partIndex = 0;
  for (const [index, token] of tokens.entries()) {
    while (layout && partIndex < layout.parts.length && index >= layout.parts[partIndex].stop) partIndex++;
    const section = layout?.parts[partIndex]?.id;
    if (token.type === 'inline') inline.push(...token.children.filter(child => child.type === 'link_open'));
    if (token.type === 'heading_open') {
      if (layout && token.tag === 'h3' && token.level === 0) {
        const last = tokens[index + 1].children.at(-1);
        if (last?.type === 'text') last.content = last.content.replace(/\s*\[page:[a-z0-9-]+\]$/u, '');
      }
      const text = tokens[index + 1].children.map(child => child.content).join('');
      const slug = text.toLowerCase().trim().replace(/[^\p{L}\p{N}\p{M}_\s-]/gu, '').replace(/\s+/gu, '-') || 'section';
      let fragment = slug;
      let suffix = nextSuffixes.get(slug) || 2;
      while (fragments.has(fragment)) fragment = slug + '-' + suffix++;
      nextSuffixes.set(slug, suffix);
      const id = 'prototype-spec-heading-' + fragment;
      if (!slugLines.has(slug)) slugLines.set(slug, []);
      slugLines.get(slug).push(token.map[0] + 1);
      fragments.set(fragment, { id, section, slug });
      token.attrSet('id', id);
    }
    if (token.type === 'heading_open' || token.type === 'heading_close') {
      token.tag = 'h' + Math.min(Number(token.tag[1]) + 1, 6);
    }
  }
  const base = specPath && new URL(publicPath(specPath), origin);
  for (const link of inline) {
    const href = link.attrGet('href');
    if (href.startsWith('#')) {
      let fragment;
      try { fragment = decodeURIComponent(href.slice(1)); }
      catch { checkLink?.(href, '无效的规格片段'); continue; }
      if (fragments.has(fragment)) {
        const { id, section, slug } = fragments.get(fragment);
        const lines = slugLines.get(slug);
        if (layout && (lines.length > 1 || (fragment !== slug && slugLines.has(fragment)))) {
          const locations = [...new Set([...lines, ...(slugLines.get(fragment) ?? [])])];
          checkLink?.(href, '章节锚点「' + fragment + '」有歧义，请使用唯一标题：' +
            locations.sort((a,b) => a-b).map(line => '第 ' + line + ' 行').join('、'));
          continue;
        }
        link.attrSet('href', '#' + encodeURIComponent(id));
        if (section && section !== 'pages') {
          link.attrSet('data-spec-section', section === 'intro' ? 'overview' : section);
        }
      } else if (fragment) {
        checkLink?.(href, '找不到规格标题');
      }
    } else if (base && !/^[a-z][a-z0-9+.-]*:/iu.test(href)) {
      const { pathname, search, hash } = new URL(href, base);
      link.attrSet('href', pathname + search + hash);
      checkLink?.(href, null, pathname);
    }
  }
}

function buildDocument(markdown, specPath, pageIds = [], checkLink, declaredModule = false) {
  const source = markdown.replace(/^\uFEFF/u, '').replace(/\r\n?/gu, '\n');
  const lines = source.split('\n');
  const tokens = renderer.parse(source.endsWith('\n') ? source : source + '\n', {});
  checkFences(tokens);
  const heads = headings(tokens);
  const tagged = heads.some(h => h.level === 3 && h.title.includes('[page:'));
  const layout = declaredModule || pageIds.length > 1 || tagged ? moduleLayout(heads, pageIds, tokens.length) : null;
  const groups = new Map();
  function readGroup(head, stop, level, allowEmpty) {
    const end = tokens[stop]?.map?.[0] ?? lines.length;
    const blocks = heads.filter(h => h.index > head.index && h.index < stop && h.level === level)
      .map(h => ({ id: h.title.replace(/^\x60([^\x60]+)\x60$/u, '$1'), line: h.line }));
    const table = lines.slice(head.line + 1, blocks[0]?.line ?? end);
    if (allowEmpty && !blocks.length && table.every(line => !line.trim())) return [];
    const items = annotationRows(table);
    applyAnnotationDetails(items, lines, blocks, end, Boolean(layout));
    if (layout && new Set(items.map(item => item.controlId ?? item.id)).size !== items.length) {
      throw new Error('本页多个标注指向重复的控件ID：' + head.title);
    }
    return items;
  }

  if (layout) {
    for (const [id, { head, stop }] of layout.annotationGroups) {
      groups.set(id, readGroup(head, stop, 4, true));
    }
    tokens.splice(layout.annotationStart);
  } else {
    const annotations = heads.filter(h => h.level === 2 && lines[h.line].trim() === heading);
    if (annotations.length > 1) throw new Error('交互标注点章节重复');
    if (annotations.length) {
      const [head] = annotations;
      const stop = heads.find(h => h.index > head.index && h.level <= 2)?.index ?? tokens.length;
      groups.set('', readGroup(head, stop, 3, false));
      tokens.splice(head.index, stop - head.index);
    }
  }
  const warnings = tableWarnings(tokens, lines);
  const links = [];
  prepareTokens(tokens, specPath, (...args) => {
    links.push(args);
    checkLink?.(...args);
  }, layout);
  if (layout) linkModuleRecords(layout, tokens);
  return { tokens, layout, groups, links, warnings };
}

function viewDocument(document, pageId, requested) {
  const { layout, groups, tokens, warnings } = document;
  const section = requested ?? (layout ? 'page:' + pageId : 'document');
  if (!layout && !['document','context'].includes(section)) {
    throw Object.assign(new Error('单页规格无此章节：' + section), { code:'ENOSECTION' });
  }
  const annotations = groups.get(layout ? pageId : '') ?? [];
  const selected = layout ? sectionTokens(layout, tokens, pageId, section,
    annotations.flatMap(item => item.ruleIds ?? [])) : tokens;
  return { html: renderer.renderer.render(selected, renderer.options, {}),
    annotations, annotationTypes, warnings,
    sections: layout?.sections ?? [], section };
}

function parseSpecification(markdown, specPath, checkLink) {
  return viewDocument(buildDocument(markdown, specPath, [], checkLink));
}

const documents = new WeakMap();
function loadVersion(workspace, page, bytes, expectedRevision) {
  const revision = createHash('sha256').update(bytes).digest('hex');
  if (expectedRevision !== undefined && expectedRevision !== revision) {
    throw Object.assign(new Error('规格版本已更新，请重新打开规格。'), { code:'ESTALE' });
  }
  let cache = documents.get(workspace);
  if (!cache) {
    cache = new Map();
    documents.set(workspace, cache);
  }
  const key = name => process.platform === 'win32' ? name.toLowerCase() : name;
  const specKey = key(page.spec);
  const previous = cache.get(specKey);
  if (previous?.revision === revision) return previous;
  const pageIds = [...workspace.pages.values()].filter(p => key(p.spec) === specKey).map(p => p.id);
  const markdown = bytes.toString('utf8');
  const document = buildDocument(markdown, page.spec, pageIds, undefined, Boolean(page.module));
  const version = { markdown, revision, pageIds, document };
  cache.set(specKey, version);
  return version;
}

function inspectModule(workspace, page) {
  const bytes = fs.readFileSync(regularFile(workspace.root, page.spec));
  const { document, markdown, revision, pageIds } = loadVersion(workspace, page, bytes);
  if (!document.layout) throw new Error('模块规格需要四章、交互标注点及页面归属');
  return { markdown, revision, pageIds, warnings: document.warnings };
}

async function readSpecification(workspace, page, options = {}) {
  const bytes = await fs.promises.readFile(regularFile(workspace.root, page.spec));
  const { document, revision } = loadVersion(workspace, page, bytes, options.revision);
  return { ...viewDocument(document, page.id, options.section), revision };
}

function verifyPage(workspace, page, isPublicFile = publicFiles(workspace), registeredNumbers = new Map()) {
  const bytes = fs.readFileSync(regularFile(workspace.root, page.spec));
  const { document } = loadVersion(workspace, page, bytes);
  const linkProblems = new Set();
  for (const [href, problem, pathname] of document.links) {
    if (problem) {
      linkProblems.add(problem + ' ' + href);
    } else if (pathname !== '/') {
      try {
        const relative = decodeURIComponent(pathname).slice(1);
        const parts = segments(relative);
        if (builtInRoute(workspace, parts)) continue;
        if (isPublicFile(parts)) {
          regularFile(workspace.root, relative);
          continue;
        }
      } catch {
        // Invalid paths and unavailable files get the same preview diagnostic.
      }
      linkProblems.add('找不到可预览的本地资源 ' + href);
    }
  }
  const html = fs.readFileSync(regularFile(workspace.root, page.entry), 'utf8');
  const { markers, script, stylesheet } = inspectPage(html, page.url);
  const annotations = document.groups.get(document.layout ? page.id : '') ?? [];
  const expected = new Set(annotations.map(item => item.controlId ?? item.id));
  const missing = [...expected].filter(id => !markers.has(id));
  const invalid = [...markers].filter(([id, count]) => !expected.has(id) || count > 1);
  const detail = [
    ...(document.layout ? document.warnings : []),
    ...missing.map(id => '缺少页面标注 ' + id),
    ...invalid.map(([id]) => '未登记或重复的页面标注 ' + (id || '（空）')),
    ...Array.from(linkProblems, problem => page.spec + ' · ' + problem)
  ];
  if (!script) detail.push('页面缺少可执行的 /_prototype/drawer.js');
  if (!stylesheet) detail.push('页面缺少适用于屏幕的 /_prototype/ui.css 样式表');
  for (const { id, number } of annotations) {
    if (!number) continue;
    const first = registeredNumbers.get(number);
    if (first) detail.push('全局编号重复 ' + number + '（' + first + '、' + page.id + '#' + id + '）');
    else registeredNumbers.set(number, page.id + '#' + id);
  }
  if (detail.length) throw new Error(detail.join('；'));
  return expected.size;
}

module.exports = { escapeHtml, inspectModule, parseSpecification, readSpecification, verifyPage };

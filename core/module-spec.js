'use strict';

const pageTag = /\s*\[page:([a-z][a-z0-9]*(?:-[a-z0-9]+)*)\]\s*$/u;
const chapters = ['1. 功能概述', '2. 业务流程与权限', '3. 页面与操作规则', '4. 验收条件', '交互标注点'];

function headings(tokens) {
  const result = [];
  for (const [index, token] of tokens.entries()) {
    if (token.type !== 'heading_open' || token.level !== 0) continue;
    const title = tokens[index + 1].content.trim();
    const tag = pageTag.exec(title);
    result.push({ index, line: token.map[0], level: Number(token.tag.slice(1)), title,
      pageId: tag?.[1], label: tag ? title.slice(0, tag.index).trim() : title });
  }
  return result;
}

// Token ranges keep slices balanced and exclude headings quoted inside fenced examples.
function moduleLayout(heads, pageIds, end) {
  const top = heads.filter(h => h.level === 2);
  for (const [i, title] of chapters.entries()) {
    if (top[i]?.title !== title) throw new Error('模块规格缺少或错序章节「' + title + '」');
  }
  if (top.length !== chapters.length || heads.some(h => h.level === 1 && h.index > top[0].index)) {
    throw new Error('模块正文须使用四章及末尾交互标注点，其他内容应写入对应章节');
  }
  const pageTitles = new Map();
  const annotationGroups = new Map();
  const registered = new Set(pageIds);
  const parts = [];
  function append(start, stop, id, scope) {
    if (start < stop) parts.push({ start, stop, id, scope });
  }
  append(0, top[0].index, 'intro');
  append(top[0].index, top[1].index, 'overview');
  append(top[1].index, top[2].index, 'flow');
  for (const chapter of [2, 3, 4]) {
    const start = top[chapter].index;
    const stop = top[chapter + 1]?.index ?? end;
    const groups = heads.filter(h => h.index > start && h.index < stop && h.level === 3);
    const first = groups[0]?.index ?? stop;
    if (chapter === 2) append(start, first, 'pages');
    if (chapter === 3) append(start, first, 'acceptance');
    if (chapter === 4 && first > start + 3) throw new Error('模块交互标注须按登记页面分组，使用 ### [page:页面ID]');
    for (const [i, h] of groups.entries()) {
      const next = groups[i + 1]?.index ?? stop;
      if (h.pageId && !registered.has(h.pageId)) throw new Error('章节引用未登记页面 ' + h.pageId);
      if (!h.pageId && (chapter !== 3 || h.title.includes('[page:'))) throw new Error('章节缺少有效页面归属：' + h.title);
      if (chapter === 2) {
        if (!h.label || pageTitles.has(h.pageId)) throw new Error('页面章节名称为空或重复：' + h.pageId);
        pageTitles.set(h.pageId, h.label);
        append(h.index, next, 'page:' + h.pageId);
      } else if (chapter === 3) {
        append(h.index, next, 'acceptance', h.pageId);
      } else {
        if (h.label || annotationGroups.has(h.pageId)) throw new Error('页面标注分组标题无效或重复：' + h.title);
        annotationGroups.set(h.pageId, { head: h, stop: next });
      }
    }
  }
  for (const id of registered) {
    if (!pageTitles.has(id)) throw new Error('第 3 章缺少已登记页面 ' + id);
  }
  const sections = [
    { id:'overview', title:chapters[0] }, { id:'flow', title:chapters[1] },
    ...Array.from(pageTitles, ([id, title]) => ({ id:'page:' + id, title })),
    { id:'acceptance', title:chapters[3] }
  ];
  return { sections, parts, annotationGroups, annotationStart: top[4].index };
}

// Stable rule IDs live on the original list entry. A handoff points at the page
// heading, while rule references can load just that entry for model context.
function linkModuleRecords(layout, tokens) {
  const rules = new Map();
  const pages = new Map();
  for (const part of layout.parts) {
    if (part.id.startsWith('page:')) {
      pages.set(part.id.slice(5), { section:part.id, anchor:tokens[part.start].attrGet('id') });
    }
    if (part.id !== 'flow' && !part.id.startsWith('page:')) continue;
    let entry;
    for (let i = part.start; i < part.stop; i++) {
      const token = tokens[i];
      if (token.type === 'list_item_open' && token.level === 1) entry = { start:i, section:part.id };
      if (!entry) continue;
      if (i === entry.start + 2 && token.type === 'inline' && tokens[i - 1].type === 'paragraph_open') {
        const match = /^规则\s+\[([^\s[\]#]+)\]\s+\S/u.exec(token.content);
        if (match) entry.id = match[1];
      }
      if (token.type === 'list_item_close' && token.level === 1) {
        if (entry.id) {
          entry.stop = i + 1;
          entry.anchor = 'prototype-spec-rule-' + entry.id;
          if (rules.has(entry.id)) {
            const previous = rules.get(entry.id);
            if (previous) tokens[previous.start].attrs = null;
            rules.set(entry.id, null);
          } else {
            tokens[entry.start].attrSet('id', entry.anchor);
            rules.set(entry.id, entry);
          }
        }
        entry = undefined;
      }
    }
  }
  for (const token of tokens) {
    if (token.type !== 'inline') continue;
    let inLink = false;
    token.children = token.children.flatMap(child => {
      if (child.type === 'link_open') inLink = true;
      if (child.type === 'link_close') inLink = false;
      if (inLink || child.type !== 'text') return [child];
      const result = [];
      let pos = 0;
      function text(value) {
        const fragment = new child.constructor('text', '', 0);
        fragment.content = value;
        result.push(fragment);
      }
      for (const match of child.content.matchAll(/\[(规则|交接页)[:：]([^\s[\]#]+)\]/gu)) {
        const [, kind, id] = match;
        const target = kind === '规则' ? rules.get(id) : pages.get(id);
        if (!target) continue;
        if (match.index > pos) text(child.content.slice(pos, match.index));
        const open = new child.constructor('link_open', 'a', 1);
        open.attrSet('href', '#' + encodeURIComponent(target.anchor));
        open.attrSet('data-spec-section', target.section);
        result.push(open);
        text(match[0]);
        result.push(new child.constructor('link_close', 'a', -1));
        pos = match.index + match[0].length;
        if (kind === '规则') {
          token.meta ??= {};
          (token.meta.ruleRefs ??= []).push(id);
        }
      }
      if (!result.length) return [child];
      if (pos < child.content.length) text(child.content.slice(pos));
      return result;
    });
  }
  layout.rules = rules;
}

function sectionTokens(layout, tokens, pageId, section, annotationRules = []) {
  if (section !== 'context' && !layout.sections.some(s => s.id === section)) {
    throw Object.assign(new Error('没有对应的规格章节：' + section), { code:'ENOSECTION' });
  }
  const page = 'page:' + pageId;
  const selected = layout.parts.filter(part => {
    if (section === 'context') return ['intro','overview','flow','pages',page,'acceptance'].includes(part.id) &&
      (!part.scope || part.scope === pageId);
    return part.id === section || (section === 'overview' && part.id === 'intro') ||
      (section.startsWith('page:') && part.id === 'pages');
  }).flatMap(part => tokens.slice(part.start, part.stop));
  if (section !== 'context') return selected;
  const included = new Set(selected);
  const pending = new Set(annotationRules);
  function references(slice) {
    for (const token of slice) for (const ref of token.meta?.ruleRefs ?? []) pending.add(ref);
  }
  references(selected);
  // Set iteration also visits newly discovered references and closes cycles.
  for (const id of pending) {
    const rule = layout.rules.get(id);
    if (!rule || included.has(tokens[rule.start])) continue;
    const entry = tokens.slice(rule.start, rule.stop);
    const exemplar = tokens[rule.start];
    selected.push(new exemplar.constructor('bullet_list_open', 'ul', 1), ...entry,
      new exemplar.constructor('bullet_list_close', 'ul', -1));
    references(entry);
  }
  return selected;
}

function tableWarnings(tokens, lines) {
  const warnings = [];
  let heading = '正文';
  let quoteDepth = 0;
  for (const [index, token] of tokens.entries()) {
    if (token.type === 'blockquote_open') quoteDepth++;
    if (token.type === 'blockquote_close') quoteDepth--;
    if (token.type === 'heading_open' && token.level === 0) heading = tokens[index + 1].content;
    if (token.type !== 'table_open') continue;
    const [start, end] = token.map;
    const width = row => {
      let source = lines[row].trim();
      for (let level = 0; level < quoteDepth; level++) source = source.replace(/^>\s?/u, '').trimStart();
      const parts = source.split(/(?<!\\)\|/u);
      if (parts[0] === '') parts.shift();
      if (parts.at(-1) === '') parts.pop();
      return parts.length;
    };
    const expected = width(start);
    for (let line = start + 2; line < end; line++) {
      const actual = width(line);
      if (actual !== expected) warnings.push(heading + ' · 第 ' + (line + 1) + ' 行表格应有 ' + expected + ' 列，实际 ' + actual + ' 列');
    }
  }
  return warnings;
}

module.exports = { headings, linkModuleRecords, moduleLayout, sectionTokens, tableWarnings };

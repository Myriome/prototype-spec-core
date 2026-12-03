'use strict';

const fs = require('node:fs');
const path = require('node:path');

const identifier = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;

function segments(file) {
  if (typeof file !== 'string' || !file || file.startsWith('/') || /[\\:\x00-\x1f]/u.test(file)) {
    throw new Error('需要工作区相对路径');
  }
  const parts = file.split('/');
  if (parts.some(part => !part || part.startsWith('.') || /[. ]$/u.test(part))) {
    throw new Error('路径包含不支持的目录或文件名');
  }
  return parts;
}

function regularFile(root, relative) {
  const parts = segments(relative);
  let file = root;
  for (const [index, part] of parts.entries()) {
    file = path.join(file, part);
    const stat = fs.lstatSync(file);
    if (index === parts.length - 1 ? !stat.isFile() : !stat.isDirectory()) {
      throw Object.assign(new Error('需要普通文件：' + relative), { code: 'ENOENT' });
    }
  }
  return file;
}

function publicPath(relative) {
  return '/' + segments(relative).map(encodeURIComponent).join('/');
}

function title(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function loadWorkspace(directory) {
  const root = fs.realpathSync(directory);
  const manifest = JSON.parse(fs.readFileSync(regularFile(root, 'prototype.json'), 'utf8').replace(/^\uFEFF/u, ''));
  if (manifest?.schemaVersion !== 1 || !title(manifest.title) || !Array.isArray(manifest.pages) || !manifest.pages.length) {
    throw new Error('prototype.json 需要 schemaVersion 1、工作区标题和至少一个页面');
  }

  const pages = new Map();
  const entries = new Set();
  const moduleSources = new Map();
  const sourceModules = new Map();
  for (const page of manifest.pages) {
    if (typeof page?.id !== 'string' || !identifier.test(page.id) || !title(page.title)) {
      throw new Error('页面需要有效的 id 和 title');
    }
    if (segments(page.entry)[0] !== 'pages' || path.posix.extname(page.entry) !== '.html' ||
        segments(page.spec)[0] !== 'specs' || path.posix.extname(page.spec) !== '.md') {
      throw new Error('页面入口须位于 pages/，Markdown 规格须位于 specs/：' + page.id);
    }
    const url = publicPath(page.entry);
    const entryKey = process.platform === 'win32' ? page.entry.toLowerCase() : page.entry;
    if (pages.has(page.id) || entries.has(entryKey)) {
      throw new Error('页面编号或入口重复：' + page.id);
    }
    if (page.module !== undefined) {
      if (typeof page.module !== 'string' || !identifier.test(page.module)) throw new Error('模块 ID 无效：' + page.id);
      const specKey = process.platform === 'win32' ? page.spec.toLowerCase() : page.spec;
      if (moduleSources.has(page.module) && moduleSources.get(page.module) !== specKey) {
        throw new Error('模块 ' + page.module + ' 登记了多份规格：' + page.spec);
      }
      if (sourceModules.has(specKey) && sourceModules.get(specKey) !== page.module) {
        throw new Error('规格 ' + page.spec + ' 登记在不同模块中');
      }
      moduleSources.set(page.module, specKey);
      sourceModules.set(specKey, page.module);
    }
    entries.add(entryKey);
    pages.set(page.id, { id: page.id, title: page.title.trim(), entry: page.entry, spec: page.spec, url });
  }
  for (const page of pages.values()) {
    const specKey = process.platform === 'win32' ? page.spec.toLowerCase() : page.spec;
    if (sourceModules.has(specKey)) page.module = sourceModules.get(specKey);
  }
  if (manifest.deliveryScopes !== undefined &&
      (!manifest.deliveryScopes || typeof manifest.deliveryScopes !== 'object' || Array.isArray(manifest.deliveryScopes))) {
    throw new Error('deliveryScopes 须按规格路径登记模块的交付依据');
  }
  return { root, title: manifest.title.trim(), pages, deliveryScopes: manifest.deliveryScopes ?? {} };
}

module.exports = { identifier, loadWorkspace, publicPath, regularFile, segments };

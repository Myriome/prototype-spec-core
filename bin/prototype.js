#!/usr/bin/env node
'use strict';

const path = require('node:path');
const { parseArgs } = require('node:util');
const { loadWorkspace, regularFile } = require('../core/workspace');
const { readSpecification, verifyPage } = require('../core/specification');
const { createPreview } = require('../core/server');
const { initializeWorkspace } = require('../core/initialize');
const { publicFiles } = require('../core/assets');

const demo = path.join(__dirname, '..', 'example');
const usage = 'prototype-spec serve [--workspace 目录 | --demo] [--port 3000]\n' +
  'prototype-spec verify [--workspace 目录 | --demo]\n' +
  'prototype-spec verify-delivery --workspace 目录 --page 页面ID --review 审核记录\n' +
  'prototype-spec verify-delivery --workspace 目录 --page 页面ID --outline\n' +
  'prototype-spec context --workspace 目录 --page 页面ID [--section 章节ID] [--revision 版本指纹]\n' +
  'prototype-spec init [目录] [--template minimal|journey]\n' +
  'serve 和 verify 默认读取当前目录的 prototype.json。init 默认在当前空目录创建最小原型。';

function openWorkspace({ workspace, demo: useDemo }) {
  if (workspace === '') throw new Error('--workspace 需要目录');
  if (useDemo && workspace !== undefined) throw new Error('--demo 和 --workspace 只能选择一个');
  const directory = useDemo ? demo : path.resolve(workspace ?? '.');
  try {
    return loadWorkspace(directory);
  } catch (error) {
    if (error.code === 'ENOENT') {
      throw new Error('找不到原型目录或 prototype.json。请进入原型目录，或通过 --workspace 指定目录。');
    }
    throw error;
  }
}

function verify(workspace) {
  let failed = false;
  const isPublicFile = publicFiles(workspace);
  const registeredNumbers = new Map();
  for (const page of workspace.pages.values()) {
    try {
      console.log('[通过] ' + page.id + ' · ' + verifyPage(workspace, page, isPublicFile, registeredNumbers) + ' 项标注');
    } catch (error) {
      console.error('[失败] ' + page.id + ' · ' + error.message);
      failed = true;
    }
  }
  if (failed) process.exitCode = 1;
}

function reportMissingFiles(workspace) {
  for (const { id, entry, spec } of workspace.pages.values()) {
    for (const [label, file] of [['页面入口', entry], ['规格文件', spec]]) {
      try { regularFile(workspace.root, file); }
      catch { console.warn('[警告] ' + id + ' · ' + label + '不可用 ' + file + '。请核对文件与 prototype.json 登记。'); }
    }
  }
}

async function main(args) {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      workspace: { type: 'string' },
      demo: { type: 'boolean' },
      port: { type: 'string' },
      template: { type: 'string' },
      page: { type: 'string' },
      review: { type: 'string' },
      outline: { type: 'boolean' },
      section: { type: 'string' },
      revision: { type: 'string' },
      help: { type: 'boolean' }
    }
  });
  const [command, directory] = positionals;
  if (values.help || (!command && !args.length)) return console.log(usage);
  if (command === 'context' || command === 'verify-delivery') {
    if (positionals.length !== 1 || values.port !== undefined || values.template !== undefined) throw new Error(usage);
    const workspace = openWorkspace(values);
    const page = workspace.pages.get(values.page);
    if (!page) throw new Error('请用 --page 指定已登记的页面 ID。');
    if (command === 'context') {
      if (values.review !== undefined || values.outline) throw new Error(usage);
      const context = await readSpecification(workspace, page, { section: values.section ?? 'context', revision: values.revision });
      return console.log(JSON.stringify(context));
    }
    if (values.section !== undefined || values.revision !== undefined) throw new Error(usage);
    const { inspectDeliveryOutline, verifyDelivery } = require('../core/module-delivery');
    if (values.outline) {
      if (values.review !== undefined) throw new Error(usage);
      return console.log(JSON.stringify(inspectDeliveryOutline(workspace, page), null, 2));
    }
    const result = await verifyDelivery(workspace, page, values.review);
    return console.log('[模块交付通过] ' + result.spec + ' · ' + result.revision + ' · 独立审核 ' + result.reviewer);
  }
  if ([values.page, values.review, values.section, values.revision, values.outline].some(value => value !== undefined)) throw new Error(usage);
  if (command === 'init') {
    if (positionals.length > 2 || directory === '' || values.workspace !== undefined ||
        values.demo !== undefined || values.port !== undefined) throw new Error(usage);
    const target = initializeWorkspace(directory ?? '.', values.template ?? 'minimal');
    console.log('已创建原型工作区 ' + target);
    return;
  }
  if (values.template !== undefined) throw new Error('--template 仅用于 init');
  if (positionals.length !== 1 || !['serve', 'verify'].includes(command)) throw new Error(usage);
  if (command === 'verify') {
    if (values.port !== undefined) throw new Error('--port 仅用于 serve');
    return verify(openWorkspace(values));
  }
  const port = Number(values.port ?? '3000');
  if ((values.port !== undefined && !/^\d+$/u.test(values.port)) || !Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error('--port 需要 0 至 65535 的整数');
  }
  const workspace = openWorkspace(values);
  reportMissingFiles(workspace);
  const server = createPreview(workspace);
  server.once('error', error => {
    console.error('[失败] ' + (error.code === 'EADDRINUSE'
      ? '端口 ' + port + ' 已被占用。请用 --port 另选端口，或用 --port 0 自动分配。' : error.message));
    process.exitCode = 1;
  });
  server.listen(port, '127.0.0.1', () => console.log('原型预览已启动 http://127.0.0.1:' + server.address().port));
}

main(process.argv.slice(2)).catch(error => {
  console.error('[失败] ' + error.message);
  process.exitCode = 1;
});

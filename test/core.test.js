'use strict';

const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { createInterface } = require('node:readline');
const { test } = require('node:test');
const { createPreview } = require('../core/server');
const { parseSpecification, verifyPage } = require('../core/specification');
const { loadWorkspace } = require('../core/workspace');

const demo = path.join(__dirname, '..', 'example');
const cli = path.join(__dirname, '..', 'bin', 'prototype.js');
const drawerAssets = '<link rel="stylesheet" href="/_prototype/ui.css">' +
  '<script defer src="/_prototype/drawer.js"></script>';
const table = [
  '## 交互标注点',
  '',
  '| ID | 名称 | 操作说明 | 预期结果 |',
  '| --- | --- | --- | --- |',
  '| inspect | 查看 | 点击查看 | 显示详情 |'
].join('\n');

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'prototype-core-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const manifest = {
    schemaVersion: 1,
    title: '临时原型',
    pages: [{ id: 'detail', title: '详情', entry: 'pages/detail.html', spec: 'specs/detail.md' }]
  };
  await fs.mkdir(path.join(root, 'pages'));
  await fs.mkdir(path.join(root, 'specs'));
  await fs.writeFile(path.join(root, 'prototype.json'), JSON.stringify(manifest));
  await fs.writeFile(path.join(root, 'pages', 'detail.html'), drawerAssets + '<button data-interaction-id="inspect">查看</button>');
  await fs.writeFile(path.join(root, 'specs', 'detail.md'), '# 详情\n\n' + table);
  return { root, manifest };
}

async function listen(t, directory) {
  const server = createPreview(loadWorkspace(directory));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
  return route => fetch('http://127.0.0.1:' + server.address().port + route);
}

test('规格保留行内代码并转义原始 HTML', () => {
  const spec = parseSpecification('# 说明\n\n\x60**原文**\x60 和 \x60[示例](./example)\x60\n\n<span>普通文本</span>\n\n' + table);
  assert.match(spec.html, /<code>\*\*原文\*\*<\/code>/u);
  assert.match(spec.html, /<code>\[示例\]\(\.\/example\)<\/code>/u);
  assert.match(spec.html, /&lt;span&gt;普通文本&lt;\/span&gt;/u);
  assert.deepEqual(spec.annotations, [{ id: 'inspect', name: '查看', action: '点击查看', expected: '显示详情', code: 'I01' }]);
});

test('拒绝重复标注、错误表头和未闭合代码围栏', () => {
  assert.throws(() => parseSpecification(table + '\n| inspect | 查看 | 点击 | 打开 |'), /重复/u);
  assert.throws(() => parseSpecification(table.replace('预期结果', '其他列')), /四列/u);
  assert.throws(() => parseSpecification('\x60\x60\x60js\nconst value = 1'), /未闭合/u);
  assert.throws(() => parseSpecification('\x60\x60\x60\n    \x60\x60\x60'), /未闭合/u);
});

test('旧式标注沿用七类推断规则，显式值优先并按页补齐', () => {
  const specification = [
    '## 交互标注点',
    '| 标注编码 | ID | 名称 | 操作说明 | 预期结果 |',
    '| --- | --- | --- | --- | --- |',
    '|     | metric-grid | 指标 | 查看 | 展示 |',
    '|     | action-map-hotspot | 地图 | 点击 | 联动 |',
    '|     | page-feedback | 反馈 | 点击 | 提交 |',
    '| a99 | explicit-action | 导出 | 点击 | 下载 |',
    '|     | page-filter | 筛选 | 查看 | 展示 |',
    '|     | task-list | 清单 | 查看 | 展示 |',
    '|     | query-dialog-help | 向导 | 查看 | 展示 |',
    '|     | info-modal | 弹窗 | 查看 | 展示 |',
    '|     | plain | 说明 | 查看 | 展示 |'
  ].join('\n');
  assert.deepEqual(parseSpecification(specification).annotations.map(item => item.code),
    ['K01', 'C01', 'A100', 'A99', 'F01', 'T01', 'F02', 'M01', 'I01']);
  assert.throws(() => parseSpecification(specification.replace('|     | plain', '| A99 | plain')), /编码无效或重复/u);
  assert.throws(() => parseSpecification(specification.replace('a99', 'L01')), /编码无效或重复/u);
  assert.throws(() => parseSpecification(specification.replace('a99', 'A00')), /编码无效或重复/u);
});

test('新分类可显式登记并带上各自的详情，页面正文照常渲染', () => {
  const { annotations, annotationTypes, html } = parseSpecification([
    '## 交互标注点',
    '',
    '| 标注编码 | ID | 名称 | 操作说明 | 预期结果 | 全局编号 |',
    '| --- | --- | --- | --- | --- | --- |',
    '| e01 | choose-region | 选择地区 | 从列表选取 | 显示已选地区 | AN-DEMO-000001 |',
    '| S01 | show-result | 报名结果 | 查看结果 | 显示报名成功 | |',
    '| N01 | view-detail | 查看详情 | 打开详情 | 显示所选记录 | |',
    '',
    '### choose-region',
    '',
    '- 关联字典：地区',
    '- 录入约束: 每次选择一个地区',
    '### view-detail',
    '',
    '- 跳转目标：记录详情',
    '- 异常反馈：记录不存在时显示提示',
    '',
    '## 规格正文',
    '',
    '### show-result',
    '',
    '此处是正文。'
  ].join('\r\n'));
  assert.equal(Object.keys(annotationTypes).length, 10);
  assert.deepEqual(annotationTypes.E, { name: '录入与配置', actionLabel: '录入方式', expectedLabel: '录入结果' });
  assert.equal(annotationTypes.S.name, '状态与反馈');
  assert.equal(annotationTypes.N.name, '导航与跳转');
  assert.deepEqual(annotations.map(item => item.code), ['E01', 'S01', 'N01']);
  assert.equal(annotations[0].number, 'AN-DEMO-000001');
  assert.deepEqual(annotations[0].details, [
    { label: '关联字典', text: '地区' }, { label: '录入约束', text: '每次选择一个地区' }
  ]);
  assert.equal(annotations[1].details, undefined);
  assert.deepEqual(annotations[2].details, [
    { label: '跳转目标', text: '记录详情' }, { label: '异常反馈', text: '记录不存在时显示提示' }
  ]);
  assert.match(html, /此处是正文/u);
  assert.doesNotMatch(html, /每次选择一个地区|记录不存在时显示提示/u);
});

test('标注详情拒绝无对应编号、重复、不适用和格式错误的字段', () => {
  const details = '\n\n### inspect\n\n- 前置条件：记录可读';
  const invalid = [
    [details.replace('inspect', 'unknown'), /找不到对应 ID：unknown（第 7 行）/u],
    [details + details, /详情重复：inspect/u],
    [details + '\n- 前置条件：页面可见', /详情字段重复「前置条件」：inspect/u],
    [details.replace('前置条件', '关联字典'), /I01 不支持详情字段「关联字典」：inspect/u],
    [details.replace('：记录可读', '：'), /须使用.*inspect/u],
    [details.split('\n').slice(0, -1).join('\n'), /至少填写一个字段：inspect/u]
  ];
  for (const [suffix, message] of invalid) {
    assert.throws(() => parseSpecification(table + suffix), message);
  }
});

test('校验全局编号格式和跨页唯一性，旧规格可省略编号', async t => {
  const { root, manifest } = await fixture(t);
  const numbered = table.split('\n').map((line, index) => {
    if (index < 2) return line;
    return line + [' 全局编号 |', ' --- |', ' an-demo-000001 |'][index - 2];
  }).join('\n');
  assert.equal(parseSpecification(numbered).annotations[0].number, 'AN-DEMO-000001');
  assert.equal(parseSpecification(table).annotations[0].number, undefined);
  assert.throws(() => parseSpecification(numbered.replace('000001', '000000')), /全局编号无效/u);
  assert.throws(() => parseSpecification(numbered + '\n| second | 次要 | 查看 | 展示 | AN-DEMO-000001 |'),
    /全局编号无效或重复/u);

  await fs.writeFile(path.join(root, 'specs', 'detail.md'), numbered);
  await fs.writeFile(path.join(root, 'specs', 'other.md'), numbered);
  await fs.copyFile(path.join(root, 'pages', 'detail.html'), path.join(root, 'pages', 'other.html'));
  manifest.pages.push({ id: 'other', title: '另一个页面', entry: 'pages/other.html', spec: 'specs/other.md' });
  await fs.writeFile(path.join(root, 'prototype.json'), JSON.stringify(manifest));
  const result = spawnSync(process.execPath, [cli, 'verify', '--workspace', root], { encoding: 'utf8' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /全局编号重复 AN-DEMO-000001（detail#inspect、other#inspect）/u);
});

test('规格章节在代码围栏中作为普通文本处理', () => {
  const spec = parseSpecification('\x60\x60\x60md\n' + table + '\n\x60\x60\x60');
  assert.equal(spec.annotations.length, 0);
  assert.match(spec.html, /<pre><code>## 交互标注点/u);
});

test('样例中的标注有唯一可核对的源锚点', () => {
  const workspace = loadWorkspace(demo);
  assert.equal(verifyPage(workspace, workspace.pages.get('tasks')), 2);
});

test('命令使用当前原型目录，内置示例需要显式选择', async t => {
  const { root } = await fixture(t);
  const nested = path.join(root, 'pages');
  const run = (cwd, ...args) => spawnSync(process.execPath, [cli, ...args], { cwd, encoding: 'utf8' });
  for (const result of [run(root, 'verify'), run(nested, 'verify', '--workspace', root)]) {
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /detail/u);
  }
  const absent = run(nested, 'verify');
  assert.equal(absent.status, 1);
  assert.match(absent.stderr, /prototype\.json.*--workspace/u);
  const optIn = run(nested, 'verify', '--demo');
  assert.equal(optIn.status, 0, optIn.stderr);
  assert.match(optIn.stdout, /tasks/u);
  const conflict = run(nested, 'verify', '--demo', '--workspace', root);
  assert.equal(conflict.status, 1);
  assert.match(conflict.stderr, /只能选择一个/u);
});

test('init 可在不存在的目录和空目录生成两种模板，并保护已有文件', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'prototype-init-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const run = (...args) => spawnSync(process.execPath, [cli, ...args], { cwd: root, encoding: 'utf8' });
  const minimal = path.join(root, '最小 原型');
  assert.equal(run('init', minimal).status, 0);
  const checked = run('verify', '--workspace', minimal);
  assert.equal(checked.status, 0, checked.stderr);
  assert.match(checked.stdout, /start · 1 项标注/u);
  const journey = path.join(root, '多页');
  await fs.mkdir(journey);
  const prepared = run('init', journey, '--template', 'journey');
  assert.equal(prepared.status, 0, prepared.stderr);
  const multi = run('verify', '--workspace', journey);
  assert.equal(multi.status, 0, multi.stderr);
  assert.match(multi.stdout, /complete · 2 项标注/u);
  const saved = await fs.readFile(path.join(journey, 'prototype.json'));
  assert.match(run('init', journey).stderr, /空目录/u);
  assert.deepEqual(await fs.readFile(path.join(journey, 'prototype.json')), saved);
  assert.match(run('init', 'bad', '--template', 'invalid').stderr, /minimal 或 journey/u);
  await assert.rejects(fs.stat(path.join(root, 'bad')), { code: 'ENOENT' });
});

test('启动诊断指出缺失登记，健康页面继续可用，占用端口有恢复提示', { timeout: 12000 }, async t => {
  const { root, manifest } = await fixture(t);
  manifest.pages.push({ id: 'missing', title: '缺失页', entry: 'pages/missing.html', spec: 'specs/missing.md' });
  await fs.writeFile(path.join(root, 'prototype.json'), JSON.stringify(manifest));
  const child = spawn(process.execPath, [cli, 'serve', '--workspace', root, '--port', '0']);
  const closed = once(child, 'close');
  t.after(async () => { child.kill(); await closed; });
  let diagnostic = '';
  child.stderr.setEncoding('utf8').on('data', chunk => { diagnostic += chunk; });
  const output = createInterface({ input: child.stdout });
  const address = await Promise.race([
    once(output, 'line').then(([line]) => new URL(line.split(' ').at(-1))),
    closed.then(() => { throw new Error(diagnostic || '预览提前退出'); })
  ]);
  const collision = spawnSync(process.execPath,
    [cli, 'serve', '--workspace', root, '--port', address.port], { encoding: 'utf8' });
  assert.equal(collision.status, 1);
  assert.match(collision.stderr, new RegExp('端口 ' + address.port + ' 已被占用.*--port 0', 'u'));
  const healthy = await fetch(new URL('/pages/detail.html', address));
  assert.equal(healthy.status, 200);
  await healthy.text();
  const broken = await fetch(new URL('/pages/missing.html', address));
  assert.equal(broken.status, 404);
  await broken.text();
  assert.match(diagnostic, /missing · 页面入口不可用 pages\/missing\.html/u);
  assert.match(diagnostic, /missing · 规格文件不可用 specs\/missing\.md/u);
});

test('标注检查忽略注释、属性文本和脚本中的伪锚点', async t => {
  const { root } = await fixture(t);
  const workspace = loadWorkspace(root);
  const file = path.join(root, 'pages', 'detail.html');
  const page = workspace.pages.get('detail');
  assert.equal(verifyPage(workspace, page), 1);
  await fs.writeFile(file, drawerAssets + '<!-- <button data-interaction-id="inspect"> -->' +
    '<input title="data-interaction-id=inspect">' +
    '<script>const snippet = \'<button data-interaction-id="inspect">\';</script>');
  assert.throws(() => verifyPage(workspace, page), /缺少页面标注 inspect/u);
  await fs.writeFile(file, drawerAssets + '<button data-interaction-id="inspect"></button><div data-interaction-id=inspect></div>');
  assert.throws(() => verifyPage(workspace, page), /重复/u);
});

test('规格按 Markdown 解析围栏、嵌套列表、相对链接和重复标题', () => {
  const four = '\x60'.repeat(4);
  const { html, annotations } = parseSpecification([
    '# 设计 说明', '[跳转](#设计-说明) [第二节](#设计-说明-2) [同目录](./more.md)',
    '', '- 一级', '  - 二级', '', four + 'md', '## 交互标注点', four,
    '', '# 设计 说明', '[外部](https://example.com) [邮件](mailto:test@example.com)', '',
    '[图片资源](../assets/图.png) [非法](javascript:alert%281%29) [协议相对](//example.com)',
    '', table
  ].join('\n'), 'specs/detail.md');
  assert.match(html, /id="prototype-spec-heading-设计-说明"/u);
  assert.match(html, /id="prototype-spec-heading-设计-说明-2"/u);
  assert.match(html, /href="#prototype-spec-heading-%E8%AE%BE%E8%AE%A1-%E8%AF%B4%E6%98%8E-2"/u);
  assert.match(html, /<li>一级\s*<ul>\s*<li>二级/u);
  assert.match(html, /<pre><code>## 交互标注点/u);
  assert.match(html, /href="\/specs\/more.md"/u);
  assert.match(html, /href="\/assets\/%E5%9B%BE.png"/u);
  assert.match(html, /href="https:\/\/example.com"/u);
  assert.match(html, /href="mailto:test@example.com"/u);
  assert.doesNotMatch(html, /href="(?:javascript:|\/\/)/u);
  assert.equal(annotations.length, 1);
  assert.match(parseSpecification('> ~~~\n> 内容\n> ~~~').html, /<blockquote>\s*<pre><code>内容/u);
});

test('校验匹配浏览器解码后的锚点，并要求页面接入有效的抽屉资源', async t => {
  const { root } = await fixture(t);
  const workspace = loadWorkspace(root);
  const page = workspace.pages.get('detail');
  const file = path.join(root, page.entry);
  await fs.writeFile(file, drawerAssets + '<noscript><button data-interaction-id="inspect"></button></noscript>' +
    '<template><input data-interaction-id="inspect"></template>');
  assert.throws(() => verifyPage(workspace, page), /缺少页面标注 inspect/u);

  const live = '<textarea data-interaction-id="insp&#101;ct"></textarea>';
  await fs.writeFile(file, drawerAssets + live);
  assert.equal(verifyPage(workspace, page), 1);
  await fs.writeFile(file, drawerAssets + live + '<button data-interaction-id="inspect"></button>');
  assert.throws(() => verifyPage(workspace, page), /重复的页面标注 inspect/u);

  await fs.writeFile(file, live + '<template>' + drawerAssets + '</template>');
  assert.throws(() => verifyPage(workspace, page), /缺少可执行的 .*drawer.js.*缺少适用于屏幕的 .*ui.css/u);
  await fs.writeFile(file, live +
    '<link rel="stylesheet" href="/_prototype/ui.css"><script type="application/json" src="/_prototype/drawer.js"></script>');
  assert.throws(() => verifyPage(workspace, page), /缺少可执行的 .*drawer.js/u);
  await fs.writeFile(file, live +
    '<link rel="stylesheet" href="../_prototype/ui.css?1"><script src="/_prototype/drawer.js?1"></script>');
  assert.equal(verifyPage(workspace, page), 1);
  for (const media of ['print', 'only print', 'print, ', 'screen and (min-width: 1400px)']) {
    await fs.writeFile(file, live + drawerAssets.replace('rel="stylesheet"', 'rel="stylesheet" media="' + media + '"'));
    assert.throws(() => verifyPage(workspace, page), /适用于屏幕/u, media);
  }
  await fs.writeFile(file, live + drawerAssets.replace('rel="stylesheet"', 'rel="stylesheet" media="print, screen"'));
  assert.equal(verifyPage(workspace, page), 1);
});

test('verify 报告缺失章节和不可预览文件，允许已注册链接及外部链接', async t => {
  const { root } = await fixture(t);
  const workspace = loadWorkspace(root);
  const page = workspace.pages.get('detail');
  await fs.mkdir(path.join(root, 'assets'));
  await fs.writeFile(path.join(root, 'assets', '示例.json'), '{}');
  await fs.writeFile(path.join(root, 'pages', 'draft.html'), 'draft');
  const markdown = '# 操作规则\n\n[章节](#操作规则) [文件](../assets/示例.json?v=1)' +
    ' [页面](../pages/detail.html) [清单](/_prototype/pages.json) [外部](https://example.com)\n\n';
  const file = path.join(root, page.spec);
  await fs.writeFile(file, markdown + table);
  assert.equal(verifyPage(workspace, page), 1);
  await fs.writeFile(file, markdown + '[断章](#缺失) [未登记](../pages/draft.html) [无文件](../assets/missing.json)\n\n' + table);
  assert.throws(() => verifyPage(workspace, page), /specs\/detail\.md.*找不到规格标题.*draft\.html.*missing\.json/u);
});

test('清单拒绝重复入口和越界目录', async t => {
  const { root, manifest } = await fixture(t);
  const file = path.join(root, 'prototype.json');
  manifest.pages.push({ ...manifest.pages[0], id: 'second' });
  await fs.writeFile(file, JSON.stringify(manifest));
  assert.throws(() => loadWorkspace(root), /重复/u);
  manifest.pages.pop();
  manifest.pages[0].spec = 'pages/detail.md';
  await fs.writeFile(file, JSON.stringify(manifest));
  assert.throws(() => loadWorkspace(root), /specs/u);
  manifest.pages[0].spec = 'specs/../detail.md';
  await fs.writeFile(file, JSON.stringify(manifest));
  assert.throws(() => loadWorkspace(root), /路径/u);
});

test('实际 HTTP 预览可读取登记页面、规格和核心资源', async t => {
  const get = await listen(t, demo);
  const portal = await get('/');
  assert.equal(portal.status, 200);
  const portalHtml = await portal.text();
  assert.match(portalHtml, /href="\/pages\/tasks\/index.html"/u);
  assert.match(portalHtml, /核对每个操作的预期结果/u);
  const response = await get('/pages/tasks/index.html');
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-security-policy'), /default-src 'self'/u);
  const pageHtml = await response.text();
  assert.match(pageHtml, /data-interaction-id="add-task"/u);
  assert.match(pageHtml, /这个示例演示如何核对原型/u);
  const cached = await fetch(response.url, { headers: { 'If-None-Match': response.headers.get('etag') } });
  assert.equal(cached.status, 304);
  const head = await fetch(response.url, { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(await head.text(), '');
  const catalog = await get('/_prototype/pages.json');
  assert.deepEqual(await catalog.json(), [{ id: 'tasks', title: '待办清单', url: '/pages/tasks/index.html' }]);
  const spec = await get('/_prototype/specs/tasks');
  assert.equal((await spec.json()).annotations.length, 2);
  const script = await get('/_prototype/drawer.js');
  assert.equal(script.status, 200);
  assert.match(await script.text(), /prototype-spec-trigger/u);
  const raw = await get('/specs/tasks.md');
  assert.equal(raw.status, 200);
  assert.match(await raw.text(), /## 交互标注点/u);
});

test('HTTP 仅公开登记内容及指定资源目录', async t => {
  const { root } = await fixture(t);
  await fs.writeFile(path.join(root, 'private.json'), 'private');
  await fs.writeFile(path.join(root, 'pages', 'draft.html'), 'draft');
  await fs.writeFile(path.join(root, 'pages', '.secret.json'), 'private');
  await fs.writeFile(path.join(root, 'pages', 'mock.json'), '{"demo":true}');
  await fs.writeFile(path.join(root, 'specs', 'draft.md'), 'private');
  await fs.mkdir(path.join(root, 'assets'));
  await fs.writeFile(path.join(root, 'assets', 'notes.md'), 'public');
  await fs.writeFile(path.join(root, 'assets', 'draft.html'), 'private');
  await fs.mkdir(path.join(root, 'private'));
  await fs.writeFile(path.join(root, 'private', 'memo.json'), 'private');
  await fs.symlink(path.join(root, 'private'), path.join(root, 'pages', 'linked'),
    process.platform === 'win32' ? 'junction' : 'dir');
  const get = await listen(t, root);
  for (const route of ['/private.json', '/prototype.json', '/pages/draft.html', '/pages/linked/memo.json',
    '/specs/draft.md', '/assets/draft.html']) {
    assert.equal((await get(route)).status, 404, route);
  }
  assert.equal((await get('/pages/.secret.json')).status, 400);
  assert.deepEqual(await (await get('/pages/mock.json')).json(), { demo: true });
  assert.equal(await (await get('/assets/notes.md')).text(), 'public');
  const detail = await get('/pages/detail.html');
  assert.equal(detail.status, 200);
  await detail.text();
  const rejected = await fetch(detail.url, { method: 'POST' });
  assert.equal(rejected.status, 405);
  assert.equal(rejected.headers.get('allow'), 'GET, HEAD');
  const crossHost = await new Promise((resolve, reject) => {
    http.get(detail.url, { headers: { Host: 'example.test' } }, response => {
      response.resume();
      response.on('end', () => resolve(response.statusCode));
      response.on('error', reject);
    }).on('error', reject);
  });
  assert.equal(crossHost, 403);
  const fresh = await get('/_prototype/specs/detail');
  assert.equal((await fresh.json()).annotations.length, 1);
  await fs.writeFile(path.join(root, 'specs', 'detail.md'), '## 交互标注点\n无效内容');
  const invalid = await get('/_prototype/specs/detail');
  assert.equal(invalid.status, 422);
  assert.match(await invalid.text(), /交互标注表/u);
});

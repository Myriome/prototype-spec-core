'use strict';

const assert = require('node:assert/strict');
const { once } = require('node:events');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { chromium, firefox } = require('playwright');
const { createPreview } = require('../core/server');
const { verifyPage } = require('../core/specification');
const { loadWorkspace } = require('../core/workspace');
const { moduleFixture } = require('../test-support/module-fixture');

const demo = path.join(__dirname, '..', 'example');

async function preview(t, directory) {
  const server = createPreview(loadWorkspace(directory));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => {
    server.close(resolve);
    server.closeAllConnections();
  }));
  return 'http://127.0.0.1:' + server.address().port;
}

async function openPage(t, engine, viewport) {
  const browser = await engine.launch();
  t.after(() => browser.close());
  return browser.newPage({ viewport });
}

async function independentWorkspace(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'prototype-browser-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.mkdir(path.join(root, 'pages'));
  await fs.mkdir(path.join(root, 'specs'));
  await fs.mkdir(path.join(root, 'assets'));
  await fs.writeFile(path.join(root, 'prototype.json'), JSON.stringify({
    schemaVersion: 1, title: '合成验收原型',
    pages: [{ id: 'details', title: '详情', entry: 'pages/详情.html', spec: 'specs/details.md' }]
  }));
  await fs.writeFile(path.join(root, 'pages', '详情.html'), [
    '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">',
    '<link rel="stylesheet" href="../_prototype/ui.css">',
    '<link rel="stylesheet" href="/assets/layout.css">',
    '<script src="/_prototype/drawer.js"></script><script defer src="./actions.js"></script></head>',
    '<body><div data-prototype-tools></div><main>',
    '<textarea aria-label="可见控件" data-interaction-id="visib&#108;e"></textarea>',
    '<button hidden data-interaction-id="conditional">条件控件</button>',
    '<button data-interaction-id="dupe">第一个</button>',
    '<template><button data-interaction-id="dupe">第二个</button></template>',
    '<button id="show">显示条件控件</button><button id="duplicate">插入重复控件</button>',
    '</main></body></html>'
  ].join(''));
  await fs.writeFile(path.join(root, 'pages', 'actions.js'), [
    "document.querySelector('#show').onclick = () => { document.querySelector('[hidden]').hidden = false; };",
    "document.querySelector('#duplicate').onclick = () => { document.querySelector('main').append(document.querySelector('template').content.cloneNode(true)); };"
  ].join('\n'));
  await fs.writeFile(path.join(root, 'assets', 'layout.css'),
    '[data-interaction-id="conditional"] { position: fixed; top: 12rem; right: 1rem; }');
  await fs.writeFile(path.join(root, 'specs', 'details.md'), [
    '# 使用说明', '', '[跳到章节](#操作规则) · [下载合成数据](../assets/mock.json)', '',
    '## 操作规则', '', '阅读原型操作。', '', '## 交互标注点', '',
    '| ID | 名称 | 操作说明 | 预期结果 | 全局编号 |',
    '| --- | --- | --- | --- | --- |',
    '| visible | 定位可见 | 查看 | 可见 | AN-DEMO-000001 |',
    '| conditional | 定位条件 | 查看 | 条件呈现 | AN-QA-000001 |',
    '| dupe | 定位重复 | 查看 | 重复时提示 | |'
  ].join('\n'));
  await fs.writeFile(path.join(root, 'assets', 'mock.json'), '{"example":true}');
  return root;
}

for (const [name, engine] of Object.entries({ chromium, firefox })) {
  test(name + ' 旧单页正文错列仍可打开并显示章节行号', { timeout: 20000 }, async t => {
    const root = await independentWorkspace(t);
    const file = path.join(root, 'specs', 'details.md');
    await fs.appendFile(file, ['','## 权限矩阵','| 区域 | 状态 | 控制 |','| --- | --- | --- |',
      '| 登记区 | | 已登记 | 只读 |', '| 核对区 | 已登记 | 只读 |', ''].join('\n'));
    const url = await preview(t, root);
    const page = await openPage(t, engine, { width: 390, height: 844 });
    await page.goto(url + '/pages/详情.html');
    await page.getByRole('button', { name: '查看规格与标注' }).click();
    const drawer = page.getByRole('dialog');
    await drawer.getByRole('tab', { name: '页面规格' }).click();
    await drawer.getByRole('heading', { name: '权限矩阵' }).waitFor();
    await drawer.getByText(/权限矩阵.*第\s*\d+\s*行.*3.*4/).waitFor({ timeout: 2000 });
    const matrix = drawer.getByRole('table');
    const columns = await matrix.getByRole('columnheader').allTextContents();
    const values = await matrix.getByRole('row').last().getByRole('cell').allTextContents();
    assert.deepEqual(Object.fromEntries(columns.map((field, i) => [field, values[i]])),
      { 区域: '核对区', 状态: '已登记', 控制: '只读' });
  });
  test(name + ' 共享规格抽屉按页加载、定位、保留备注并下载同一版全文', { timeout: 45000 }, async t => {
    const { root, bytes, spec } = await moduleFixture(t);
    const url = await preview(t, root);
    const page = await openPage(t, engine, { width: 390, height: 844 });
    for (const id of ['record', 'check']) {
      await page.goto(url + '/pages/' + id + '.html');
      if (id === 'record') {
        await page.getByRole('button', { name: '页内徽标' }).click();
        await page.getByRole('button', { name: '查看 A01：保存登记' }).click();
      } else {
        await page.getByRole('button', { name: '查看规格与标注' }).click();
      }
      const drawer = page.getByRole('dialog');
      await drawer.locator('[data-prototype-card]').first().waitFor();
      assert.deepEqual(await drawer.locator('[data-prototype-card]').evaluateAll(
        cards => cards.map(card => card.dataset.prototypeCard)), [id + '-action']);
      if (id === 'record') {
        await drawer.getByText('计算算法与口径', { exact: true }).waitFor();
        assert.match(await drawer.innerText(), /首次登记/);
        assert.match(await drawer.innerText(), /原标注 A01/);
        await drawer.getByRole('button', { name: /^定位/ }).click();
        assert.equal(await page.locator('[data-interaction-id]:focus').getAttribute('data-interaction-id'), 'record-save');
        if (!await drawer.isVisible()) await page.getByRole('button', { name: '返回标注' }).click();
      }
      await drawer.getByRole('tab', { name: '页面规格' }).click();
      const chapter = drawer.getByRole('combobox', { name: '规格章节' });
      await chapter.waitFor();
      assert.equal(await chapter.inputValue(), 'page:' + id);
      if (id === 'record') {
        await drawer.getByRole('link', { name: '交接条件' }).click();
        await drawer.getByText('已登记记录可供核对。', { exact: true }).waitFor();
        assert.equal(await chapter.inputValue(), 'flow');
      }
      const downloadEvent = page.waitForEvent('download');
      await drawer.getByRole('button', { name: '下载完整规格' }).click();
      const download = await downloadEvent;
      assert.equal(download.suggestedFilename(), '登记.md');
      assert.deepEqual(await fs.readFile(await download.path()), bytes);
      if (id === 'check') {
        await fs.appendFile(spec, '\r\n');
        await drawer.getByRole('button', { name: '下载完整规格' }).click();
        await drawer.getByText(/规格已更新/).waitFor();
        await drawer.getByRole('button', { name: '关闭' }).click();
        await page.getByRole('button', { name: '查看规格与标注' }).click();
        await drawer.getByRole('tab', { name: '页面规格' }).click();
        const refreshed = page.waitForEvent('download');
        await drawer.getByRole('button', { name: '下载完整规格' }).click();
        assert.deepEqual(await fs.readFile(await (await refreshed).path()), await fs.readFile(spec));
      }
    }
  });
  test(name + ' 多页模板覆盖两条分支、回填、重置和工作区隔离', { timeout: 45000 }, async t => {
    const url = await preview(t, path.join(demo, 'journey'));
    const other = await preview(t, path.join(demo, 'starter'));
    const page = await openPage(t, engine, { width: 390, height: 844 });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(url + '/pages/complete.html');
    await page.getByRole('link', { name: '填写报名' }).click();
    const input = page.getByRole('textbox', { name: '演示姓名' });
    const review = page.getByRole('button', { name: '核对报名', exact: true });
    await review.click();
    assert.equal(await input.evaluate(element => element.validity.valueMissing), true);
    assert.equal(new URL(page.url()).pathname, '/pages/start.html');

    await input.fill('合成学员');
    await page.getByRole('radio', { name: '参加', exact: true }).check();
    await review.click();
    await page.getByText('提交后记录参加。').waitFor();
    const drawer = page.getByRole('dialog', { name: '规格与标注' });
    const badges = page.getByRole('button', { name: '页内徽标' });
    await badges.click();
    await page.getByRole('button', { name: '查看 N01：返回修改', exact: true }).waitFor();
    await badges.click();
    await page.getByRole('button', { name: '查看规格与标注' }).click();
    const state = drawer.getByRole('listitem').filter({ has: page.getByRole('heading', { name: '报名摘要' }) });
    const navigation = drawer.getByRole('listitem').filter({ has: page.getByRole('heading', { name: '返回修改' }) });
    await state.getByText('判定条件', { exact: true }).waitFor();
    await navigation.getByText('跳转目标', { exact: true }).waitFor();
    assert.equal(await navigation.getByText('判定条件', { exact: true }).count(), 0);
    await drawer.getByRole('button', { name: '定位：确认提交', exact: true }).click();
    await page.getByRole('button', { name: '确认提交' }).and(page.locator(':focus')).waitFor();
    await page.getByRole('link', { name: '返回修改' }).click();
    assert.equal(await input.inputValue(), '合成学员');
    assert.equal(await page.getByRole('radio', { name: '参加', exact: true }).isChecked(), true);
    await page.getByRole('radio', { name: '暂不参加' }).check();
    await review.click();
    await page.getByText('提交后记录暂不参加。').waitFor();
    await page.getByRole('button', { name: '确认提交' }).click();
    await page.getByText('合成学员，已记录暂不参加。').waitFor();
    await page.getByRole('button', { name: '重新开始' }).click();
    await input.waitFor();
    assert.equal(await input.inputValue(), '');
    await input.fill('第二次合成报名');
    await page.getByRole('radio', { name: '参加', exact: true }).check();
    await review.click();
    await page.getByRole('button', { name: '确认提交' }).click();
    await page.getByText('第二次合成报名，已记录参加。').waitFor();

    await page.evaluate(() => localStorage.setItem('prototype-qa', 'journey'));
    await page.goto(other + '/pages/index.html');
    assert.equal(await page.evaluate(() => localStorage.getItem('prototype-qa')), null);
    assert.deepEqual(errors, []);
  });

  test(name + ' 示例页校验提交、复制功能编号和描述，窄屏可返回原标注', { timeout: 45000 }, async t => {
    const url = await preview(t, demo);
    const page = await openPage(t, engine, { width: 390, height: 844 });
    await page.goto(url);
    await page.getByRole('link', { name: '待办清单' }).click();
    await page.getByRole('button', { name: '添加', exact: true }).click();
    const input = page.getByRole('textbox', { name: '待办名称' });
    assert.equal(await page.locator('#task-status').textContent(), '请输入待办名称。');
    await input.and(page.locator(':focus')).waitFor();
    await input.fill('  合成回归检查  ');
    await input.press('Enter');
    assert.equal(await page.locator('#tasks li').textContent(), '合成回归检查');
    assert.equal(await input.inputValue(), '');
    assert.equal(await input.getAttribute('aria-invalid'), null);

    const trigger = page.getByRole('button', { name: '查看规格与标注' });
    const dialog = page.getByRole('dialog', { name: '规格与标注' });
    const toggle = page.getByRole('button', { name: '页内徽标' });
    const pageBadge = page.getByRole('button', { name: '查看 A01：添加按钮', exact: true });
    assert.equal(await pageBadge.count(), 0);
    await toggle.click();
    await pageBadge.waitFor();
    assert.equal(await toggle.getAttribute('aria-pressed'), 'true');
    await pageBadge.press('Enter');
    await dialog.getByRole('button', { name: '定位：添加按钮', exact: true }).and(page.locator(':focus')).waitFor();
    const formField = dialog.getByRole('listitem').filter({ has: page.getByRole('heading', { name: '待办名称' }) });
    await formField.getByText('录入约束', { exact: true }).waitFor();
    await dialog.getByRole('button', { name: '关闭' }).press('Escape');
    await pageBadge.and(page.locator(':focus')).waitFor();
    await toggle.click();
    await pageBadge.waitFor({ state: 'hidden' });
    await trigger.click();
    const number = dialog.getByRole('button', { name: '复制功能编号 AN-DEMO-000002', exact: true });
    const description = dialog.getByRole('button', { name: '复制描述：添加按钮', exact: true });
    const locate = dialog.getByRole('button', { name: '定位：添加按钮', exact: true });
    const status = dialog.getByRole('status');
    const fullNumber = dialog.locator('.prototype-annotation-full-id').filter({ hasText: 'AN-DEMO-000002' });
    assert.equal(await number.textContent(), 'A01');
    assert.equal(await fullNumber.isVisible(), false);
    await number.hover();
    await fullNumber.waitFor({ state: 'visible' });
    await dialog.getByRole('button', { name: '关闭' }).hover();
    await fullNumber.waitFor({ state: 'hidden' });
    await number.focus();
    await page.keyboard.press('Tab');
    await page.keyboard.press('Shift+Tab');
    await number.and(page.locator(':focus')).waitFor();
    await fullNumber.waitFor({ state: 'visible' });
    if (name === 'chromium') {
      await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: url });
    }
    await number.click();
    await status.filter({ hasText: '已复制功能编号 AN-DEMO-000002。' }).waitFor();
    if (name === 'chromium') assert.equal(await page.evaluate(() => navigator.clipboard.readText()), 'AN-DEMO-000002');
    await description.press('Enter');
    await status.filter({ hasText: '已复制「添加按钮」的功能描述。' }).waitFor();
    const expected = '添加按钮\n操作说明：点击添加或在输入框按回车提交。\n预期结果：有效名称进入清单，空名称触发提示。';
    if (name === 'chromium') {
      const copied = await page.evaluate(() => navigator.clipboard.readText());
      assert.equal(copied.replaceAll('\r\n', '\n'), expected);
    }
    await formField.getByRole('button', { name: '复制描述：待办名称', exact: true }).click();
    await status.filter({ hasText: '已复制「待办名称」的功能描述。' }).waitFor();
    if (name === 'chromium') {
      assert.match(await page.evaluate(() => navigator.clipboard.readText()), /录入约束：提交时去掉首尾空格。/u);
    }
    assert.equal(await page.locator('#tasks li').count(), 1);

    await page.evaluate(() => Object.defineProperty(navigator.clipboard, 'writeText', {
      configurable: true,
      value: async () => { throw new DOMException('Blocked', 'NotAllowedError'); }
    }));
    await description.click();
    await status.filter({ hasText: /请手动复制/u }).waitFor();
    const manual = dialog.getByRole('textbox', { name: '手动复制内容' });
    assert.equal(await manual.inputValue(), expected);
    assert.deepEqual(await manual.and(page.locator(':focus')).evaluate(element =>
      [element.selectionStart, element.selectionEnd]), [0, expected.length]);

    await locate.click();
    await dialog.waitFor({ state: 'hidden' });
    await page.getByRole('button', { name: '添加', exact: true }).and(page.locator(':focus')).waitFor();
    assert.equal(await page.locator('[data-interaction-id="add-task"]').evaluate(
      element => element.classList.contains('prototype-marker-current')), true);
    await page.getByRole('button', { name: '返回标注' }).click();
    await locate.and(page.locator(':focus')).waitFor();
    await dialog.getByRole('button', { name: '关闭' }).press('Escape');
    await dialog.waitFor({ state: 'hidden' });
    await trigger.and(page.locator(':focus')).waitFor();
    assert.equal(await trigger.getAttribute('aria-expanded'), 'false');
  });

  test(name + ' 独立工作区验证定位错误、动态可见性、重复锚点和文档链接', { timeout: 45000 }, async t => {
    const root = await independentWorkspace(t);
    const workspace = loadWorkspace(root);
    assert.equal(verifyPage(workspace, workspace.pages.get('details')), 3);
    const url = await preview(t, root);
    const page = await openPage(t, engine, { width: 1280, height: 800 });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(url);
    await page.getByRole('link', { name: '详情' }).click();
    const trigger = page.getByRole('button', { name: '查看规格与标注' });
    const dialog = page.getByRole('dialog', { name: '规格与标注' });
    const conditionalBadge = page.getByRole('button', { name: '查看 I02：定位条件', exact: true });
    const duplicateBadge = page.getByRole('button', { name: '查看 I03：定位重复', exact: true });
    await page.getByRole('button', { name: '页内徽标' }).click();
    await duplicateBadge.waitFor();
    assert.equal(await conditionalBadge.isVisible(), false);
    await trigger.click();
    await dialog.getByRole('tab', { name: '交互标注' }).press('ArrowRight');
    assert.equal(await dialog.getByRole('tab', { name: '页面规格' }).getAttribute('aria-selected'), 'true');
    await dialog.getByRole('link', { name: '跳到章节' }).click();
    const fragment = '#prototype-spec-heading-' + encodeURIComponent('操作规则');
    await page.waitForURL(current => current.hash === fragment);
    const assetLink = await dialog.getByRole('link', { name: '下载合成数据' }).getAttribute('href');
    assert.equal(assetLink, '/assets/mock.json');
    assert.deepEqual(await (await page.request.get(url + assetLink)).json(), { example: true });

    await dialog.getByRole('tab', { name: '交互标注' }).click();
    const locateVisible = dialog.getByRole('button', { name: '定位：定位可见', exact: true });
    const locateConditional = dialog.getByRole('button', { name: '定位：定位条件', exact: true });
    assert.equal(await dialog.getByRole('button', { name: '复制功能编号 AN-DEMO-000001', exact: true }).textContent(), 'I01');
    assert.equal(await dialog.getByRole('button', { name: '复制功能编号 AN-QA-000001', exact: true }).textContent(), 'I02');
    const legacyCard = dialog.getByRole('listitem').filter({ has: page.getByRole('heading', { name: '定位重复' }) });
    await legacyCard.waitFor();
    assert.equal(await legacyCard.getByRole('button', { name: /复制功能编号/u }).count(), 0);
    await locateVisible.click();
    await page.getByRole('textbox', { name: '可见控件' }).and(page.locator(':focus')).waitFor();
    assert.equal(await dialog.isVisible(), true);
    await locateConditional.click();
    const status = dialog.getByRole('status');
    await status.waitFor();
    assert.match(await status.textContent(), /当前页面状态下找不到/u);
    assert.equal(await page.locator('.prototype-marker-current').count(), 0);
    await dialog.getByRole('button', { name: '关闭' }).click();
    await page.getByRole('button', { name: '显示条件控件' }).click();
    await conditionalBadge.waitFor();
    await trigger.click();
    await locateConditional.click();
    await page.getByRole('button', { name: '条件控件' }).and(page.locator(':focus')).waitFor();
    assert.equal(await dialog.getAttribute('data-side'), 'left');
    await locateVisible.click();
    await page.getByRole('textbox', { name: '可见控件' }).and(page.locator(':focus')).waitFor();
    assert.equal(await dialog.getAttribute('data-side'), 'right');
    await dialog.getByRole('button', { name: '关闭' }).click();
    await page.getByRole('button', { name: '插入重复控件' }).click();
    await duplicateBadge.waitFor({ state: 'hidden' });
    await trigger.click();
    await dialog.getByRole('button', { name: '定位：定位重复', exact: true }).click();
    await status.waitFor();
    assert.match(await status.textContent(), /多个同名标注/u);
    assert.equal(await page.locator('.prototype-marker-current').count(), 0);
    await dialog.getByRole('button', { name: '关闭' }).click();
    await page.evaluate(() => {
      const modal = document.createElement('dialog');
      modal.setAttribute('aria-label', '业务弹窗');
      modal.style.width = '320px';
      modal.style.height = '120px';
      const marker = document.querySelector('[data-interaction-id="conditional"]');
      marker.style.position = 'static';
      modal.append(marker);
      document.body.append(modal);
      modal.showModal();
    });
    const modal = page.getByRole('dialog', { name: '业务弹窗' });
    await modal.getByRole('button', { name: '查看 I02：定位条件', exact: true }).click();
    await modal.getByRole('dialog', { name: '规格与标注' }).waitFor();
    await locateConditional.and(page.locator(':focus')).waitFor();
    await dialog.getByRole('button', { name: '关闭' }).press('Escape');
    await dialog.waitFor({ state: 'hidden' });
    await conditionalBadge.and(page.locator(':focus')).waitFor();
    assert.equal(await modal.isVisible(), true);
    await page.setViewportSize({ width: 390, height: 844 });
    await conditionalBadge.click();
    await locateConditional.click();
    await dialog.waitFor({ state: 'hidden' });
    await modal.getByRole('button', { name: '条件控件' }).and(page.locator(':focus')).waitFor();
    await modal.getByRole('button', { name: '返回标注' }).click();
    await locateConditional.and(page.locator(':focus')).waitFor();
    assert.deepEqual(errors, []);
  });
}

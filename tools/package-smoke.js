'use strict';

const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { test } = require('node:test');

const repository = path.resolve(__dirname, '..');
const manifest = require('../package.json');
const npmCli = process.env.npm_execpath;
const [mode, destination, ...extra] = process.argv.slice(2);
const release = mode === '--release';

function run(cwd, command, ...args) {
  const result = spawnSync(command, args, { cwd, encoding: 'utf8', timeout: 120000 });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, result.stdout + '\n' + result.stderr);
  return result.stdout;
}

function npm(cwd, ...args) {
  return run(cwd, process.execPath, npmCli, ...args);
}

function start(program, workspace, cwd, onStop) {
  const child = spawn(process.execPath, [program, 'serve', '--port', '0', '--workspace', workspace], {
    cwd, stdio: ['ignore', 'pipe', 'pipe']
  });
  const closed = once(child, 'close').catch(() => {});
  onStop(async () => {
    child.kill();
    await closed;
  });
  return new Promise((resolve, reject) => {
    let output = '';
    let errors = '';
    const timer = setTimeout(() => fail(new Error('预览启动超时：' + output + errors)), 15000);
    function fail(error) {
      clearTimeout(timer);
      reject(error);
    }
    child.once('error', fail);
    child.once('exit', code => fail(new Error('预览提前结束：' + code + '\n' + errors)));
    child.stderr.setEncoding('utf8').on('data', text => { errors += text; });
    child.stdout.setEncoding('utf8').on('data', text => {
      output += text;
      const address = /http:\/\/127\.0\.0\.1:\d+/u.exec(output);
      if (address) {
        clearTimeout(timer);
        resolve(address[0]);
      }
    });
  });
}

async function checkPreview(program, workspace, cwd) {
  let stop;
  try {
    const address = await start(program, workspace, cwd, cleanup => { stop = cleanup; });
    const options = { signal: AbortSignal.timeout(15000) };
    const portal = await fetch(address, options);
    assert.equal(portal.status, 200);
    assert.match(await portal.text(), /活动报名演示/u);
    const listing = await fetch(address + '/_prototype/pages.json', options);
    assert.equal(listing.status, 200);
    const pages = await listing.json();
    assert.deepEqual(pages.map(page => page.id), ['start', 'review', 'complete']);
    for (const page of pages) {
      assert.equal((await fetch(address + page.url, options)).status, 200);
      const specification = await fetch(address + '/_prototype/specs/' + page.id, options);
      assert.equal(specification.status, 200);
      assert.ok((await specification.json()).annotations.length > 0);
    }
    assert.equal((await fetch(address + '/assets/journey.js', options)).status, 200);
  } finally {
    await stop?.();
  }
}

async function checkPackage(temp) {
  const unpack = path.join(temp, 'unpack');
  const install = path.join(temp, 'install');
  const elsewhere = path.join(temp, 'elsewhere');
  await fs.mkdir(unpack);
  await fs.mkdir(install);
  await fs.mkdir(elsewhere);

  const [preview] = JSON.parse(npm(repository, 'pack', '--dry-run', '--json'));
  const paths = preview.files.map(file => file.path).sort();
  const required = ['README.md', 'package.json', 'LICENSE', ...manifest.files];
  for (const file of required) assert.ok(paths.includes(file), '包缺少 ' + file);
  for (const file of paths) {
    assert.ok(required.includes(file) || /^LICENSE(?:\.[\w-]+)?$/iu.test(file), '包包含额外文件 ' + file);
  }

  const [packed] = JSON.parse(npm(repository, 'pack', '--json', '--pack-destination', temp));
  assert.deepEqual(packed.files.map(file => file.path).sort(), paths);
  const tarball = path.join(temp, packed.filename);
  // GNU tar treats the colon in a Windows drive letter as a remote archive separator.
  run(unpack, 'tar', '-xf', path.relative(unpack, tarball));
  const extracted = path.join(unpack, 'package');
  npm(extracted, 'ci', '--omit=dev');
  assert.match(npm(extracted, 'test'), /tasks.*2 项标注/u);

  const extractedCli = path.join(extracted, 'bin', 'prototype.js');
  const unpackedWorkspace = path.join(temp, '解包 原型');
  const unpacked = (...args) => run(elsewhere, process.execPath, extractedCli, ...args);
  assert.match(unpacked('init', unpackedWorkspace, '--template', 'journey'), /已创建原型工作区/u);
  assert.match(unpacked('verify', '--workspace', unpackedWorkspace), /complete.*2 项标注/u);
  await checkPreview(extractedCli, unpackedWorkspace, elsewhere);

  await fs.writeFile(path.join(install, 'package.json'), '{"name":"prototype-smoke","private":true}');
  npm(install, 'install', '--omit=dev', tarball);
  const installed = (...args) => npm(install, 'exec', '--offline', '--', 'prototype-spec', ...args);
  const installedWorkspace = path.join(temp, '安装 原型');
  assert.match(installed('init', installedWorkspace, '--template', 'journey'), /已创建原型工作区/u);
  assert.match(installed('verify', '--workspace', installedWorkspace), /complete.*2 项标注/u);
  const installedCli = path.join(install, 'node_modules', manifest.name, 'bin', 'prototype.js');
  await checkPreview(installedCli, installedWorkspace, elsewhere);
  return packed;
}

async function savePackage(outputDirectory, filename, content) {
  await fs.mkdir(outputDirectory);
  const output = path.join(outputDirectory, filename);
  const partial = path.join(outputDirectory, '.' + filename + '.partial');
  try {
    await fs.writeFile(partial, content, { flag: 'wx' });
    await fs.rename(partial, output);
  } catch (error) {
    await fs.rm(partial, { force: true }).catch(() => {});
    await fs.rmdir(outputDirectory).catch(() => {});
    throw error;
  }
  return output;
}

test('发行包包含完整核心，空目录可解包、安装并运行独立原型', release ? {} : { timeout: 300000 }, async t => {
  assert.ok(npmCli, '请通过 npm run test:package 或 npm run release:package 运行');
  let outputDirectory;
  if (mode !== undefined) {
    assert.ok(release && destination?.trim() && extra.length === 0, '用法：npm run release:package -- <新输出目录>');
    outputDirectory = path.resolve(process.env.INIT_CWD || repository, destination);
    npm(repository, 'test');
    t.diagnostic('核心回归通过');
    npm(repository, 'run', 'test:browser');
    t.diagnostic('浏览器回归通过');
  }

  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'prototype-package-'));
  let packed;
  let content;
  try {
    packed = await checkPackage(temp);
    if (outputDirectory) content = await fs.readFile(path.join(temp, packed.filename));
  } finally {
    await fs.rm(temp, { recursive: true, force: true });
  }

  if (outputDirectory) {
    const actualIntegrity = 'sha512-' + createHash('sha512').update(content).digest('base64');
    assert.equal(actualIntegrity, packed.integrity, '待交付包的完整性校验失败');
    const output = await savePackage(outputDirectory, packed.filename, content);
    t.diagnostic('通过门禁的交付包 ' + output);
  }
  t.diagnostic('已验收 ' + packed.filename + ' · ' + packed.integrity);
});

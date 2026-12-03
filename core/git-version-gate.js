'use strict';

const { spawnSync } = require('node:child_process');
const { createHash, randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

function git(repo, args, optional = false) {
  const result = spawnSync('git', args, { cwd: repo, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    if (optional) return null;
    throw new Error((result.stderr || 'Git 命令失败').trim());
  }
  return result.stdout;
}

function requireRepositoryRoot(repo) {
  const root = fs.realpathSync.native(git(repo, ['rev-parse', '--show-toplevel']).trim());
  if (fs.realpathSync.native(repo) !== root) throw new Error('请在 Git 仓库根目录操作');
  return root;
}

function validatePath(repo, recordPath) {
  if (typeof recordPath !== 'string' || !recordPath || path.posix.isAbsolute(recordPath) ||
      recordPath.includes('\\') || recordPath.split('/').some(part => !part || part === '.' || part === '..')) {
    throw new Error('确认记录需要仓库内相对路径');
  }
  return requireRepositoryRoot(repo);
}

function entry(repo, rev, filename) {
  if (rev === 'index') {
    const output = git(repo, ['ls-files', '--stage', '-z', '--', filename]);
    if (!output) return null;
    const records = output.split('\0').filter(Boolean);
    if (records.length !== 1 || !/^\d+ [0-9a-f]+ 0\t/u.test(records[0])) {
      throw new Error('存在未解决的暂存冲突：' + filename);
    }
    const [mode, blob] = records[0].split('\t')[0].split(' ');
    return { mode, blob };
  }
  if (!rev) return null;
  const output = git(repo, ['ls-tree', '-z', rev, '--', filename]);
  if (!output) return null;
  const match = /^(\d+) \S+ ([0-9a-f]+)\t/u.exec(output);
  if (!match) throw new Error('无法读取版本文件：' + filename);
  return { mode: match[1], blob: match[2] };
}

function changedPaths(repo, target) {
  const args = target === 'index'
    ? ['diff', '--cached', '--name-only', '-z', '--no-renames', '--']
    : ['diff-tree', '--root', '--no-commit-id', '-r', '--name-only', '-z', '--no-renames', target, '--'];
  return git(repo, args).split('\0').filter(Boolean);
}

function snapshot(repo, recordDir, head, target) {
  const names = changedPaths(repo, target).filter(name => !name.startsWith(recordDir + '/')).sort();
  const files = names.map(name => ({ path: name, before: entry(repo, head, name), after: entry(repo, target, name) }));
  const fingerprint = createHash('sha256').update(JSON.stringify({ head, files })).digest('hex');
  return { head, files, fingerprint };
}

function prepare(repo, recordPath) {
  const root = validatePath(repo, recordPath);
  const head = git(root, ['rev-parse', '--verify', 'HEAD'], true)?.trim() || null;
  const result = snapshot(root, recordPath, head, 'index');
  result.diff = result.files.map(file =>
    git(root, ['diff', '--cached', '--no-ext-diff', '--no-color', '--', file.path])).join('');
  return result;
}

function confirm(repo, recordPath, reviewedToken, mode, comment, versions = {}) {
  const root = validatePath(repo, recordPath);
  const lock = path.resolve(root, git(root, ['rev-parse', '--git-path', 'prototype-version-confirm.lock']).trim());
  let handle;
  try { handle = fs.openSync(lock, 'wx'); }
  catch (error) {
    if (error.code === 'EEXIST') throw new Error('版本确认正在进行，请稍后重试');
    throw error;
  }
  try { return confirmLocked(root, recordPath, reviewedToken, mode, comment, versions); }
  finally { fs.closeSync(handle); fs.rmSync(lock, { force: true }); }
}

function checkLinks(root, recordPath) {
  let current = root;
  for (const part of recordPath.split('/')) {
    current = path.join(current, part);
    try {
      if (fs.lstatSync(current).isSymbolicLink()) throw new Error('确认记录路径包含符号链接：' + current);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
}

function indexPath(repo) {
  return path.resolve(repo, git(repo, ['rev-parse', '--git-path', 'index']).trim());
}

function ticketPath(repo) {
  const key = createHash('sha256').update(indexPath(repo)).digest('hex');
  return path.resolve(repo, git(repo, ['rev-parse', '--git-path', 'prototype-version-ticket-' + key + '.json']).trim());
}

function checksum(record) {
  const { checksum: ignored, ...content } = record;
  return createHash('sha256').update(JSON.stringify(content)).digest('hex');
}

function rollbackIndex(repo, relative, expectedBlob) {
  const index = path.resolve(repo, git(repo, ['rev-parse', '--git-path', 'index']).trim());
  const lock = index + '.lock';
  let fd;
  try { fd = fs.openSync(lock, 'wx'); } catch { return false; }
  const temporary = index + '.prototype-' + randomUUID();
  let installed = false;
  try {
    if (entry(repo, 'index', relative)?.blob !== expectedBlob ||
        entry(repo, git(repo, ['rev-parse', '--verify', 'HEAD'], true)?.trim() || null, relative)) return false;
    fs.copyFileSync(index, temporary, fs.constants.COPYFILE_EXCL);
    const result = spawnSync('git', ['update-index', '--force-remove', '--', relative], {
      cwd: repo, encoding: 'utf8', env: { ...process.env, GIT_INDEX_FILE: temporary }
    });
    if (result.status !== 0 || result.error) return false;
    fs.writeFileSync(fd, fs.readFileSync(temporary));
    fs.closeSync(fd);
    fd = undefined;
    fs.renameSync(lock, index);
    installed = true;
    return true;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
    if (!installed) fs.rmSync(lock, { force: true });
    fs.rmSync(temporary, { force: true });
    fs.rmSync(temporary + '.lock', { force: true });
  }
}

function confirmLocked(repo, recordPath, reviewedToken, mode, comment, versions) {
  if (!['new', 'update', 'no-change'].includes(mode)) throw new Error('请选择新建、更新或无功能变化');
  if (typeof comment !== 'string' || !comment.trim()) throw new Error('请填写人工确认的版本说明');
  const prepared = prepare(repo, recordPath);
  if (!reviewedToken || reviewedToken !== prepared.fingerprint) throw new Error('已确认内容与当前暂存内容不一致，请重新确认');
  if (changedPaths(repo, 'index').some(name => name.startsWith(recordPath + '/'))) {
    throw new Error('确认目录已有暂存修改，请先处理已有内容');
  }
  checkLinks(repo, recordPath);
  if (prepare(repo, recordPath).fingerprint !== reviewedToken) throw new Error('暂存内容已变化，请重新确认');
  const directory = path.join(repo, ...recordPath.split('/'));
  fs.mkdirSync(directory, { recursive: true });
  checkLinks(repo, recordPath);
  const filename = randomUUID() + '.json';
  const relative = recordPath + '/' + filename;
  const target = path.join(directory, filename);
  const { head, files, fingerprint } = prepared;
  const data = { schemaVersion: 1, mode, comment: comment.trim(), head, files, fingerprint, recordPath: relative, versions };
  data.checksum = checksum(data);
  const writtenBytes = Buffer.from(JSON.stringify(data, null, 2) + '\n');
  const hash = spawnSync('git', ['hash-object', '-w', '--stdin'], { cwd: repo, input: writtenBytes, encoding: 'utf8' });
  if (hash.error || hash.status !== 0) throw hash.error || new Error('无法计算确认记录指纹');
  const expectedBlob = hash.stdout.trim();
  let created = false;
  try {
    fs.writeFileSync(target, writtenBytes, { flag: 'wx' });
    created = true;
    checkLinks(repo, recordPath);
    const currentBytes = fs.readFileSync(target);
    if (!currentBytes.equals(writtenBytes) ||
        changedPaths(repo, 'index').some(name => name.startsWith(recordPath + '/')) ||
        prepare(repo, recordPath).fingerprint !== reviewedToken) {
      throw new Error('确认期间文件或暂存内容变化，请重新确认');
    }
    git(repo, ['update-index', '--add', '--cacheinfo', '100644', expectedBlob, relative]);
    checkLinks(repo, relative);
    const staged = entry(repo, 'index', relative);
    const stagedBytes = git(repo, ['show', ':' + relative], true);
    if (staged?.mode !== '100644' || stagedBytes === null ||
        !Buffer.from(stagedBytes).equals(writtenBytes) ||
        !fs.readFileSync(target).equals(writtenBytes) ||
        prepare(repo, recordPath).fingerprint !== reviewedToken) {
      throw new Error('确认记录或暂存内容在写入期间发生变化，请检查后重新确认');
    }
    checkedRecord(repo, recordPath, prepared.head, 'index');
    const ticket = { index: indexPath(repo), head, recordPath: relative, blob: expectedBlob };
    const ticketFile = ticketPath(repo);
    const tempTicket = ticketFile + '.' + randomUUID() + '.tmp';
    try {
      fs.writeFileSync(tempTicket, JSON.stringify(ticket), { flag: 'wx', mode: 0o600 });
      fs.renameSync(tempTicket, ticketFile);
    } finally { fs.rmSync(tempTicket, { force: true }); }
  } catch (error) {
    const current = entry(repo, 'index', relative);
    const safeToRemove = !current || (current.blob === expectedBlob && rollbackIndex(repo, relative, expectedBlob));
    if (safeToRemove && created && fs.existsSync(target) && fs.readFileSync(target).equals(writtenBytes)) fs.rmSync(target, { force: true });
    throw error;
  }
  return data;
}

function check(record, expected) {
  if (!record || record.schemaVersion !== 1 || !['new', 'update', 'no-change'].includes(record.mode) ||
      typeof record.comment !== 'string' || !record.comment.trim() ||
      typeof record.checksum !== 'string' || record.checksum !== checksum(record) ||
      record.fingerprint !== expected.fingerprint || record.head !== expected.head ||
      JSON.stringify(record.files) !== JSON.stringify(expected.files)) {
    throw new Error('提交内容或基准已变化，请重新确认版本说明');
  }
  return record;
}

function checkedRecord(repo, recordDir, head, target) {
  const paths = changedPaths(repo, target).filter(name => name.startsWith(recordDir + '/'));
  if (paths.length !== 1 || entry(repo, head, paths[0]) || !entry(repo, target, paths[0])) {
    throw new Error('提交须新增且只新增一条版本确认记录，禁止修改历史记录');
  }
  const name = paths[0];
  const basename = name.slice(recordDir.length + 1);
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.json$/u.test(basename) ||
      entry(repo, target, name)?.mode !== '100644') {
    throw new Error('版本确认记录必须是确认目录下的普通 UUID.json 文件');
  }
  const raw = git(repo, ['show', (target === 'index' ? ':' : target + ':') + name], true);
  if (raw === null) throw new Error('缺少版本确认记录');
  let record;
  try { record = JSON.parse(raw); } catch { throw new Error('版本确认记录不是有效 JSON'); }
  if (record.recordPath !== name) throw new Error('版本确认记录路径不符');
  return check(record, snapshot(repo, recordDir, head, target));
}

function verify(repo, recordPath) {
  const root = validatePath(repo, recordPath);
  const head = git(root, ['rev-parse', '--verify', 'HEAD'], true)?.trim() || null;
  const record = checkedRecord(root, recordPath, head, 'index');
  let ticket;
  try { ticket = JSON.parse(fs.readFileSync(ticketPath(root), 'utf8')); }
  catch { throw new Error('缺少本次人工确认票据，请重新确认'); }
  if (ticket.index !== indexPath(root) || ticket.head !== head || ticket.recordPath !== record.recordPath ||
      ticket.blob !== entry(root, 'index', record.recordPath)?.blob) {
    throw new Error('人工确认票据与当前暂存记录不一致，请重新确认');
  }
  return record;
}

function verifyCommit(repo, commit, recordPath) {
  const root = validatePath(repo, recordPath);
  const id = git(root, ['rev-parse', '--verify', commit + '^{commit}']).trim();
  const parents = git(root, ['rev-list', '--parents', '-n', '1', id]).trim().split(' ').slice(1);
  if (parents.length > 1) throw new Error('合并提交须逐个检查其来源提交');
  return checkedRecord(root, recordPath, parents[0] || null, id);
}

module.exports = { prepare, confirm, verify, verifyCommit, requireRepositoryRoot };

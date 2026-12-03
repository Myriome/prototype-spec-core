'use strict';

const fs = require('node:fs');
const path = require('node:path');

const templates = new Map([
  ['minimal', path.join(__dirname, '..', 'example', 'starter')],
  ['journey', path.join(__dirname, '..', 'example', 'journey')]
]);

function initializeWorkspace(directory, template) {
  const source = templates.get(template);
  if (!source) throw new Error('--template 需要 minimal 或 journey');
  const destination = path.resolve(directory);
  const entries = fs.readdirSync(source, { recursive: true, withFileTypes: true });
  const created = [];
  try {
    const stat = fs.lstatSync(destination, { throwIfNoEntry: false });
    if (stat) {
      if (!stat.isDirectory() || fs.readdirSync(destination).length) {
        throw new Error('初始化需要不存在的目录或空目录：' + destination);
      }
    } else {
      fs.mkdirSync(destination);
      created.push({ file: destination, directory: true });
    }
    for (const entry of entries) {
      const relative = path.relative(source, path.join(entry.parentPath, entry.name));
      const file = path.join(destination, relative);
      if (entry.isDirectory()) {
        fs.mkdirSync(file);
        created.push({ file, directory: true });
      } else {
        const content = fs.readFileSync(path.join(source, relative));
        const fd = fs.openSync(file, 'wx');
        created.push({ file, directory: false });
        try { fs.writeFileSync(fd, content); }
        finally { fs.closeSync(fd); }
      }
    }
  } catch (error) {
    for (const { file, directory } of created.reverse()) {
      try {
        if (directory) fs.rmdirSync(file);
        else fs.unlinkSync(file);
      } catch {}
    }
    throw error;
  }
  return destination;
}

module.exports = { initializeWorkspace };

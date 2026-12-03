'use strict';

const path = require('node:path');

const contentTypes = new Map(Object.entries({
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2'
}));
const uiFiles = new Set(['drawer.js', 'ui.css']);

function builtInRoute(workspace, parts) {
  const [mount, asset, id] = parts;
  if (!parts.length) return 'portal';
  if (parts.length === 1 && mount === 'favicon.ico') return 'favicon';
  if (mount !== '_prototype') return null;
  if (parts.length === 2 && asset === 'pages.json') return 'catalog';
  if (parts.length === 2 && uiFiles.has(asset)) return 'ui';
  if (parts.length === 3 && asset === 'specs' && workspace.pages.has(id)) return 'specification';
  if (parts.length === 4 && asset === 'specs' && parts[3] === 'download' && workspace.pages.has(id)) return 'download';
  return null;
}

function publicFiles(workspace) {
  const pages = [...workspace.pages.values()];
  const registered = new Set(pages.flatMap(page => [page.entry, page.spec]));
  return parts => {
    const file = parts.join('/');
    const extension = path.posix.extname(file).toLowerCase();
    return contentTypes.has(extension) && (registered.has(file) ||
      (extension !== '.html' && ['pages', 'assets'].includes(parts[0])));
  };
}

module.exports = { builtInRoute, contentTypes, publicFiles };

'use strict';

const fs = require('node:fs/promises');
const http = require('node:http');
const { createHash } = require('node:crypto');
const path = require('node:path');
const { pipeline } = require('node:stream');
const { regularFile, segments } = require('./workspace');
const { escapeHtml, readSpecification } = require('./specification');
const { builtInRoute, contentTypes, publicFiles } = require('./assets');
const securityHeaders = {
  'Content-Security-Policy': "default-src 'self'; base-uri 'none'; object-src 'none'; frame-ancestors 'self'",
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff'
};
const ui = path.join(__dirname, '..', 'ui');

function send(request, response, status, body, contentType = 'text/plain; charset=utf-8', headers = {}) {
  response.writeHead(status, {
    ...securityHeaders,
    'Content-Type': contentType,
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    ...headers
  });
  response.end(request.method === 'HEAD' ? undefined : body);
}

function portal(workspace) {
  const name = escapeHtml(workspace.title);
  const links = [...workspace.pages.values()].map(page =>
    '<li><a href="' + page.url + '">' + escapeHtml(page.title) + '</a></li>').join('');
  return '<!doctype html><html lang="zh-CN"><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1"><title>' + name + '</title>' +
    '<link rel="stylesheet" href="/_prototype/ui.css"><main class="prototype-portal"><h1>' + name + '</h1>' +
    '<p>打开一个原型试用，再点「查看规格与标注」核对每个操作的预期结果。</p><ul>' +
    links + '</ul></main></html>';
}

async function streamFile(request, response, root, relative) {
  const type = contentTypes.get(path.extname(relative).toLowerCase());
  if (!type) return send(request, response, 404, '资源不存在');
  const file = await fs.open(regularFile(root, relative), 'r');
  let streaming = false;
  try {
    const stat = await file.stat();
    const etag = 'W/"' + stat.size + '-' + stat.mtimeMs + '"';
    const requestedTags = (request.headers['if-none-match'] || '').split(',').map(tag => tag.trim());
    const headers = { ...securityHeaders, ETag: etag, 'Cache-Control': 'no-cache' };
    if (requestedTags.includes(etag) || requestedTags.includes('*')) {
      response.writeHead(304, headers).end();
      return;
    }
    response.writeHead(200, { ...headers, 'Content-Type': type, 'Content-Length': stat.size });
    if (request.method === 'HEAD') {
      response.end();
    } else {
      const stream = file.createReadStream();
      streaming = true;
      pipeline(stream, response, () => {});
    }
  } finally {
    if (!streaming) await file.close();
  }
}

function createPreview(workspace) {
  const pages = [...workspace.pages.values()];
  const isPublicFile = publicFiles(workspace);
  const manifest = JSON.stringify(pages.map(({ id, title, url }) => ({ id, title, url })));
  const json = 'application/json; charset=utf-8';
  return http.createServer(async (request, response) => {
    if (!/^(?:127\.0\.0\.1|localhost)(?::\d+)?$/iu.test(request.headers.host || '')) {
      return send(request, response, 403, '请使用本机预览地址');
    }
    if (!['GET', 'HEAD'].includes(request.method)) {
      return send(request, response, 405, '仅支持 GET 和 HEAD', undefined, { Allow: 'GET, HEAD' });
    }
    let relative;
    let query;
    let parts;
    try {
      const url = new URL(request.url, 'http://127.0.0.1');
      query = url.searchParams;
      relative = decodeURIComponent(url.pathname).slice(1);
      parts = relative ? segments(relative) : [];
    } catch {
      return send(request, response, 400, '无效的资源路径');
    }
    const route = builtInRoute(workspace, parts);
    try {
      if (route === 'portal') return send(request, response, 200, portal(workspace), contentTypes.get('.html'));
      if (route === 'favicon') return response.writeHead(204, securityHeaders).end();
      if (route === 'catalog') return send(request, response, 200, manifest, json);
      if (route === 'specification' || route === 'download') {
        const page = workspace.pages.get(parts[2]);
        const revision = query.get('revision');
        if ((revision !== null || route === 'download') && !/^[a-f0-9]{64}$/u.test(revision ?? '')) {
          return send(request, response, 400, '请使用抽屉中对应版本的规格。');
        }
        try {
          if (route === 'download') {
            const source = await fs.readFile(regularFile(workspace.root, page.spec));
            if (createHash('sha256').update(source).digest('hex') !== revision) {
              return send(request, response, 409, '规格已更新，请重新打开抽屉后下载。');
            }
            const filename = encodeURIComponent(path.posix.basename(page.spec))
              .replace(/['()*]/gu, char => '%' + char.charCodeAt(0).toString(16));
            return send(request, response, 200, source, contentTypes.get('.md'), {
              'Content-Disposition': "attachment; filename=\"specification.md\"; filename*=UTF-8''" + filename
            });
          }
          const spec = await readSpecification(workspace, page, {
            revision: revision ?? undefined, section: query.get('section') ?? undefined
          });
          return send(request, response, 200, JSON.stringify(spec), json);
        } catch (error) {
          if (error.code === 'ESTALE') return send(request, response, 409, '规格已更新，请重新打开抽屉。');
          if (error.code === 'ENOSECTION') return send(request, response, 404, '找不到登记的规格章节。');
          const missing = ['ENOENT', 'ENOTDIR', 'EACCES'].includes(error.code);
          return send(request, response, missing ? 404 : 422, missing ? '规格文件不存在' : error.message);
        }
      }
      if (route === 'ui') {
        return await streamFile(request, response, ui, parts[1]);
      }
      if (isPublicFile(parts)) {
        return await streamFile(request, response, workspace.root, relative);
      }
      return send(request, response, 404, '资源不存在');
    } catch (error) {
      if (response.headersSent) {
        response.destroy();
      } else {
        const missing = ['ENOENT', 'ENOTDIR', 'EACCES'].includes(error.code);
        send(request, response, missing ? 404 : 500, missing ? '资源不存在' : '读取资源失败');
      }
    }
  });
}

module.exports = { createPreview };

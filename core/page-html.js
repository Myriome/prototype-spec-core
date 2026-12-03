'use strict';

const { parse } = require('parse5');

const origin = 'http://prototype.invalid';
const htmlNamespace = 'http://www.w3.org/1999/xhtml';
const scriptTypes = new Set(['', 'module', 'text/javascript', 'application/javascript',
  'application/ecmascript', 'text/ecmascript', 'application/x-javascript', 'text/x-javascript',
  'application/x-ecmascript', 'text/x-ecmascript', 'text/javascript1.0', 'text/javascript1.1',
  'text/javascript1.2', 'text/javascript1.3', 'text/javascript1.4', 'text/javascript1.5',
  'text/jscript', 'text/livescript']);

function isResource(value, base, route) {
  if (!value || !URL.canParse(value, base)) return false;
  const url = new URL(value, base);
  try {
    return url.origin === origin && decodeURIComponent(url.pathname) === route;
  } catch {
    return false;
  }
}

function inspectPage(html, pageUrl) {
  const document = parse(html, { scriptingEnabled: true });
  const base = new URL(pageUrl, origin);
  const markers = new Map();
  const pending = [{ node: document, inBody: false }];
  let script = false;
  let stylesheet = false;
  while (pending.length) {
    const { node, inBody } = pending.pop();
    const { tagName, namespaceURI, childNodes, attrs } = node;
    const isHtml = namespaceURI === htmlNamespace;
    if (isHtml && ['template', 'noscript'].includes(tagName)) continue;
    const body = inBody || (isHtml && tagName === 'body');
    if (attrs) {
      const attribute = name => attrs.find(attribute => attribute.name === name && !attribute.namespace)?.value;
      if (body) {
        const id = attribute('data-interaction-id');
        if (id !== undefined) markers.set(id, (markers.get(id) || 0) + 1);
      }
      if (!script && isHtml && tagName === 'script') {
        const language = attribute('language');
        const type = (attribute('type') ?? (language ? 'text/' + language : '')).trim().toLowerCase();
        script = scriptTypes.has(type) && (type === 'module' || attribute('nomodule') === undefined) &&
          isResource(attribute('src'), base, '/_prototype/drawer.js');
      }
      if (!stylesheet && isHtml && tagName === 'link') {
        const relations = (attribute('rel') || '').toLowerCase().split(/\s+/u);
        const media = (attribute('media') || '').trim().toLowerCase();
        const screen = !media || media.split(',').some(value => /^(?:(?:only\s+)?(?:all|screen)|not\s+print)$/u.test(value.trim()));
        const type = (attribute('type') || 'text/css').trim().toLowerCase() || 'text/css';
        stylesheet = relations.includes('stylesheet') && !relations.includes('alternate') &&
          screen && type === 'text/css' && attribute('disabled') === undefined &&
          isResource(attribute('href'), base, '/_prototype/ui.css');
      }
    }
    if (childNodes) {
      for (let index = childNodes.length - 1; index >= 0; index--) {
        pending.push({ node: childNodes[index], inBody: body });
      }
    }
  }
  return { markers, script, stylesheet };
}

module.exports = { inspectPage };

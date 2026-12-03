'use strict';

(function mountSpecificationDrawer() {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', mountSpecificationDrawer, { once: true });
    return;
  }
  if (document.querySelector('dialog#prototype-spec')) return;
  const tools = document.querySelector('[data-prototype-tools]') || document.body;
  const toolbar = document.createElement('div');
  toolbar.className = 'prototype-annotation-tools';
  if (tools === document.body) toolbar.classList.add('prototype-annotation-tools-floating');
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'prototype-spec-trigger';
  button.textContent = '查看规格与标注';
  button.setAttribute('aria-controls', 'prototype-spec');
  button.setAttribute('aria-expanded', 'false');
  const badgeToggle = document.createElement('button');
  badgeToggle.type = 'button';
  badgeToggle.className = 'prototype-spec-trigger';
  badgeToggle.textContent = '页内徽标';
  badgeToggle.setAttribute('aria-pressed', 'false');
  const badgeStatus = document.createElement('span');
  badgeStatus.className = 'prototype-badge-status';
  badgeStatus.setAttribute('role', 'status');
  toolbar.append(button, badgeToggle, badgeStatus);
  tools.append(toolbar);

  const badgeLayer = document.createElement('div');
  badgeLayer.className = 'prototype-page-badges';
  badgeLayer.hidden = true;
  document.body.append(badgeLayer);

  const panel = document.createElement('dialog');
  panel.id = 'prototype-spec';
  panel.className = 'prototype-spec';
  panel.setAttribute('aria-labelledby', 'prototype-spec-title');
  panel.innerHTML = '<header class="prototype-spec-header"><h2 id="prototype-spec-title">规格与标注</h2>' +
    '<button type="button">关闭</button></header>' +
    '<div class="prototype-spec-tabs" role="tablist" aria-label="规格视图" hidden>' +
    '<button type="button" role="tab" id="prototype-annotations-tab" aria-selected="false" ' +
    'aria-controls="prototype-annotations">交互标注</button>' +
    '<button type="button" role="tab" id="prototype-document-tab" aria-selected="false" ' +
    'aria-controls="prototype-document">页面规格</button></div>' +
    '<div class="prototype-document-tools" hidden><label hidden>规格章节 <select></select></label>' +
    '<button type="button">下载完整规格</button></div>' +
    '<ul class="prototype-spec-warnings" aria-label="规格检查提示" hidden></ul>' +
    '<p class="prototype-spec-status" role="status"></p>' +
    '<textarea class="prototype-spec-copy" aria-label="手动复制内容" rows="3" readonly hidden></textarea>' +
    '<div class="prototype-spec-content">' +
    '<section role="tabpanel" id="prototype-annotations" aria-labelledby="prototype-annotations-tab" hidden>' +
    '<ul class="prototype-annotation-list"></ul></section>' +
    '<article role="tabpanel" id="prototype-document" aria-labelledby="prototype-document-tab" ' +
    'tabindex="0" hidden></article></div>';
  document.body.append(panel);

  const close = panel.querySelector('header button');
  const status = panel.querySelector('[role="status"]');
  const manualCopy = panel.querySelector('textarea');
  const tablist = panel.querySelector('[role="tablist"]');
  const tabs = [...tablist.querySelectorAll('[role="tab"]')];
  const [annotationTab, documentTab] = tabs;
  const documentBody = panel.querySelector('#prototype-document');
  const annotations = panel.querySelector('#prototype-annotations');
  const list = annotations.querySelector('ul');
  const content = panel.querySelector('.prototype-spec-content');
  const documentTools = panel.querySelector('.prototype-document-tools');
  const chapter = documentTools.querySelector('select');
  const download = documentTools.querySelector('button');
  const warnings = panel.querySelector('.prototype-spec-warnings');
  let currentDocument;
  let chapterRequest = 0;
  let request;
  let activeMarker;
  let resumeId;
  let copyAttempt = 0;
  let drawerOpener = button;
  let pendingAnnotation;
  const pageBadges = new Map();
  const markerCards = new Map();
  let observedMarkers = new Set();
  let badgeFrame = 0;

  function setResume(id) {
    resumeId = id;
    button.toggleAttribute('data-resume', Boolean(id));
    button.textContent = id ? '返回标注' : '查看规格与标注';
    const modal = panel.parentElement?.closest('dialog:modal');
    if (id && modal) modal.append(button);
    else if (button.parentNode !== toolbar) toolbar.prepend(button);
  }

  function dismiss(id) {
    request?.abort();
    pendingAnnotation = undefined;
    panel.close();
    button.setAttribute('aria-expanded', 'false');
    setResume(id);
    if (!id) (drawerOpener.isConnected && !drawerOpener.hidden ? drawerOpener : button).focus();
  }

  function showFeedback(message = '') {
    copyAttempt += 1;
    manualCopy.hidden = true;
    manualCopy.value = '';
    status.textContent = message;
  }

  function activateTab(tab) {
    for (const item of tabs) {
      const selected = item === tab;
      item.setAttribute('aria-selected', String(selected));
      item.tabIndex = selected ? 0 : -1;
    }
    annotations.hidden = tab !== annotationTab;
    documentBody.hidden = tab !== documentTab;
    documentTools.hidden = tab !== documentTab || !currentDocument?.revision;
    content.scrollTop = 0;
    showFeedback();
  }

  async function copyText(text, confirmation) {
    showFeedback();
    const attempt = copyAttempt;
    const { signal } = request;
    try {
      await navigator.clipboard.writeText(text);
      if (!signal.aborted && attempt === copyAttempt) showFeedback(confirmation);
    } catch {
      if (signal.aborted || attempt !== copyAttempt) return;
      showFeedback('自动复制失败，文本已选中，请手动复制。');
      manualCopy.value = text;
      manualCopy.hidden = false;
      manualCopy.focus();
      manualCopy.select();
    }
  }

  function locate(id, controlId) {
    const markers = document.querySelectorAll('[data-interaction-id="' + CSS.escape(controlId) + '"]');
    const marker = markers[0];
    activeMarker?.classList.remove('prototype-marker-current');
    activeMarker = undefined;
    if (markers.length > 1) {
      showFeedback('当前页面存在多个同名标注，无法确定定位。');
      return;
    }
    if (!marker || !isVisibleMarker(marker)) {
      showFeedback('当前页面状态下找不到该标注位置。');
      return;
    }
    showFeedback();
    activeMarker = marker;
    marker.classList.add('prototype-marker-current');
    marker.scrollIntoView({ block: 'center', inline: 'nearest' });
    const target = marker.getBoundingClientRect();
    const drawer = panel.getBoundingClientRect();
    const overlaps = target.right > drawer.left && target.left < drawer.right;
    if (overlaps) {
      const isLeft = panel.dataset.side === 'left';
      const oppositeIsClear = isLeft ? target.right <= document.documentElement.clientWidth - drawer.width :
        target.left >= drawer.width;
      if (oppositeIsClear) panel.dataset.side = isLeft ? 'right' : 'left';
      else dismiss(id);
    }
    const temporaryTabIndex = marker.tabIndex < 0 && !marker.hasAttribute('tabindex');
    if (temporaryTabIndex) marker.setAttribute('tabindex', '-1');
    marker.focus?.({ preventScroll: true });
    if (document.activeElement === marker && temporaryTabIndex) {
      marker.addEventListener('blur', () => marker.removeAttribute('tabindex'), { once: true });
    }
    if (document.activeElement !== marker) {
      if (temporaryTabIndex) marker.removeAttribute('tabindex');
      if (!panel.open) button.focus();
    }
  }

  function renderAnnotations(items, types) {
    list.replaceChildren();
    for (const item of items) {
      const row = document.createElement('li');
      row.className = 'prototype-annotation';
      row.dataset.prototypeCard = item.id;
      const type = types[item.code[0]];

      const heading = document.createElement('div');
      heading.className = 'prototype-annotation-heading';
      const number = document.createElement(item.number ? 'button' : 'span');
      number.className = 'prototype-annotation-code';
      number.dataset.category = item.code[0];
      number.textContent = item.code;
      if (item.number) {
        number.type = 'button';
        number.setAttribute('aria-label', '复制功能编号 ' + item.number);
        number.addEventListener('click', () => void copyText(item.number, '已复制功能编号 ' + item.number + '。'));

        const badge = document.createElement('span');
        badge.className = 'prototype-annotation-id';
        const tooltip = document.createElement('span');
        tooltip.className = 'prototype-annotation-full-id';
        tooltip.textContent = item.number;
        tooltip.setAttribute('aria-hidden', 'true');
        badge.append(number, tooltip);
        heading.append(badge);
      } else {
        number.title = '分类编码';
        heading.append(number);
      }
      const name = document.createElement('h3');
      name.textContent = item.name;
      const category = document.createElement('span');
      category.className = 'prototype-annotation-category';
      category.textContent = type.name;
      heading.append(name, category);

      const details = document.createElement('dl');
      details.className = 'prototype-annotation-details';
      const fields = [
        { label: type.actionLabel, text: item.action },
        { label: type.expectedLabel, text: item.expected },
        ...(item.details ?? [])
      ];
      for (const { label, text } of fields) {
        const term = document.createElement('dt');
        const value = document.createElement('dd');
        term.textContent = label;
        value.textContent = text;
        details.append(term, value);
      }
      if (item.extensionNotes?.length) {
        const title = document.createElement('h4');
        title.textContent = '扩展备注';
        const notes = document.createElement('dl');
        notes.className = 'prototype-annotation-details prototype-extension-notes';
        for (const note of item.extensionNotes) {
          const term = document.createElement('dt');
          const value = document.createElement('dd');
          term.textContent = note.name;
          const text = typeof note.value === 'string' ? note.value : JSON.stringify(note.value);
          value.textContent = [text, note.condition && '适用条件：' + note.condition, '来源：' + note.source]
            .filter(line => line !== '').join('\n');
          notes.append(term, value);
          fields.push({ label: note.name, text: value.textContent });
        }
        row.append(heading, details, title, notes);
      } else {
        row.append(heading, details);
      }

      const actions = document.createElement('div');
      actions.className = 'prototype-annotation-actions';
      const target = document.createElement('button');
      target.type = 'button';
      target.textContent = '定位';
      target.dataset.prototypeAnnotation = item.id;
      target.setAttribute('aria-label', '定位：' + item.name);
      target.addEventListener('click', () => locate(item.id, item.controlId ?? item.id));
      const copy = document.createElement('button');
      copy.type = 'button';
      copy.textContent = '复制描述';
      copy.setAttribute('aria-label', '复制描述：' + item.name);
      copy.addEventListener('click', () => void copyText(
        [item.name, ...fields.map(({ label, text }) => label + '：' + text)].join('\n'),
        '已复制「' + item.name + '」的功能描述。'
      ));
      actions.append(target, copy);
      row.append(actions);
      list.append(row);
    }
  }

  async function readPageSpecification(signal) {
    const catalog = await fetch('/_prototype/pages.json', { signal });
    if (!catalog.ok) throw new Error('页面清单不可用。');
    const pages = await catalog.json();
    const current = decodeURIComponent(location.pathname);
    const page = pages.find(item => decodeURIComponent(item.url) === current);
    if (!page) throw new Error('当前页面没有登记规格。');
    const url = '/_prototype/specs/' + encodeURIComponent(page.id);
    const response = await fetch(url, { signal });
    if (!response.ok) throw new Error(await response.text());
    return { ...await response.json(), url };
  }

  async function changeChapter(section, fragment) {
    const snapshot = currentDocument;
    if (!snapshot) return;
    const sequence = ++chapterRequest;
    const { signal } = request;
    try {
      const query = new URLSearchParams({ section, revision: snapshot.revision });
      const response = await fetch(snapshot.url + '?' + query, { signal });
      if (!response.ok) throw new Error(await response.text());
      const body = await response.json();
      if (signal.aborted || sequence !== chapterRequest) return;
      documentBody.innerHTML = body.html;
      chapter.value = body.section;
      snapshot.section = body.section;
      content.scrollTop = 0;
      showFeedback();
      if (fragment) {
        const target = document.getElementById(fragment);
        if (target && documentBody.contains(target)) {
          target.tabIndex = -1;
          target.focus();
          target.scrollIntoView({ block: 'start' });
        }
      }
    } catch (error) {
      if (!signal.aborted && sequence === chapterRequest) {
        chapter.value = snapshot.section;
        showFeedback(error.message);
      }
    }
  }

  chapter.addEventListener('change', () => void changeChapter(chapter.value));
  documentBody.addEventListener('click', event => {
    const link = event.target.closest('a[data-spec-section]');
    if (!link || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || event.button !== 0) return;
    event.preventDefault();
    void changeChapter(link.dataset.specSection, decodeURIComponent(link.hash.slice(1)));
  });
  download.addEventListener('click', async () => {
    if (!currentDocument) return;
    const { signal } = request;
    download.disabled = true;
    try {
      const response = await fetch(currentDocument.url + '/download?revision=' + currentDocument.revision, { signal });
      if (!response.ok) throw new Error(await response.text());
      const blob = await response.blob();
      if (signal.aborted) return;
      const link = document.createElement('a');
      const encoded = response.headers.get('content-disposition')?.match(/filename\*=UTF-8''([^;]+)/iu)?.[1];
      link.download = encoded ? decodeURIComponent(encoded) : '需求规格说明书.md';
      const objectUrl = URL.createObjectURL(blob);
      link.href = objectUrl;
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
      showFeedback('已下载完整规格。');
    } catch (error) {
      if (!signal.aborted) showFeedback(error.message);
    } finally {
      if (!signal.aborted) download.disabled = false;
    }
  });

  function focusAnnotation(id) {
    activateTab(annotationTab);
    const key = CSS.escape(id);
    const card = list.querySelector('[data-prototype-card="' + key + '"]');
    if (!card) return;
    card.scrollIntoView({ block: 'nearest' });
    card.querySelector('[data-prototype-annotation="' + key + '"]').focus({ preventScroll: true });
    if (card.dataset.current === undefined) {
      list.querySelector('[data-current]')?.removeAttribute('data-current');
      card.setAttribute('data-current', '');
    }
  }

  async function open(id = resumeId, opener = button) {
    const host = opener.closest('dialog:modal') || document.body;
    pendingAnnotation = id;
    if (panel.open && panel.parentNode === host) {
      if (!tablist.hidden) focusAnnotation(id);
      return;
    }
    if (panel.open) {
      request.abort();
      panel.close();
    }
    if (panel.parentNode !== host) host.append(panel);
    drawerOpener = opener === button && host !== document.body ? pageBadges.get(id) ?? opener : opener;
    setResume(undefined);
    delete panel.dataset.side;
    request = new AbortController();
    const { signal } = request;
    documentBody.replaceChildren();
    currentDocument = undefined;
    documentTools.hidden = true;
    download.disabled = false;
    warnings.hidden = true;
    warnings.replaceChildren();
    chapter.replaceChildren();
    list.replaceChildren();
    tablist.hidden = true;
    annotations.hidden = true;
    documentBody.hidden = true;
    showFeedback('正在读取规格…');
    panel.show();
    button.setAttribute('aria-expanded', 'true');
    close.focus();
    try {
      const specification = await readPageSpecification(signal);
      if (signal.aborted) return;
      currentDocument = specification;
      for (const { id, title } of specification.sections ?? []) {
        chapter.add(new Option(title, id));
      }
      chapter.parentElement.hidden = chapter.options.length === 0;
      chapter.value = specification.section ?? '';
      for (const message of specification.warnings ?? []) {
        const warning = document.createElement('li');
        warning.textContent = message;
        warnings.append(warning);
      }
      warnings.hidden = warnings.children.length === 0;
      documentBody.innerHTML = specification.html;
      renderAnnotations(specification.annotations, specification.annotationTypes);
      tablist.hidden = !specification.annotations.length;
      activateTab(tablist.hidden ? documentTab : annotationTab);
      if (pendingAnnotation && !tablist.hidden && document.activeElement === close) focusAnnotation(pendingAnnotation);
    } catch (error) {
      if (signal.aborted) return;
      showFeedback(error.message || '无法读取规格。');
    }
  }

  function isVisibleMarker(marker) {
    return !marker.closest('[inert]') && marker.getClientRects().length &&
      getComputedStyle(marker).visibility === 'visible';
  }

  function scheduleBadges() {
    if (!badgeLayer.hidden && !badgeFrame) badgeFrame = requestAnimationFrame(positionBadges);
  }

  const badgeResize = new ResizeObserver(scheduleBadges);
  const badgeIntersection = new IntersectionObserver(entries => {
    for (const entry of entries) markerIntersections.set(entry.target, entry.isIntersecting);
    scheduleBadges();
  });
  const markerIntersections = new WeakMap();
  const badgeMutations = new MutationObserver(changes => {
    if (changes.some(({ target }) => !badgeLayer.contains(target) && !toolbar.contains(target) && !panel.contains(target))) {
      scheduleBadges();
    }
  });

  function positionBadges() {
    badgeFrame = 0;
    if (badgeLayer.hidden) return;
    const modal = document.activeElement?.closest('dialog:modal') || Array.from(document.querySelectorAll('dialog:modal')).at(-1);
    const host = modal || document.body;
    if (badgeLayer.parentNode !== host) host.append(badgeLayer);
    if (button.parentNode !== toolbar && button.parentNode !== modal) toolbar.prepend(button);
    const targets = new Map();
    for (const marker of host.querySelectorAll('[data-interaction-id]')) {
      const id = markerCards.get(marker.dataset.interactionId);
      if (id) targets.set(id, targets.has(id) ? null : marker);
    }
    const currentMarkers = new Set(Array.from(targets.values()).filter(Boolean));
    for (const marker of observedMarkers) {
      if (currentMarkers.has(marker)) continue;
      badgeResize.unobserve(marker);
      badgeIntersection.unobserve(marker);
      markerIntersections.delete(marker);
    }
    for (const marker of currentMarkers) {
      if (observedMarkers.has(marker)) continue;
      badgeResize.observe(marker);
      badgeIntersection.observe(marker);
    }
    observedMarkers = currentMarkers;

    const width = document.documentElement.clientWidth;
    const height = document.documentElement.clientHeight;
    const visibleTargets = new Map();
    for (const [id, marker] of targets) {
      if (!marker || !isVisibleMarker(marker) || markerIntersections.get(marker) !== true) continue;
      const bounds = marker.getBoundingClientRect();
      if (bounds.width && bounds.height && bounds.right > 0 && bounds.left < width &&
          bounds.bottom > 0 && bounds.top < height) visibleTargets.set(id, bounds);
    }

    const occupied = [toolbar.getBoundingClientRect()];
    for (const [id, badge] of pageBadges) badge.hidden = !visibleTargets.has(id);
    const positions = new Map();
    for (const [id, badge] of pageBadges) {
      const bounds = visibleTargets.get(id);
      if (!bounds) continue;
      const marker = targets.get(id);
      const otherBounds = Array.from(visibleTargets)
        .filter(([otherId]) => otherId === id || !targets.get(otherId).contains(marker))
        .map(([, rect]) => rect);
      const position = badgePosition(bounds, badge.offsetWidth, badge.offsetHeight, width, height, [...occupied, ...otherBounds]);
      if (!position) continue;
      positions.set(badge, position);
      occupied.push(position);
    }
    for (const badge of pageBadges.values()) {
      const position = positions.get(badge);
      badge.hidden = !position;
      if (!position) continue;
      badge.style.left = position.left + 'px';
      badge.style.top = position.top + 'px';
    }
  }

  function badgePosition(bounds, w, h, width, height, occupied) {
    const gap = 4;
    const x = Math.max(gap, Math.min(bounds.right - w, width - w - gap));
    const y = Math.max(gap, Math.min(bounds.top, height - h - gap));
    const options = [[bounds.right + gap, y], [bounds.left - w - gap, y],
      [x, bounds.top - h - gap], [x, bounds.bottom + gap]];
    for (const [left, top] of options) {
      const right = left + w;
      const bottom = top + h;
      if (left < gap || top < gap || right > width - gap || bottom > height - gap) continue;
      if (occupied.some(rect => left < rect.right && right > rect.left && top < rect.bottom && bottom > rect.top)) continue;
      return { left, top, right, bottom };
    }
  }

  async function toggleBadges() {
    badgeStatus.textContent = '';
    if (!badgeLayer.hidden) {
      badgeToggle.setAttribute('aria-pressed', 'false');
      badgeLayer.hidden = true;
      badgeLayer.replaceChildren();
      if (badgeLayer.parentNode !== document.body) document.body.append(badgeLayer);
      pageBadges.clear();
      markerCards.clear();
      for (const marker of observedMarkers) markerIntersections.delete(marker);
      observedMarkers.clear();
      badgeResize.disconnect();
      badgeIntersection.disconnect();
      badgeMutations.disconnect();
      return;
    }
    badgeToggle.setAttribute('aria-busy', 'true');
    try {
      const specification = await readPageSpecification();
      if (!specification.annotations.length) {
        badgeStatus.textContent = '当前页面暂无交互标注。';
        return;
      }
      for (const item of specification.annotations) {
        const badge = document.createElement('button');
        badge.className = 'prototype-annotation-code prototype-page-badge';
        badge.type = 'button';
        badge.hidden = true;
        badge.textContent = item.code;
        badge.dataset.category = item.code[0];
        badge.setAttribute('aria-label', '查看 ' + item.code + '：' + item.name);
        badge.setAttribute('aria-controls', panel.id);
        badge.addEventListener('click', () => void open(item.id, badge));
        pageBadges.set(item.id, badge);
        markerCards.set(item.controlId ?? item.id, item.id);
        badgeLayer.append(badge);
      }
      badgeLayer.hidden = false;
      badgeToggle.setAttribute('aria-pressed', 'true');
      badgeResize.observe(document.documentElement);
      badgeMutations.observe(document.body, {
        subtree: true, childList: true, attributes: true,
        attributeFilter: ['data-interaction-id', 'class', 'style', 'hidden', 'inert', 'open']
      });
      scheduleBadges();
    } catch (error) {
      badgeStatus.textContent = error.message || '无法读取标注。';
    } finally {
      badgeToggle.removeAttribute('aria-busy');
    }
  }

  button.addEventListener('click', () => {
    if (panel.open) dismiss();
    else void open();
  });
  badgeToggle.addEventListener('click', () => {
    if (!badgeToggle.hasAttribute('aria-busy')) void toggleBadges();
  });
  document.addEventListener('scroll', scheduleBadges, { capture: true, passive: true });
  window.addEventListener('resize', scheduleBadges);
  close.addEventListener('click', () => dismiss());
  for (const tab of tabs) tab.addEventListener('click', () => activateTab(tab));
  tablist.addEventListener('keydown', event => {
    if (!tabs.includes(event.target) || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    const tab = event.key === 'Home' ? annotationTab : event.key === 'End' ? documentTab :
      tabs.find(item => item !== event.target);
    event.preventDefault();
    activateTab(tab);
    tab.focus();
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && panel.open && !event.defaultPrevented) {
      event.preventDefault();
      dismiss();
    }
  });
})();

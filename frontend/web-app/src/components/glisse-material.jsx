import { createElement } from 'react';
import { createPortal } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { Glass } from 'glisse';
import { surfaceSelector } from './glass-material.js';

// Glisse(진짜 리퀴드 글라스)를 지금 화면의 면 위에 입히는 어댑터.
// 화면 대부분이 문자열 DOM이라 면마다 <Glass> 를 감쌀 수 없으므로, 기존 면(surfaceSelector)마다
// 뒤쪽에 깔리는 얇은 칸을 만들고 그 칸 안에 Glisse <Glass> 를 그린다. 면의 크기·모서리·내용은 그대로다.
const floatingSelector = '[data-button-surface="floating"], .star-border';

function Underlays({ entries }) {
  return entries.map(({ host, floating }) =>
    createPortal(createElement(Glass, { variant: floating ? undefined : 'regular' }), host, host.dataset.glisseKey));
}

export function setupGlisseMaterial() {
  const holder = document.createElement('div');
  const root = createRoot(holder);
  const entries = new Map();
  let serial = 0;
  let queued = false;

  function render() {
    queued = false;
    for (const [surface, entry] of entries) {
      if (!surface.isConnected) release(surface, entry);
    }
    root.render(createElement(Underlays, { entries: [...entries.values()] }));
  }

  function schedule() {
    if (queued) return;
    queued = true;
    queueMicrotask(render);
  }

  function release(surface, entry) {
    entries.delete(surface);
    entry.host.remove();
    delete surface.dataset.glisseSurface;
  }

  function track(surface) {
    if (entries.has(surface)) return;
    const host = document.createElement('span');
    host.setAttribute('data-glisse-underlay', '');
    host.setAttribute('aria-hidden', 'true');
    host.dataset.glisseKey = String(++serial);
    // 마지막 자식으로 붙인다. 첫 자식 기준 스타일(:first-child)을 건드리지 않기 위해서다.
    surface.append(host);
    surface.dataset.glisseSurface = '';
    entries.set(surface, { host, floating: surface.matches(floatingSelector), surface });
    schedule();
  }

  function untrack(surface) {
    const entry = entries.get(surface);
    if (entry) release(surface, entry);
    schedule();
  }

  function scan(node) {
    if (!(node instanceof Element) || node.closest('[data-glisse-underlay]')) return;
    if (node.matches(surfaceSelector)) track(node);
    node.querySelectorAll(surfaceSelector).forEach(track);
  }

  document.documentElement.dataset.glassEngine = 'glisse';
  scan(document.body);

  const mutations = new MutationObserver(changes => {
    let removed = false;
    for (const change of changes) {
      if (change.target instanceof Element && change.target.closest('[data-glisse-underlay]')) continue;
      if (change.type === 'attributes') {
        if (change.target.matches(surfaceSelector)) track(change.target);
        else untrack(change.target);
        continue;
      }
      change.addedNodes.forEach(scan);
      removed ||= change.removedNodes.length > 0;
    }
    if (!removed) return;
    // 면의 내용을 통째로 바꾸는 코드(textContent 등)가 칸을 지우면 다시 붙인다.
    for (const [surface, entry] of entries) {
      if (surface.isConnected && !surface.contains(entry.host)) surface.append(entry.host);
    }
    schedule();
  });
  mutations.observe(document.body, { childList: true, subtree: true, attributes: true,
    attributeFilter: ['data-button-surface'] });

  return () => {
    mutations.disconnect();
    for (const [surface, entry] of [...entries]) release(surface, entry);
    delete document.documentElement.dataset.glassEngine;
    root.unmount();
  };
}

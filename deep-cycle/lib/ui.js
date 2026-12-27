import { DEFAULT_SETTINGS, DEFAULT_STATE, MINUTE } from './core.js';

export const $ = (selector) => document.querySelector(selector);

export function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

export async function read() {
  const d = await chrome.storage.local.get(['state', 'settings', 'sessions', 'sync', 'draft', 'nextTask']);
  return {
    state: { ...DEFAULT_STATE, ...d.state },
    settings: { ...DEFAULT_SETTINGS, ...d.settings },
    sessions: d.sessions || [],
    sync: d.sync || {},
    draft: d.draft || {},
    nextTask: d.nextTask || null,
  };
}

export const send = (type, extra = {}) => chrome.runtime.sendMessage({ type, ...extra });

export function choices(container, name, options, selected) {
  container.replaceChildren(container.querySelector('legend'), ...options.map(([value, label]) =>
    el('label', {},
      el('input', { type: 'radio', name, value: String(value), checked: String(value) === String(selected) }),
      el('span', { textContent: label }))));
}

export const chosen = (name) => document.querySelector(`input[name=${name}]:checked`)?.value;

export function paintMinutes(container, totalMin, elapsedMs) {
  if (container.childElementCount !== totalMin) {
    container.replaceChildren(...Array.from({ length: totalMin }, () => el('i')));
    container.style.setProperty('--cols', totalMin > 60 ? 15 : 10);
    container.setAttribute('role', 'img');
  }
  const done = Math.floor(elapsedMs / MINUTE);
  [...container.children].forEach((cell, i) => {
    cell.className = i < done ? 'done' : i === done ? 'now' : '';
    cell.style.setProperty('--part', i === done ? `${Math.round((elapsedMs % MINUTE) / 600)}%` : '0%');
  });
  container.setAttribute('aria-label', `${done} of ${totalMin} minutes done`);
}

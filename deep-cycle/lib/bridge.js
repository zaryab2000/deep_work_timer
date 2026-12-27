/* The link to Deep Work Tasks: which page may talk to the extension, and what it is told. */
import { dayKey } from './core.js';

const SCRIPT = 'deep-work-tasks';

/** Match patterns have no ports, so the exact origin is checked again on every message. */
export const matchPattern = (appUrl) => {
  const url = new URL(appUrl);
  return `${url.protocol}//${url.hostname}/*`;
};

export async function appTabs(appUrl) {
  if (!appUrl) return [];
  const tabs = await chrome.tabs.query({ url: matchPattern(appUrl) });
  return tabs.filter((t) => t.url && new URL(t.url).origin === appUrl);
}

/** Points the content script at the configured address, including tabs already open. */
export async function registerBridge(appUrl) {
  const existing = await chrome.scripting.getRegisteredContentScripts({ ids: [SCRIPT] });
  if (existing.length) await chrome.scripting.unregisterContentScripts({ ids: [SCRIPT] });
  if (!appUrl) return;
  await chrome.scripting.registerContentScripts([{ id: SCRIPT, matches: [matchPattern(appUrl)], js: ['bridge-content.js'], runAt: 'document_idle' }]);
  for (const tab of await appTabs(appUrl)) {
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['bridge-content.js'] }).catch(() => {});
  }
}

export async function post(appUrl, messages) {
  if (!messages.length) return;
  for (const tab of await appTabs(appUrl)) await chrome.tabs.sendMessage(tab.id, { post: messages }).catch(() => {});
}

export function stateMessage({ state, settings }) {
  const s = state.session;
  return {
    type: 'state',
    state: {
      phase: state.phase,
      taskId: s?.taskId || state.plan?.taskId || '',
      title: s?.task || state.plan?.task || '',
      endsAt: state.endsAt,
      remainingMs: state.remainingMs,
      plannedMin: s?.plannedMin || state.plan?.focusMin || settings.focusMin,
      focusMin: settings.focusMin,
    },
  };
}

/** Cycles the app has not confirmed yet, or that changed since it did. */
export function sessionsMessage({ sessions }) {
  const list = sessions.filter((s) => s.appRev !== s.rev).slice(0, 100).map((s) => ({
    id: s.id, taskId: s.taskId || '', title: s.task || 'Untitled focus', startedAt: s.startedAt, endedAt: s.endedAt,
    focusMs: s.focusMs, full: s.full, outcome: s.outcome === 'Not logged' ? '' : s.outcome, note: s.note,
    taskDone: Boolean(s.taskDone), rev: s.rev,
  }));
  return list.length ? [{ type: 'sessions', sessions: list }] : [];
}

const clip = (value, max) => String(value ?? '').slice(0, max);

export const cleanTasks = (tasks) => (Array.isArray(tasks) ? tasks : [])
  .filter((t) => typeof t?.id === 'string' && typeof t?.title === 'string' && t.title.trim())
  .slice(0, 30)
  .map((t) => ({ id: clip(t.id, 120), title: clip(t.title, 200) }));

/** Today's tasks as last sent by the app; yesterday's list is not offered. */
export const todaysTasks = (appToday) => (appToday?.day === dayKey(Date.now()) ? appToday.tasks : []);

const webUrl = (url) => (/^https?:\/\//i.test(url || '') ? clip(url, 2000) : '');

/** What a right-click on a page, link or selection turns into. */
export function captureFrom(info, tab) {
  const selection = String(info.selectionText || '').replace(/\s+/g, ' ').trim();
  const url = webUrl(info.linkUrl) || webUrl(info.pageUrl) || webUrl(tab?.url);
  const title = info.linkUrl ? selection : selection || tab?.title || '';
  const capture = { id: crypto.randomUUID().replaceAll('-', '').slice(0, 20), title: clip(title, 200), url, note: selection.length > 200 ? clip(selection, 5000) : '' };
  return capture.title || capture.url ? capture : null;
}

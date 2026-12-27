import { DEFAULT_SETTINGS, DEFAULT_STATE, MINUTE, matchSite, siteRegex } from './lib/core.js';
import { pushSession, resolveSource } from './lib/notion.js';

const SLEEP_GAP = 3 * MINUTE;

/* ---------- storage ---------- */

async function load() {
  const data = await chrome.storage.local.get(['state', 'settings', 'sessions']);
  return {
    state: { ...DEFAULT_STATE, ...data.state },
    settings: { ...DEFAULT_SETTINGS, ...data.settings },
    sessions: data.sessions || [],
  };
}

// Alarms, messages and tab events can arrive together; run changes one at a time.
let queue = Promise.resolve();
function locked(fn) {
  const run = queue.then(fn);
  queue = run.catch((e) => console.error(e));
  return run;
}

async function change(fn) {
  return locked(async () => {
    const data = await load();
    const before = { phase: data.state.phase, sites: data.settings.blocklist.join() };
    await fn(data);
    await chrome.storage.local.set({ state: data.state, settings: data.settings, sessions: data.sessions });
    await applySideEffects(data, before);
  });
}

/* ---------- cycle logic (mutates data) ---------- */

const focusLeft = (state, now) => (state.phase === 'paused' ? state.remainingMs : Math.max(0, state.endsAt - now));

function pause(data, at, reason) {
  const { state } = data;
  if (state.phase !== 'focus') return;
  state.remainingMs = Math.max(0, state.endsAt - at);
  state.phase = 'paused';
  state.pauseReason = reason;
  state.session.pauses += 1;
}

function finish(data, now, { startBreak }) {
  const { state, sessions } = data;
  const s = state.session;
  if (!s) return;
  const plannedMs = s.plannedMin * MINUTE;
  const left = focusLeft(state, now);
  const focusMs = plannedMs - left;
  const full = left < 1000;
  const endedAt = state.phase === 'focus' ? Math.min(now, state.endsAt) : now;
  state.session = null;
  state.pauseReason = '';
  if (focusMs < MINUTE) { // an accidental start is not worth logging
    state.phase = 'idle';
    return;
  }
  sessions.push({
    ...s, focusMs, full, endedAt,
    flow: full && s.pauses === 0 && s.attempts === 0,
    outcome: 'Not logged', note: '', ready: false, dirty: true, notionPageId: null, rev: 1,
  });
  state.reviewId = s.id;
  if (startBreak) {
    state.phase = 'break';
    state.breakMin = data.settings.breakMin;
    state.endsAt = endedAt + state.breakMin * MINUTE;
  } else {
    state.phase = 'idle';
  }
}

/** Marks the cycle awaiting a note as ready to sync, with or without the note. */
function closeReview(data) {
  const s = data.sessions.find((x) => x.id === data.state.reviewId);
  if (s && !s.ready) { s.ready = true; s.dirty = true; }
}

/** Brings state up to date with the clock. Safe to call at any time. */
function catchUp(data, events) {
  const { state } = data;
  const now = Date.now();
  if (state.phase === 'focus') {
    if (state.lastBeat && now - state.lastBeat > SLEEP_GAP && state.lastBeat < state.endsAt) {
      pause(data, state.lastBeat, 'Paused because your computer was asleep or Chrome was closed.');
    } else if (now >= state.endsAt - 500) {
      finish(data, state.endsAt, { startBreak: true });
      events.push('focus-ended');
    }
  }
  if (state.phase === 'break' && now >= state.endsAt - 500) {
    state.phase = 'idle';
    closeReview(data);
    events.push('break-ended');
  }
  state.lastBeat = now;
}

async function tick() {
  const events = [];
  let openOnEnd = false;
  await change((data) => {
    catchUp(data, events);
    openOnEnd = data.settings.openOnCycleEnd;
  });
  if (events.includes('focus-ended')) {
    notify('Cycle complete', 'Note what you got done, then take your break.');
    if (openOnEnd) openReviewWindow();
  } else if (events.includes('break-ended')) {
    notify('Break over', 'Open Deep Cycle to start the next one.');
  }
  // After a failure, wait five minutes before trying Notion again.
  const { sync } = await chrome.storage.local.get('sync');
  if (!sync?.error || Date.now() - sync.at > 5 * MINUTE) syncNotion();
}

/* ---------- side effects ---------- */

const blocking = ({ state, settings }) =>
  state.phase === 'focus' || (state.phase === 'paused' && settings.blockWhilePaused);

async function applyRules(data) {
  const blockedUrl = chrome.runtime.getURL('blocked.html');
  const existing = await chrome.declarativeNetRequest.getDynamicRules();
  const addRules = blocking(data) ? data.settings.blocklist.map((site, i) => ({
    id: i + 1,
    priority: 1,
    action: { type: 'redirect', redirect: { regexSubstitution: `${blockedUrl}#\\0` } },
    condition: { regexFilter: siteRegex(site), resourceTypes: ['main_frame'] },
  })) : [];
  await chrome.declarativeNetRequest.updateDynamicRules({ removeRuleIds: existing.map((r) => r.id), addRules });
}

const redirect = (tabId, url, query = '') =>
  chrome.tabs.update(tabId, { url: `${chrome.runtime.getURL('blocked.html')}${query}#${url}` }).catch(() => {});

async function sweepOpenTabs(data) {
  if (!blocking(data)) return;
  for (const tab of await chrome.tabs.query({})) {
    // "swept" tabs were already open, so they do not count as an attempt
    if (tab.url && matchSite(tab.url, data.settings.blocklist)) await redirect(tab.id, tab.url, '?swept');
  }
}

async function paintBadge({ state }) {
  const colors = { focus: '#2B46C9', paused: '#B7791F', break: '#1F7A63' };
  let text = '';
  if (state.phase !== 'idle') {
    const ms = state.phase === 'paused' ? state.remainingMs : state.endsAt - Date.now();
    text = String(Math.max(0, Math.ceil(ms / MINUTE)));
    await chrome.action.setBadgeBackgroundColor({ color: colors[state.phase] });
    await chrome.action.setBadgeTextColor({ color: '#FFFFFF' });
  }
  await chrome.action.setBadgeText({ text });
  const label = { idle: 'Deep Cycle', focus: `Focusing, ${text} min left`, paused: `Paused, ${text} min left`, break: `Break, ${text} min left` };
  await chrome.action.setTitle({ title: label[state.phase] });
}

async function applySideEffects(data, before) {
  const { state } = data;
  await applyRules(data);
  await paintBadge(data);
  if (state.phase === 'focus' || state.phase === 'break') {
    await chrome.alarms.create('phase-end', { when: Math.max(Date.now() + 1000, state.endsAt) });
  } else {
    await chrome.alarms.clear('phase-end');
  }
  if (!(await chrome.alarms.get('tick'))) await chrome.alarms.create('tick', { periodInMinutes: 0.5 });
  if (state.phase !== before.phase || data.settings.blocklist.join() !== before.sites) await sweepOpenTabs(data);
}

function notify(title, message) {
  chrome.notifications.create({ type: 'basic', iconUrl: 'icons/128.png', title, message });
}

function openReviewWindow() {
  chrome.windows.create({ url: 'popup.html?window', type: 'popup', width: 376, height: 640 }).catch(() => {});
}

/* ---------- Notion sync ---------- */

let syncing = false;
async function syncNotion() {
  if (syncing) return;
  syncing = true;
  try {
    const { settings, sessions } = await load();
    if (!settings.notionToken) return;
    for (const s of sessions.filter((x) => x.ready && x.dirty)) {
      const pageId = await pushSession(settings.notionToken, settings.notionSource, s);
      await locked(async () => {
        const fresh = (await load()).sessions;
        const target = fresh.find((x) => x.id === s.id);
        if (!target) return;
        target.notionPageId = pageId;
        if (target.rev === s.rev) target.dirty = false; // edited mid-request: send again
        await chrome.storage.local.set({ sessions: fresh });
      });
    }
    await chrome.storage.local.set({ sync: { error: '', at: Date.now() } });
  } catch (error) {
    await chrome.storage.local.set({ sync: { error: error.message, at: Date.now() } });
  } finally {
    syncing = false;
  }
}

/* ---------- messages from the pages ---------- */

const actions = {
  start: (data, msg) => {
    const { state, settings } = data;
    if (state.phase === 'focus' || state.phase === 'paused') return;
    closeReview(data);
    const now = Date.now();
    const minutes = Math.min(180, Math.max(1, Math.round(msg.minutes || settings.focusMin)));
    settings.focusMin = minutes;
    state.phase = 'focus';
    state.reviewId = null;
    state.endsAt = now + minutes * MINUTE;
    state.lastBeat = now;
    state.session = { id: crypto.randomUUID(), task: msg.task.trim(), tag: msg.tag, plannedMin: minutes, startedAt: now, pauses: 0, attempts: 0 };
  },
  pause: (data) => pause(data, Date.now(), ''),
  resume: (data) => {
    const { state } = data;
    if (state.phase !== 'paused') return;
    state.phase = 'focus';
    state.pauseReason = '';
    state.endsAt = Date.now() + state.remainingMs;
    state.lastBeat = Date.now();
  },
  finish: (data) => finish(data, Date.now(), { startBreak: true }),
  endBreak: (data) => { if (data.state.phase === 'break') { data.state.phase = 'idle'; closeReview(data); } },
  review: (data, msg) => {
    const s = data.sessions.find((x) => x.id === msg.id);
    if (s) Object.assign(s, { outcome: msg.outcome || s.outcome, note: (msg.note ?? s.note).trim(), ready: true, dirty: true, rev: s.rev + 1 });
    if (data.state.reviewId === msg.id) data.state.reviewId = null;
  },
  settings: (data, msg) => {
    Object.assign(data.settings, msg.patch);
  },
  remove: (data, msg) => {
    data.sessions = data.sessions.filter((x) => x.id !== msg.id);
    if (data.state.reviewId === msg.id) data.state.reviewId = null;
  },
};

async function handle(msg, sender) {
  if (msg.type === 'check') { await tick(); return { ok: true }; }
  if (msg.type === 'sync') {
    await syncNotion();
    return { ok: true };
  }
  if (msg.type === 'connect') {
    try {
      const token = msg.token.trim();
      const source = await resolveSource(token, msg.source);
      await change(({ settings }) => Object.assign(settings, { notionToken: token, notionSource: source }));
      await chrome.storage.local.set({ sync: { error: '', at: Date.now() } });
      syncNotion();
      return { ok: true };
    } catch (error) {
      return { ok: false, error: error.message };
    }
  }
  if (msg.type === 'attempt') {
    await change(({ state }) => { if (state.phase === 'focus' && state.session) state.session.attempts += 1; });
    return { ok: true };
  }
  if (!Object.hasOwn(actions, msg.type)) return { ok: false };
  await tick(); // apply anything the clock already decided (end of cycle, sleep) first
  await change((data) => actions[msg.type](data, msg));
  syncNotion();
  return { ok: true };
}

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (sender.id !== chrome.runtime.id) return false;
  handle(msg, sender).then(reply, (e) => reply({ ok: false, error: e.message }));
  return true;
});

/* ---------- events ---------- */

chrome.alarms.onAlarm.addListener(() => tick());
chrome.runtime.onStartup.addListener(() => tick());
chrome.runtime.onInstalled.addListener(() => tick());

chrome.idle.onStateChanged.addListener(async (idle) => {
  if (idle !== 'locked') return;
  await change((data) => {
    if (data.settings.autoPauseOnLock) pause(data, Date.now(), 'Paused when your screen locked.');
  });
});

// Backup for sites whose service worker serves pages without a network request.
chrome.tabs.onUpdated.addListener(async (tabId, info) => {
  if (!info.url || !/^https?:/.test(info.url)) return;
  const data = await load();
  if (blocking(data) && matchSite(info.url, data.settings.blocklist)) redirect(tabId, info.url);
});

chrome.commands.onCommand.addListener(async (command) => {
  if (command !== 'toggle-pause') return;
  const { state } = await load();
  if (state.phase === 'focus') handle({ type: 'pause' });
  if (state.phase === 'paused') handle({ type: 'resume' });
});

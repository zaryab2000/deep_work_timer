import { DEFAULT_SETTINGS, DEFAULT_STATE, MINUTE, dayKey, matchSite, normaliseApp, siteRegex, whole } from './lib/core.js';
import { appTabs, captureFrom, cleanTasks, post, registerBridge, sessionsMessage, stateMessage } from './lib/bridge.js';
import { pushSession, resolveSource } from './lib/notion.js';

const SLEEP_GAP = 3 * MINUTE;
const ABANDONED = 120 * MINUTE; // a session left this long is over
const PRESENCE_WINDOW = 5 * MINUTE;

/* ---------- storage ---------- */

async function load() {
  const data = await chrome.storage.local.get(['state', 'settings', 'sessions', 'draft', 'nextTask']);
  return {
    draft: data.draft || {},
    nextTask: data.nextTask || null,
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
    const before = { phase: data.state.phase, sites: data.settings.blocklist.join(), app: data.settings.appUrl };
    await fn(data);
    await chrome.storage.local.set({ state: data.state, settings: data.settings, sessions: data.sessions });
    if (data.usedNextTask) await chrome.storage.local.remove('nextTask');
    await applySideEffects(data, before);
    if (data.settings.appUrl !== before.app) await registerBridge(data.settings.appUrl);
    // Not awaited: a busy app tab must never hold up the timer.
    post(data.settings.appUrl, [stateMessage(data), ...sessionsMessage(data)]).catch(() => {});
  });
}

/* ---------- cycle logic (mutates data) ---------- */

const focusLeft = (state, now) => (state.phase === 'paused' ? state.remainingMs : Math.max(0, state.endsAt - now));

function pause(data, at, reason) {
  const { state } = data;
  if (state.phase !== 'focus') return;
  state.remainingMs = Math.max(0, state.endsAt - at);
  state.phase = 'paused';
  state.checkAt = 0;
  state.pauseReason = reason;
  state.session.pauses += 1;
}

function startCycle(data, { task, tag, minutes, taskId = '' }, now) {
  const { state } = data;
  state.phase = 'focus';
  state.waiting = false;
  state.checkAt = 0;
  state.pauseReason = '';
  state.endsAt = now + minutes * MINUTE;
  state.lastBeat = now;
  state.session = { id: crypto.randomUUID(), task, tag, taskId, plannedMin: minutes, startedAt: now, pauses: 0, attempts: 0 };
}

const hasNextCycle = ({ plan }) => Boolean(plan) && plan.index < plan.total;

/** Moves the session on to its next cycle, using the task typed during the break if any. */
function nextCycle(data, now) {
  const { plan } = data.state;
  plan.index += 1;
  const typed = data.nextTask?.task?.trim();
  if (typed && typed !== plan.task) plan.taskId = ''; // different work: no longer that task
  plan.task = typed || plan.task;
  plan.tag = data.nextTask?.tag || plan.tag;
  data.nextTask = null;
  data.usedNextTask = true;
  startCycle(data, { task: plan.task, tag: plan.tag, minutes: plan.focusMin, taskId: plan.taskId }, now);
}

/** Holds a self-started cycle at full length until you resume it. Not counted as a pause. */
function holdForUser(state, reason) {
  state.phase = 'paused';
  state.waiting = true;
  state.checkAt = 0;
  state.pauseReason = reason;
  state.remainingMs = state.session.plannedMin * MINUTE;
}

function endSession(state) {
  state.phase = 'idle';
  state.plan = null;
  state.session = null;
  state.waiting = false;
  state.checkAt = 0;
  state.pauseReason = '';
}

function finish(data, now, { startBreak }) {
  const { state, sessions, draft } = data;
  const s = state.session;
  if (!s) return;
  const plannedMs = s.plannedMin * MINUTE;
  const left = focusLeft(state, now);
  const focusMs = plannedMs - left;
  const full = left < 1000;
  const endedAt = state.phase === 'focus' ? Math.min(now, state.endsAt) : now;
  state.session = null;
  state.pauseReason = '';
  state.waiting = false;
  state.checkAt = 0;
  if (focusMs < MINUTE) { // an accidental start is not worth logging
    endSession(state);
    return;
  }
  // Keep a half-typed note for the previous cycle rather than losing it.
  const previous = sessions.find((x) => x.id === state.reviewId);
  if (previous && !previous.note && draft.noteFor === previous.id && draft.note?.trim()) {
    Object.assign(previous, { note: draft.note.trim(), ready: true, dirty: true, rev: previous.rev + 1 });
  }
  closeReview(data);
  sessions.push({
    ...s, focusMs, full, endedAt,
    flow: full && s.pauses === 0 && s.attempts === 0,
    outcome: 'Not logged', note: '', ready: false, dirty: true, notionPageId: null, rev: 1,
  });
  state.reviewId = s.id;
  if (startBreak) {
    state.phase = 'break';
    state.breakMin = state.plan?.breakMin ?? data.settings.breakMin;
    state.endsAt = endedAt + state.breakMin * MINUTE;
  } else {
    endSession(state);
    closeReview(data); // no break to wait for, so sync now; a later note updates the row
  }
}

/** Marks the cycle awaiting a note as ready to sync, with or without the note. */
function closeReview(data) {
  const s = data.sessions.find((x) => x.id === data.state.reviewId);
  if (s && !s.ready) { s.ready = true; s.dirty = true; }
}

async function breakOver(data, now, events) {
  const { state, settings } = data;
  const late = now - state.endsAt;
  closeReview(data);
  if (!hasNextCycle(state) || late > ABANDONED) {
    endSession(state);
    events.push('break-ended');
    return;
  }
  nextCycle(data, now);
  if (late > SLEEP_GAP) {
    holdForUser(state, 'Your computer was away when the break ended.');
  } else if (settings.guardAutoStart) {
    if ((await chrome.idle.queryState(60)) === 'locked') holdForUser(state, 'Your screen was locked when the break ended.');
    else state.checkAt = now + PRESENCE_WINDOW;
  }
  events.push(state.waiting ? 'cycle-waiting' : 'cycle-started');
}

/** Brings state up to date with the clock. Safe to call at any time. */
async function catchUp(data, events) {
  const { state } = data;
  const now = Date.now();
  if (state.phase === 'focus') {
    if (state.lastBeat && now - state.lastBeat > SLEEP_GAP && state.lastBeat < state.endsAt) {
      pause(data, state.lastBeat, 'Paused because your computer was asleep or Chrome was closed.');
    } else if (now >= state.endsAt - 500) {
      finish(data, state.endsAt, { startBreak: true });
      events.push('focus-ended');
    } else if (state.checkAt && now >= state.checkAt) {
      state.checkAt = 0;
      if ((await chrome.idle.queryState(PRESENCE_WINDOW / 1000)) !== 'active') {
        holdForUser(state, 'No keyboard or mouse activity since this cycle began, so nothing was counted.');
        events.push('cycle-waiting');
      }
    }
  }
  if (state.phase === 'break' && now >= state.endsAt - 500) await breakOver(data, now, events);
  state.lastBeat = now;
}

function announce(events, state) {
  const { plan } = state;
  const which = plan && plan.total > 1 ? `Cycle ${plan.index} of ${plan.total}` : 'Cycle';
  if (events.includes('cycle-waiting')) notify(`${which} is waiting for you`, 'Open Deep Cycle and press Resume.');
  else if (events.includes('cycle-started')) notify(`${which} started`, plan.task || 'Back to work.');
  else if (events.includes('focus-ended')) {
    const more = hasNextCycle(state);
    notify(more || !plan || plan.total === 1 ? `${which} complete` : `All ${plan.total} cycles done`,
      more ? `Note what you got done. The next one starts in ${state.breakMin} minutes.` : 'Note what you got done, then take your break.');
  } else if (events.includes('break-ended')) notify('Break over', 'Open Deep Cycle to start the next one.');
}

async function tick() {
  const events = [];
  let after;
  await change(async (data) => {
    await catchUp(data, events);
    after = data;
  });
  announce(events, after.state);
  if (events.includes('focus-ended') && after.settings.openOnCycleEnd) openReviewWindow();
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
  const progress = state.plan?.total > 1 ? ` (cycle ${state.plan.index} of ${state.plan.total})` : '';
  await chrome.action.setTitle({ title: label[state.phase] + progress });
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

async function openReviewWindow() {
  // One window at a time: five cycles should not leave five windows behind.
  const { reviewWindow } = await chrome.storage.session.get('reviewWindow');
  if (reviewWindow) await chrome.windows.remove(reviewWindow).catch(() => {});
  const win = await chrome.windows.create({ url: 'popup.html?window', type: 'popup', width: 376, height: 700 }).catch(() => null);
  if (win) await chrome.storage.session.set({ reviewWindow: win.id });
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
    const focusMin = whole(msg.minutes, 1, 180, settings.focusMin);
    const breakMin = whole(msg.breakMin, 1, 60, settings.breakMin);
    const total = whole(msg.cycles, 1, 12, 1);
    // "One more cycle" must not overwrite the session length you normally use.
    if (msg.remember !== false) Object.assign(settings, { focusMin, breakMin, cycles: total });
    const task = String(msg.task).trim();
    const taskId = String(msg.taskId || '');
    state.reviewId = null;
    state.plan = { total, index: 1, task, tag: msg.tag, taskId, focusMin, breakMin };
    data.usedNextTask = true;
    startCycle(data, { task, tag: msg.tag, minutes: focusMin, taskId }, Date.now());
  },
  pause: (data) => pause(data, Date.now(), ''),
  resume: (data) => {
    const { state } = data;
    if (state.phase !== 'paused') return;
    if (state.waiting) state.session.startedAt = Date.now();
    state.phase = 'focus';
    state.waiting = false;
    state.pauseReason = '';
    state.endsAt = Date.now() + state.remainingMs;
    state.lastBeat = Date.now();
  },
  finish: (data) => finish(data, Date.now(), { startBreak: true }),
  startNext: (data) => {
    if (data.state.phase !== 'break' || !hasNextCycle(data.state)) return;
    closeReview(data);
    nextCycle(data, Date.now());
  },
  endSession: (data) => {
    const { state } = data;
    if (state.phase === 'focus' || state.phase === 'paused') finish(data, Date.now(), { startBreak: false });
    else { closeReview(data); endSession(state); }
  },
  review: (data, msg) => {
    const s = data.sessions.find((x) => x.id === msg.id);
    if (s) Object.assign(s, { outcome: msg.outcome || s.outcome, note: (msg.note ?? s.note).trim(), ready: true, dirty: true, rev: s.rev + 1 });
    if (s?.taskId && msg.taskDone) {
      s.taskDone = true;
      // Later cycles of this session are no longer time on a finished task.
      if (data.state.plan?.taskId === s.taskId) data.state.plan.taskId = '';
    }
    if (data.state.reviewId === msg.id) data.state.reviewId = null;
  },
  settings: (data, msg) => {
    const patch = { ...msg.patch };
    if ('appUrl' in patch) patch.appUrl = normaliseApp(patch.appUrl) ?? data.settings.appUrl;
    Object.assign(data.settings, patch);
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
      const token = msg.token.trim() || (await load()).settings.notionToken;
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

/* ---------- Deep Work Tasks ---------- */

/** Everything the app needs when it opens or asks. */
async function greeting() {
  const data = await load();
  const { captures = [] } = await chrome.storage.local.get('captures');
  return [stateMessage(data), ...sessionsMessage(data), ...(captures.length ? [{ type: 'captures', captures }] : [])];
}

/** The only things a web page may ask for. Settings, the log and Notion are out of its reach. */
const bridge = {
  ping: async () => ({ post: [{ type: 'ready' }] }),
  hello: async () => ({ post: await greeting() }),
  today: async (msg) => {
    await chrome.storage.local.set({ appToday: { day: dayKey(Date.now()), tasks: cleanTasks(msg.tasks) } });
    return {};
  },
  focus: async (msg) => {
    const taskId = typeof msg.taskId === 'string' ? msg.taskId.slice(0, 120) : '';
    const title = typeof msg.title === 'string' ? msg.title.trim().slice(0, 200) : '';
    const answer = (ok, error = '') => ({ post: [{ type: 'focus-result', ok, error }] });
    if (!title) return answer(false, 'That task has no name.');
    await tick();
    let started = false;
    await change((data) => {
      if (data.state.phase === 'focus' || data.state.phase === 'paused') return;
      actions.start(data, { task: title, taskId, tag: data.sessions.at(-1)?.tag || 'Other', cycles: msg.cycles, remember: false });
      started = true;
    });
    syncNotion();
    return started ? answer(true) : answer(false, 'A cycle is already running.');
  },
  'ack-sessions': async (msg) => {
    const seen = new Map(Array.isArray(msg.ack) ? msg.ack.filter(Array.isArray) : []);
    await locked(async () => {
      const { sessions } = await load();
      for (const s of sessions) if (seen.has(s.id)) s.appRev = seen.get(s.id);
      await chrome.storage.local.set({ sessions });
    });
    return {};
  },
  'ack-captures': async (msg, sender) => {
    const done = new Set(Array.isArray(msg.ids) ? msg.ids : []);
    let removed = 0;
    await locked(async () => {
      const { captures = [] } = await chrome.storage.local.get('captures');
      const left = captures.filter((c) => !done.has(c.id));
      removed = captures.length - left.length;
      await chrome.storage.local.set({ captures: left });
    });
    if (removed) {
      notify('Saved to your Inbox', removed === 1 ? 'Added to Deep Work Tasks.' : `${removed} items added to Deep Work Tasks.`);
      const { captureWindow } = await chrome.storage.session.get('captureWindow');
      if (captureWindow && sender.tab?.windowId === captureWindow) {
        await chrome.storage.session.remove('captureWindow');
        setTimeout(() => chrome.windows.remove(captureWindow).catch(() => {}), 1200);
      }
    }
    return {};
  },
};

async function fromPage(msg, sender) {
  const { settings } = await load();
  const origin = sender.url ? new URL(sender.url).origin : '';
  if (!settings.appUrl || origin !== settings.appUrl || sender.frameId !== 0 || !Object.hasOwn(bridge, msg.bridge)) return {};
  return bridge[msg.bridge](msg.data ?? {}, sender);
}

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (sender.id !== chrome.runtime.id) return false;
  // Only the extension's own pages may run commands. A content script is a web page speaking.
  const own = sender.url?.startsWith(chrome.runtime.getURL(''));
  if (!own && typeof msg?.bridge !== 'string') return false;
  (own ? handle(msg, sender) : fromPage(msg, sender)).then(reply, (e) => reply({ ok: false, error: e.message }));
  return true;
});

/* ---------- right-click to the Inbox ---------- */

async function capture(info, tab) {
  const item = captureFrom(info, tab);
  if (!item) return;
  const { settings } = await load();
  if (!settings.appUrl) return notify('Deep Work Tasks is not set up', 'Add its address in Deep Cycle settings.');
  let captures;
  await locked(async () => {
    captures = [...((await chrome.storage.local.get('captures')).captures || []), item].slice(-100);
    await chrome.storage.local.set({ captures });
  });
  const open = await appTabs(settings.appUrl);
  for (const t of open) {
    const delivered = await chrome.tabs.sendMessage(t.id, { post: [{ type: 'captures', captures }] }).then(() => true, () => false);
    if (delivered) return;
  }
  // No app tab: a small window picks the item up and closes. Nothing goes in its address.
  const win = await chrome.windows.create({ url: `${settings.appUrl}/#/capture`, type: 'popup', width: 420, height: 300 }).catch(() => null);
  if (win) await chrome.storage.session.set({ captureWindow: win.id });
}

chrome.contextMenus.onClicked.addListener((info, tab) => { capture(info, tab); });

async function setUp() {
  // The content script has no business reading the Notion token or the log.
  await chrome.storage.local.setAccessLevel?.({ accessLevel: 'TRUSTED_CONTEXTS' })?.catch(() => {});
  await chrome.contextMenus.removeAll();
  chrome.contextMenus.create({ id: 'deep-work-inbox', title: 'Add to Deep Work Inbox', contexts: ['page', 'link', 'selection'] });
  await registerBridge((await load()).settings.appUrl);
}

/* ---------- events ---------- */

chrome.alarms.onAlarm.addListener(() => tick());
chrome.runtime.onStartup.addListener(() => { setUp(); tick(); });
chrome.runtime.onInstalled.addListener(() => { setUp(); tick(); });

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

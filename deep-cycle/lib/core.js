export const TAGS = ['Code', 'Writing', 'Research', 'Design', 'Meetings', 'Admin', 'Other'];
export const MINUTE = 60_000;

export const DEFAULT_SETTINGS = {
  focusMin: 50,
  breakMin: 10,
  cycles: 1,
  guardAutoStart: true,
  blocklist: [],
  autoPauseOnLock: true,
  blockWhilePaused: false,
  openOnCycleEnd: true,
  notionToken: '',
  notionSource: '',
  appUrl: 'http://localhost:8787', // Deep Work Tasks; empty turns the link off
};

export const DEFAULT_STATE = {
  phase: 'idle', // idle | focus | paused | break
  session: null,
  endsAt: 0,
  remainingMs: 0,
  breakMin: 10,
  lastBeat: 0,
  reviewId: null,
  pauseReason: '',
  plan: null, // { total, index, task, tag, focusMin, breakMin }
  waiting: false, // a cycle that started by itself and is waiting for you
  checkAt: 0, // when to confirm someone is at the keyboard
};

/** Turns whatever was typed or pasted into "domain.com" or "domain.com/path". */
export function normaliseSite(input) {
  let text = String(input || '').trim();
  if (!text || /\s/.test(text)) return null;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) text = 'https://' + text;
  let url;
  try { url = new URL(text); } catch { return null; }
  if (!['http:', 'https:'].includes(url.protocol)) return null;
  const host = url.hostname.replace(/^www\./, '').replace(/\.$/, '');
  if (!host.includes('.') && host !== 'localhost') return null;
  const path = url.pathname.replace(/\/+$/, '');
  return host + path;
}

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function siteRegex(site) {
  const slash = site.indexOf('/');
  const host = slash < 0 ? site : site.slice(0, slash);
  const path = slash < 0 ? '' : site.slice(slash);
  const tail = path ? `${escapeRegex(path)}([/?#].*)?` : '([/?#].*)?';
  return `^https?://([^/?#@]*\\.)?${escapeRegex(host)}\\.?(:[0-9]+)?${tail}$`;
}

export function matchSite(url, blocklist) {
  return blocklist.find((site) => new RegExp(siteRegex(site), 'i').test(url)) || null;
}

/**
 * The address of Deep Work Tasks, reduced to its origin. Plain http is accepted only for this
 * computer or your own network. Returns '' to turn the link off and null if unusable.
 */
export function normaliseApp(input) {
  const text = String(input ?? '').trim();
  if (!text) return '';
  let url;
  try { url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`); } catch { return null; }
  if (url.username || url.password) return null;
  const local = /^(localhost|127\.0\.0\.1|10(\.\d+){3}|192\.168(\.\d+){2}|172\.(1[6-9]|2\d|3[01])(\.\d+){2})$/.test(url.hostname);
  if (url.protocol === 'https:' ? !url.hostname.includes('.') && !local : !(url.protocol === 'http:' && local)) return null;
  return url.origin;
}

/** Total minutes for a session: there is no break counted after the last cycle. */
export const planMinutes = (cycles, focusMin, breakMin) => cycles * focusMin + (cycles - 1) * breakMin;

export const whole = (value, min, max, fallback) => {
  const n = Math.round(Number(value));
  return Number.isFinite(n) && n >= min ? Math.min(max, n) : fallback;
};

export function clock(ms) {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function duration(ms) {
  const minutes = Math.round(ms / MINUTE);
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (!h) return `${m}m`;
  return m ? `${h}h ${m}m` : `${h}h`;
}

export function dayKey(ts) {
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** ISO timestamp that keeps the local UTC offset, so Notion groups by your day. */
export function localIso(ts) {
  const d = new Date(ts);
  const offset = -d.getTimezoneOffset();
  const sign = offset >= 0 ? '+' : '-';
  const pad = (n) => String(Math.floor(Math.abs(n))).padStart(2, '0');
  return `${dayKey(ts)}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}${sign}${pad(offset / 60)}:${pad(offset % 60)}`;
}

export function weekStart(ts = Date.now()) {
  const d = new Date(ts);
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); // Monday
  return d.getTime();
}

export function summarise(sessions) {
  return sessions.reduce((t, s) => {
    t.focusMs += s.focusMs;
    t.cycles += s.full ? 1 : 0;
    t.flow += s.flow ? 1 : 0;
    t.sessions += 1;
    return t;
  }, { focusMs: 0, cycles: 0, flow: 0, sessions: 0 });
}

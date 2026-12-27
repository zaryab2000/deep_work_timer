import { MINUTE, dayKey, duration, normaliseApp, normaliseSite, summarise, weekStart, localIso } from './lib/core.js';
import { $, el, read, send } from './lib/ui.js';

const SUGGESTED = ['x.com', 'twitter.com', 'youtube.com', 'instagram.com', 'reddit.com', 'linkedin.com'];
let data = await read();
let offset = 0;

function route() {
  const tab = ['log', 'sites', 'settings'].includes(location.hash.slice(1)) ? location.hash.slice(1) : 'log';
  for (const s of document.querySelectorAll('section')) s.hidden = s.id !== tab;
  for (const a of document.querySelectorAll('nav a')) a.toggleAttribute('aria-current', false);
  document.querySelector(`nav a[href="#${tab}"]`).setAttribute('aria-current', 'page');
}

const addDays = (ts, n) => { const d = new Date(ts); d.setDate(d.getDate() + n); return d.getTime(); };
const short = (ts, opts) => new Date(ts).toLocaleDateString(undefined, opts);

function renderLog() {
  const from = addDays(weekStart(), offset * 7);
  const to = addDays(from, 7);
  const week = data.sessions.filter((s) => s.startedAt >= from && s.startedAt < to);
  const t = summarise(week);
  $('#week-label').textContent = `${short(from, { day: 'numeric', month: 'short' })} to ${short(addDays(from, 6), { day: 'numeric', month: 'short', year: 'numeric' })}`;
  $('#next').disabled = offset >= 0;
  $('#total').textContent = duration(t.focusMs);
  $('#totals').textContent = `focused across ${t.sessions} ${t.sessions === 1 ? 'session' : 'sessions'}: ${t.cycles} full ${t.cycles === 1 ? 'cycle' : 'cycles'}, ${t.flow} in flow (no pauses, no blocked visits)`;

  const days = Array.from({ length: 7 }, (_, i) => addDays(from, i));
  const perDay = days.map((d) => summarise(week.filter((s) => dayKey(s.startedAt) === dayKey(d))).focusMs);
  const max = Math.max(...perDay, 60 * MINUTE);
  $('#chart').replaceChildren(...perDay.map((ms) => {
    const bar = el('b');
    bar.style.height = `${(ms / max) * 150}px`;
    return el('div', { className: 'day' }, el('span', { textContent: ms ? duration(ms) : '' }), bar);
  }));
  $('#daynames').replaceChildren(...days.map((d) => el('span', { textContent: short(d, { weekday: 'short' }) })));

  const tags = {};
  for (const s of week) tags[s.tag] = (tags[s.tag] || 0) + s.focusMs;
  const top = Math.max(...Object.values(tags), 1);
  $('#by-tag').replaceChildren(...Object.entries(tags).sort((a, b) => b[1] - a[1]).map(([tag, ms]) => {
    const bar = el('b');
    bar.style.width = `${(ms / top) * 100}%`;
    return el('div', { className: 'tagrow' }, el('span', { textContent: tag }), el('div', {}, bar), el('span', { textContent: duration(ms) }));
  }));

  $('#empty').hidden = week.length > 0;
  $('#rows').replaceChildren(...[...week].reverse().map((s) => {
    const outcome = el('select', { ariaLabel: 'Outcome' }, ...['Done', 'Partial', 'Drifted', 'Not logged'].map((o) => el('option', { value: o, textContent: o })));
    outcome.value = s.outcome;
    outcome.onchange = () => send('review', { id: s.id, outcome: outcome.value });
    const note = el('input', { type: 'text', value: s.note, ariaLabel: 'What got done', placeholder: 'Add a note' });
    note.onchange = () => send('review', { id: s.id, note: note.value });
    const remove = el('button', { className: 'link', textContent: 'Delete' });
    remove.onclick = () => confirm(`Delete "${s.task || 'Untitled'}" from this browser? A row already in Notion stays there.`) && send('remove', { id: s.id });
    return el('tr', {},
      el('td', { className: 'num', textContent: new Date(s.startedAt).toLocaleString(undefined, { weekday: 'short', hour: '2-digit', minute: '2-digit' }) }),
      el('td', {}, el('div', { textContent: s.task || 'Untitled focus' }), el('div', { className: 'muted', textContent: s.flow ? `${s.tag}, in flow` : s.tag })),
      el('td', {}, note),
      el('td', { className: 'num', textContent: duration(s.focusMs) }),
      el('td', {}, outcome),
      el('td', {}, remove));
  }));
}

const saveList = (blocklist) => send('settings', { patch: { blocklist } });

function renderSites() {
  const list = data.settings.blocklist;
  $('#list').replaceChildren(...list.map((site) => {
    const remove = el('button', { textContent: 'Unblock' });
    const focusing = data.state.phase === 'focus';
    remove.onclick = () => {
      if (focusing && !confirm(`You are mid-cycle. Unblock ${site} anyway?`)) return;
      saveList(list.filter((x) => x !== site));
    };
    return el('li', {}, el('span', { textContent: site }), remove);
  }));
  if (!list.length) $('#list').append(el('li', { className: 'muted', textContent: 'Nothing blocked yet. Add an address above.' }));
  $('#suggested').replaceChildren(...SUGGESTED.filter((s) => !list.includes(s)).map((site) => {
    const b = el('button', { textContent: `Add ${site}` });
    b.onclick = () => saveList([...list, site]);
    return b;
  }));
}

function renderNotionStatus() {
  const { settings, sync, sessions } = data;
  const waiting = sessions.filter((s) => s.ready && s.dirty).length;
  const status = $('#notion-status');
  status.className = sync.error ? 'error' : '';
  status.textContent = sync.error ? sync.error
    : settings.notionToken ? `Connected.${waiting ? ` ${waiting} waiting to sync.` : ' Everything finished is synced.'}` : 'Not connected.';
}

function fillSettings() {
  const s = data.settings;
  $('#focusMin').value = s.focusMin;
  $('#breakMin').value = s.breakMin;
  $('#cycles').value = s.cycles;
  for (const k of ['guardAutoStart', 'autoPauseOnLock', 'blockWhilePaused', 'openOnCycleEnd']) $(`#${k}`).checked = s[k];
  // The saved token is never written back into the page.
  $('#token').placeholder = s.notionToken ? 'Saved. Leave blank to keep it.' : '';
  $('#source').value = s.notionSource;
  $('#appUrl').value = s.appUrl;
}

$('#add').onsubmit = (e) => {
  e.preventDefault();
  const site = normaliseSite($('#site').value);
  $('#site-error').hidden = Boolean(site);
  if (!site) { $('#site-error').textContent = 'Enter a web address such as youtube.com.'; return; }
  if (!data.settings.blocklist.includes(site)) saveList([...data.settings.blocklist, site]);
  $('#site').value = '';
};
$('#timer').onsubmit = async (e) => {
  e.preventDefault();
  await send('settings', { patch: {
    focusMin: Number($('#focusMin').value), breakMin: Number($('#breakMin').value), cycles: Number($('#cycles').value),
    guardAutoStart: $('#guardAutoStart').checked,
    autoPauseOnLock: $('#autoPauseOnLock').checked, blockWhilePaused: $('#blockWhilePaused').checked,
    openOnCycleEnd: $('#openOnCycleEnd').checked,
  } });
  $('#timer-status').textContent = 'Saved.';
};
$('#app').onsubmit = async (e) => {
  e.preventDefault();
  const appUrl = normaliseApp($('#appUrl').value);
  const status = $('#app-status');
  status.className = appUrl === null ? 'error' : '';
  if (appUrl === null) { status.textContent = 'Use an https address, or http for localhost or your own network.'; return; }
  await send('settings', { patch: { appUrl } });
  $('#appUrl').value = appUrl;
  status.textContent = appUrl ? 'Saved. Reload the app tab.' : 'Saved. The link is off.';
};
$('#notion').onsubmit = async (e) => {
  e.preventDefault();
  $('#notion-status').textContent = 'Connecting…';
  const result = await send('connect', { token: $('#token').value, source: $('#source').value });
  data = await read();
  if (result.ok) $('#token').value = '';
  renderNotionStatus();
  if (!result.ok) { $('#notion-status').className = 'error'; $('#notion-status').textContent = result.error; }
};
$('#prev').onclick = () => { offset -= 1; renderLog(); };
$('#next').onclick = () => { offset += 1; renderLog(); };
$('#csv').onclick = () => {
  const cell = (v) => {
    let s = String(v);
    if (/^[=+\-@]/.test(s)) s = `'${s}`; // stop spreadsheets running it as a formula
    return `"${s.replaceAll('"', '""')}"`;
  };
  const rows = [['Start', 'End', 'Task', 'Tag', 'Got done', 'Outcome', 'Focus minutes', 'Pauses', 'Blocked attempts', 'Full cycle', 'Flow'],
    ...data.sessions.map((s) => [localIso(s.startedAt), localIso(s.endedAt), s.task, s.tag, s.note, s.outcome, Math.round(s.focusMs / MINUTE), s.pauses, s.attempts, s.full, s.flow])];
  const blob = new Blob([rows.map((r) => r.map(cell).join(',')).join('\n')], { type: 'text/csv' });
  const link = el('a', { href: URL.createObjectURL(blob), download: `deep-cycle-${dayKey(Date.now())}.csv` });
  link.click();
  URL.revokeObjectURL(link.href);
};

window.addEventListener('hashchange', route);
chrome.storage.onChanged.addListener(async (changes) => {
  data = await read();
  if (changes.sessions) renderLog();
  if (changes.settings || changes.state) renderSites();
  if (changes.sessions || changes.sync || changes.settings) renderNotionStatus();
});
route();
fillSettings();
renderLog();
renderSites();
renderNotionStatus();

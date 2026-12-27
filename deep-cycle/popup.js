import { TAGS, MINUTE, clock, duration, dayKey, matchSite, normaliseSite, summarise, planMinutes, whole } from './lib/core.js';
import { $, el, read, send, choices, chosen, paintMinutes } from './lib/ui.js';
import { todaysTasks } from './lib/bridge.js';

if (location.search.includes('window')) document.body.classList.add('window');

let data = await read();
let checking = false;
let shownReview = null;
let shownBreak = null;

const draft = () => chrome.storage.local.set({ draft: {
  task: $('#task').value, tag: chosen('tag'), note: $('#note').value, noteFor: data.state.reviewId,
} });

/* Today's plan from Deep Work Tasks, so a cycle can be tied to a task. */
let planned = [];
const pickedId = () => planned.find((t) => t.title === $('#task').value)?.id || '';

async function showPlanned() {
  planned = todaysTasks((await chrome.storage.local.get('appToday')).appToday);
  $('#planned').hidden = !planned.length;
  $('#planned').replaceChildren(...planned.slice(0, 6).map((t) => {
    const button = el('button', { type: 'button', textContent: t.title, title: t.title });
    button.setAttribute('aria-pressed', String(t.title === $('#task').value));
    button.onclick = () => {
      $('#task').value = t.title;
      draft();
      showPlanned();
      $('#task').focus();
    };
    return button;
  }));
}

function fillForms() {
  const { settings, sessions } = data;
  const last = sessions.at(-1);
  $('#task').value = data.draft.task ?? '';
  choices($('#tags'), 'tag', TAGS.map((t) => [t, t]), data.draft.tag || last?.tag || 'Code');
  const lengths = [...new Set([25, 45, 50, 60, settings.focusMin])].sort((a, b) => a - b);
  choices($('#lengths'), 'length', lengths.map((m) => [m, `${m}m`]), settings.focusMin);
  const breaks = [...new Set([5, 10, 15, settings.breakMin])].sort((a, b) => a - b);
  choices($('#breaks'), 'rest', breaks.map((m) => [m, `${m}m`]), settings.breakMin);
  $('#cycles').value = settings.cycles;
  $('#next-tag').replaceChildren(...TAGS.map((t) => el('option', { value: t, textContent: t })));
  showTotal();
  choices($('#outcomes'), 'outcome', [['Done', 'Done'], ['Partial', 'Partly'], ['Drifted', 'Drifted']]);
  if (data.draft.noteFor && data.draft.noteFor === data.state.reviewId) $('#note').value = data.draft.note;
}

const cycleCount = () => whole($('#cycles').value, 1, 12, 1);

function showTotal() {
  const n = cycleCount();
  const total = planMinutes(n, Number(chosen('length')), Number(chosen('rest')));
  const end = new Date(Date.now() + total * MINUTE).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  $('#total-time').textContent = `${duration(total * MINUTE)}, until ${end}`;
}

function render() {
  const { state, settings, sessions, sync } = data;
  const reviewing = sessions.find((s) => s.id === state.reviewId);
  const active = state.phase === 'focus' || state.phase === 'paused';
  document.body.dataset.phase = state.phase;
  $('#review').hidden = !reviewing;
  $('#setup').hidden = state.phase !== 'idle' || Boolean(reviewing);
  $('#running').hidden = !active;
  $('#break').hidden = state.phase !== 'break';

  if (state.reviewId !== shownReview) {
    if (shownReview !== null) {
      $('#note').value = '';
      $('#task-done').checked = false;
      for (const r of document.querySelectorAll('input[name=outcome]')) r.checked = false;
    }
    shownReview = state.reviewId;
  }
  if (reviewing) {
    const minutes = duration(reviewing.focusMs);
    $('#review-title').textContent = `${minutes} done. What did you get done?`;
    $('#done-row').hidden = !reviewing.taskId;
  }

  const todays = sessions.filter((s) => dayKey(s.startedAt) === dayKey(Date.now()));
  const t = summarise(todays);
  $('#today').textContent = t.sessions
    ? `Today: ${duration(t.focusMs)} focused, ${t.cycles} full ${t.cycles === 1 ? 'cycle' : 'cycles'}, ${t.flow} in flow`
    : 'No cycles yet today.';
  $('#blocks').replaceChildren(...todays.map((s) => {
    const b = el('i', { title: `${s.task || 'Untitled'}: ${duration(s.focusMs)}`, className: s.full ? '' : 'cut' });
    b.style.flex = `0 1 ${Math.min(60, s.focusMs / MINUTE)}px`;
    return b;
  }));

  const { plan } = state;
  const many = plan?.total > 1;
  const more = Boolean(plan) && plan.index < plan.total;

  if (active) {
    const s = state.session;
    $('#progress').hidden = !many;
    if (many) {
      $('#progress strong').textContent = `Cycle ${plan.index} of ${plan.total}`;
      $('#progress .pips').replaceChildren(...Array.from({ length: plan.total }, (_, i) =>
        el('i', { className: i < plan.index - 1 ? 'done' : i === plan.index - 1 ? 'now' : '' })));
    }
    $('#current').textContent = `${s.tag}: ${s.task || 'Untitled focus'}`;
    const open = settings.blockWhilePaused ? 'Sites stay blocked.' : 'Sites are open until you resume.';
    $('#reason').textContent = state.pauseReason || `Paused. ${open}`;
    $('#reason').hidden = state.phase !== 'paused';
    $('#toggle').textContent = state.phase === 'paused' ? 'Resume' : 'Pause';
    $('#finish').textContent = more ? 'Skip to break' : 'Finish now';
    $('#finish').hidden = state.waiting;
    $('#end-running').hidden = !many && !state.waiting;
    const sites = settings.blocklist.length;
    $('#meta').textContent = `${sites} ${sites === 1 ? 'site' : 'sites'} on your block list. ${s.pauses} ${s.pauses === 1 ? 'pause' : 'pauses'}, ${s.attempts} blocked ${s.attempts === 1 ? 'visit' : 'visits'} this cycle.`;
  }

  if (state.phase === 'break') {
    $('#break-title').textContent = many ? (more ? `Break after cycle ${plan.index} of ${plan.total}` : `All ${plan.total} cycles done`) : 'Break';
    $('#break-text').textContent = more ? 'The next cycle starts when this ends.' : 'Sites are open. Stand up, drink water.';
    $('#up-next').hidden = !more;
    $('#again').textContent = more ? `Start cycle ${plan.index + 1} now` : 'Start one more cycle, same task';
    $('#new-task').textContent = more ? 'End session' : 'End break and pick a new task';
    const key = `${state.endsAt}`;
    if (key !== shownBreak && plan) { // fill once per break, so typing is not overwritten
      shownBreak = key;
      const typed = data.nextTask;
      $('#next-task').value = typed?.task ?? plan.task;
      $('#next-tag').value = typed?.tag ?? plan.tag;
    }
  }

  const message = sync.error
    ? `Not synced to Notion: ${sync.error} Your log is saved here.`
    : !settings.notionToken && sessions.length ? 'Notion is not connected. Your log is saved in this browser.' : '';
  $('#sync').textContent = message;
  $('#sync').hidden = !message;
  paintClock();
}

function paintClock() {
  const { state } = data;
  if (state.phase === 'idle') return;
  const left = state.phase === 'paused' ? state.remainingMs : Math.max(0, state.endsAt - Date.now());
  const total = state.phase === 'break' ? state.breakMin : state.session.plannedMin;
  const isBreak = state.phase === 'break';
  $(isBreak ? '#break-clock' : '#clock').textContent = clock(left);
  paintMinutes($(isBreak ? '#break-grid' : '#grid'), total, total * MINUTE - left);
  // Alarms can run a few seconds late, so ask the background to close the cycle now.
  if (left === 0 && state.phase !== 'paused' && !checking) {
    checking = true;
    send('check').finally(() => { checking = false; });
  }
}

async function offerBlock() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.url || !/^https?:/.test(tab.url)) return;
  const site = normaliseSite(new URL(tab.url).hostname);
  if (!site || matchSite(tab.url, data.settings.blocklist)) return;
  const button = $('#block-site');
  button.textContent = `Add ${site} to block list`;
  button.hidden = false;
  button.onclick = async () => {
    await send('settings', { patch: { blocklist: [...data.settings.blocklist, site] } });
    button.hidden = true;
  };
}

const start = async (task, tag, options) => {
  await chrome.storage.local.set({ draft: { tag } });
  $('#task').value = '';
  await send('start', { task, tag, ...options });
};

$('#setup').addEventListener('submit', (e) => {
  e.preventDefault();
  if (!$('#task').value.trim()) return $('#task').focus();
  start($('#task').value, chosen('tag'), { taskId: pickedId(), minutes: Number(chosen('length')), breakMin: Number(chosen('rest')), cycles: cycleCount() });
});
$('#setup').addEventListener('input', (e) => {
  draft();
  showTotal();
  if (e.target.id === 'task') showPlanned();
});
const step = (by) => { $('#cycles').value = whole(cycleCount() + by, 1, 12, 1); showTotal(); };
$('#fewer').onclick = () => step(-1);
$('#more').onclick = () => step(1);
$('#cycles').onchange = () => { $('#cycles').value = cycleCount(); };
$('#up-next').addEventListener('input', () => chrome.storage.local.set({ nextTask: { task: $('#next-task').value, tag: $('#next-tag').value } }));
$('#end-running').onclick = () => send('endSession');
$('#review').addEventListener('input', draft);
$('#review').addEventListener('submit', async (e) => {
  e.preventDefault();
  await send('review', { id: data.state.reviewId, note: $('#note').value, outcome: chosen('outcome'), taskDone: $('#task-done').checked });
  $('#note').value = '';
});
$('#skip').onclick = () => send('review', { id: data.state.reviewId });
$('#toggle').onclick = () => send(data.state.phase === 'paused' ? 'resume' : 'pause');
$('#finish').onclick = () => send('finish');
// Leaving the break saves whatever is in the note box.
const saveNote = async () => {
  if (data.state.reviewId) await send('review', { id: data.state.reviewId, note: $('#note').value, outcome: chosen('outcome'), taskDone: $('#task-done').checked });
};
$('#new-task').onclick = async () => {
  await saveNote();
  await send('endSession');
  $('#task').focus();
};
$('#again').onclick = async () => {
  const last = data.sessions.at(-1);
  const { plan } = data.state;
  const finished = $('#task-done').checked && data.state.reviewId === last?.id;
  await saveNote();
  if (plan && plan.index < plan.total) return send('startNext');
  start(last?.task || '', last?.tag || 'Code', { taskId: finished ? '' : last?.taskId, minutes: data.settings.focusMin, cycles: 1, remember: false });
};

chrome.storage.onChanged.addListener(async (changes) => {
  data = await read();
  render();
  if (changes.appToday) showPlanned();
});

await send('check');
data = await read();
fillForms();
render();
showPlanned();
offerBlock();
if (!$('#setup').hidden) $('#task').focus();
setInterval(paintClock, 250);

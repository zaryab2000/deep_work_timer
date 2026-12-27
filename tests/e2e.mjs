// End-to-end tests in a real Chromium with the extension loaded. Notion is faked.
// Set CHROMIUM=/path/to/chromium to use a browser other than Playwright's own.
import { chromium } from 'playwright';
import http from 'node:http';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ext = fileURLToPath(new URL('../deep-cycle', import.meta.url));
const shots = process.env.SHOTS;
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'deep-cycle-'));
const server = http.createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end('<h1>real site</h1>'); }).listen(8765);
const ctx = await chromium.launchPersistentContext(profile, {
  executablePath: process.env.CHROMIUM, headless: false, viewport: null,
  args: ['--headless=new', `--disable-extensions-except=${ext}`, `--load-extension=${ext}`, '--host-resolver-rules=MAP *.test 127.0.0.1', '--no-proxy-server'],
});
const sw = ctx.serviceWorkers()[0] || await ctx.waitForEvent('serviceworker');
const base = `chrome-extension://${new URL(sw.url()).host}`;
const errors = [];
ctx.on('page', (p) => { p.on('pageerror', (e) => errors.push(e.message)); p.on('console', (m) => m.type() === 'error' && errors.push(m.text())); });
sw.on('console', (m) => m.type() === 'error' && errors.push('worker: ' + m.text()));

await sw.evaluate(() => {
  globalThis.notion = [];
  globalThis.presence = 'active';
  chrome.idle.queryState = async () => globalThis.presence;
  globalThis.fetch = async (url, o) => {
    notion.push({ method: o.method, url, body: o.body ? JSON.parse(o.body) : null });
    return new Response(JSON.stringify(url.endsWith('/query') ? { results: [] } : { id: 'page-' + notion.length }), { status: 200 });
  };
});

const wait = (ms = 600) => new Promise((r) => setTimeout(r, ms));
const get = (k) => sw.evaluate(async (k) => (await chrome.storage.local.get(k))[k], k);
const patchState = (patch) => sw.evaluate(async (p) => {
  const { state } = await chrome.storage.local.get('state');
  await chrome.storage.local.set({ state: { ...state, ...p } });
}, patch);

const popup = await ctx.newPage();
await popup.setViewportSize({ width: 360, height: 600 });
await popup.goto(`${base}/popup.html`);
await popup.waitForSelector('#setup:not([hidden])');
const msg = (m) => popup.evaluate((m) => chrome.runtime.sendMessage(m), m);
const check = async () => { await msg({ type: 'check' }); await wait(); };
const expire = async (lateMs = 100) => { await patchState({ endsAt: Date.now() - lateMs, lastBeat: Date.now() }); await check(); };
const refresh = async () => { await popup.bringToFront(); await popup.reload(); await wait(); };
const shot = async (name) => { if (shots) await popup.screenshot({ path: `${shots}/${name}.png`, fullPage: true }); };
const height = () => popup.evaluate(() => document.body.scrollHeight);

await msg({ type: 'settings', patch: { blocklist: ['blocked.test', 'video.test/shorts'] } });
assert.ok((await msg({ type: 'connect', token: 'test-token', source: '00000000-0000-0000-0000-000000000000' })).ok);

/* ---------- blocking ---------- */
const open = await ctx.newPage();
await open.goto('http://blocked.test:8765/already-open');
await popup.bringToFront();
await popup.fill('#task', 'Write the article');
await popup.click('text=Writing');
await popup.locator('#lengths').getByText('45m').click();
await popup.locator('#breaks').getByText('5m', { exact: true }).click();
for (let i = 0; i < 2; i++) await popup.click('#more');
assert.match(await popup.textContent('#total-time'), /^2h 25m/, '3 x 45 + 2 x 5');
assert.ok(await height() <= 600, 'setup fits in a popup');
await shot('setup');
await popup.press('#task', 'Enter');
await popup.waitForSelector('#running:not([hidden])');
await wait(1000);
assert.match(open.url(), /blocked\.html\?swept#http:\/\/blocked\.test/, 'open tab swept');
assert.equal((await get('state')).session.attempts, 0);

const site = await ctx.newPage();
const go = async (u) => { await site.goto(u).catch(() => {}); await wait(); };
await go('http://www.blocked.test:8765/feed?a=1&b=2');
assert.match(site.url(), /blocked\.html#http:\/\/www\.blocked\.test:8765\/feed\?a=1&b=2/);
await site.reload(); await wait();
assert.equal((await get('state')).session.attempts, 1, 'one attempt, reload not recounted');
await go('http://notblocked.test:8765/');
assert.equal(await site.textContent('h1'), 'real site');
await go('http://video.test:8765/home');
await site.evaluate(() => history.pushState({}, '', '/shorts/2')); await wait();
assert.match(site.url(), /blocked\.html/, 'in-page navigation blocked');

/* ---------- cycle 1 of 3, then break ---------- */
await refresh();
assert.equal(await popup.textContent('#progress strong'), 'Cycle 1 of 3');
assert.equal(await popup.textContent('#finish'), 'Skip to break');
await shot('cycle-1');
await expire();
let state = await get('state');
assert.equal(state.phase, 'break'); assert.equal(state.breakMin, 5);
await refresh();
await popup.fill('#next-task', 'Edit the article');
await popup.fill('#note', 'Half typed note');
await wait(300);
console.log('break height', await height()); assert.ok(await height() <= 640, 'break with note stays compact');
await shot('break-with-note');
await go('http://blocked.test:8765/');
assert.equal(await site.textContent('h1'), 'real site', 'open during break');

/* ---------- cycle 2 starts by itself, note still pending ---------- */
await expire();
state = await get('state');
assert.equal(state.phase, 'focus'); assert.equal(state.plan.index, 2);
assert.equal(state.session.task, 'Edit the article'); assert.ok(state.checkAt > Date.now());
assert.match(site.url(), /blocked\.html\?swept/, 'blocked again');
await refresh();
assert.ok(await popup.isVisible('#review'), 'note for cycle 1 still offered');
assert.equal(await popup.inputValue('#note'), 'Half typed note');
assert.ok(await height() <= 600, 'note plus running timer fits');
await shot('cycle-2-with-note');
await popup.click('text=Done');
await popup.click('text=Save note'); await wait();
assert.equal((await get('sessions'))[0].note, 'Half typed note');
assert.ok((await sw.evaluate(() => notion)).some((c) => c.method === 'PATCH'), 'synced row updated with the note');

/* ---------- nobody at the keyboard ---------- */
await sw.evaluate(() => { presence = 'idle'; });
await patchState({ checkAt: Date.now() - 100, lastBeat: Date.now() }); await check();
state = await get('state');
assert.equal(state.phase, 'paused'); assert.equal(state.waiting, true);
assert.equal(state.remainingMs, 45 * 60000, 'nothing counted'); assert.equal(state.session.pauses, 0);
await sw.evaluate(() => { presence = 'active'; });
await msg({ type: 'resume' }); await wait();
assert.equal((await get('state')).waiting, false);

/* ---------- skip to break, then screen locked when it ends ---------- */
await patchState({ endsAt: Date.now() + 25 * 60000 });
await msg({ type: 'finish' }); await wait();
assert.equal(Math.round((await get('sessions'))[1].focusMs / 60000), 20);
await sw.evaluate(() => { presence = 'locked'; });
await expire();
state = await get('state');
assert.equal(state.plan.index, 3); assert.equal(state.waiting, true);
await sw.evaluate(() => { presence = 'active'; });
await msg({ type: 'resume' }); await wait();

/* ---------- last cycle: no further auto-start ---------- */
await expire();
state = await get('state');
assert.equal(state.phase, 'break'); assert.equal(state.plan.index, 3);
await refresh();
assert.equal(await popup.textContent('#break-title'), 'All 3 cycles done');
assert.ok(!(await popup.isVisible('#up-next')));
await shot('all-done');
await expire();
state = await get('state');
assert.equal(state.phase, 'idle'); assert.equal(state.plan, null);
assert.equal((await get('sessions')).length, 3);

/* ---------- start next now, end session, abandoned and slept sessions ---------- */
const startThree = async () => { await msg({ type: 'start', task: '<img src=x onerror=alert(1)>', tag: 'Code', minutes: 45, breakMin: 5, cycles: 3 }); await wait(); };
const back = (min) => patchState({ endsAt: Date.now() + (45 - min) * 60000 });
await startThree(); await back(10); await msg({ type: 'finish' }); await msg({ type: 'startNext' }); await wait();
assert.equal((await get('state')).plan.index, 2);
await back(10); await msg({ type: 'endSession' }); await wait();
state = await get('state');
assert.equal(state.phase, 'idle'); assert.equal(state.plan, null);
assert.equal((await get('sessions')).length, 5);

await startThree(); await back(10); await msg({ type: 'finish' }); await wait();
await expire(30 * 60000);
state = await get('state');
assert.equal(state.waiting, true, 'computer was away at break end');
await msg({ type: 'endSession' }); await wait();
await startThree(); await back(10); await msg({ type: 'finish' }); await wait();
await expire(3 * 60 * 60000);
assert.equal((await get('state')).phase, 'idle', 'stale session closed');

await startThree();
const now = Date.now();
await patchState({ lastBeat: now - 30 * 60000, endsAt: now + 10 * 60000 }); await check();
state = await get('state');
assert.equal(state.phase, 'paused'); assert.equal(state.remainingMs, 40 * 60000, 'sleep not counted');
await msg({ type: 'endSession' }); await wait();

/* ---------- Deep Work Tasks link ---------- */
const APP = 'http://localhost:8765';
await msg({ type: 'settings', patch: { appUrl: 'ftp://nope' } });
assert.equal((await get('settings')).appUrl, 'http://localhost:8787', 'unusable address ignored');
await msg({ type: 'settings', patch: { appUrl: `${APP}/anything` } }); await wait();
assert.equal((await get('settings')).appUrl, APP);

const fakeApp = async (url) => {
  const page = await ctx.newPage();
  await page.addInitScript(() => {
    window.heard = [];
    window.addEventListener('message', (e) => e.data?.source === 'deep-cycle' && window.heard.push(e.data));
  });
  await page.goto(url);
  await wait();
  return page;
};
const say = async (page, type, data = {}) => { await page.evaluate((m) => window.postMessage(m, location.origin), { source: 'deep-work-tasks', type, ...data }); await wait(); };
const heard = (page, type) => page.evaluate((t) => window.heard.filter((m) => m.type === t), type);
const lastState = async (page) => (await heard(page, 'state')).at(-1)?.state;

const app = await fakeApp(`${APP}/#/today`);
assert.equal((await heard(app, 'ready')).length, 1, 'the configured app is greeted');

// Any other page gets no answer and can change nothing, even on the same host name.
for (const url of ['http://blocked.test:8765/x', 'http://notblocked.test:8765/']) {
  const stranger = await fakeApp(url);
  await say(stranger, 'hello');
  await say(stranger, 'focus', { taskId: 't', title: 'From a stranger', cycles: 1 });
  assert.equal(await stranger.evaluate(() => window.heard.length), 0);
  await stranger.close();
}
assert.equal((await get('state')).phase, 'idle');

// The app can ask for bridge operations only, never the extension's own commands.
const before = JSON.stringify(await get('settings'));
await say(app, 'settings', { patch: { blocklist: [] } });
await say(app, 'connect', { token: 'stolen', source: 'x' });
await say(app, 'remove', { id: (await get('sessions'))[0].id });
assert.equal(JSON.stringify(await get('settings')), before);
assert.equal((await get('sessions')).length > 0, true);

// History from before the link arrives once, then stays acknowledged.
await say(app, 'hello');
const sent = (await heard(app, 'sessions')).at(-1).sessions;
assert.equal(sent.length, (await get('sessions')).length);
await say(app, 'ack-sessions', { ack: sent.map((s) => [s.id, s.rev]) });
await app.evaluate(() => { window.heard = []; });
await say(app, 'hello');
assert.equal((await heard(app, 'sessions')).length, 0, 'nothing sent twice');

// Today's tasks show up in the popup.
await msg({ type: 'review', id: (await get('state')).reviewId }); // clear the last pending note
await say(app, 'today', { tasks: [{ id: 'task-9', title: 'Ship the bridge' }, { id: 'task-8', title: '<img src=x onerror=alert(1)>' }, { id: 7 }] });
await refresh();
assert.equal(await popup.locator('#planned button').count(), 2);
assert.equal(await popup.locator('#planned img').count(), 0);
assert.ok(await height() <= 600, 'setup with planned tasks fits');
await popup.click('#planned >> text=Ship the bridge');
assert.equal(await popup.inputValue('#task'), 'Ship the bridge');
await shot('planned');
await popup.press('#task', 'Enter'); await wait();
assert.equal((await get('state')).session.taskId, 'task-9', 'cycle tied to the picked task');
assert.equal((await lastState(app)).taskId, 'task-9', 'app told at once');
await say(app, 'focus', { taskId: 'task-2', title: 'Second', cycles: 1 });
assert.deepEqual((await heard(app, 'focus-result')).at(-1), { source: 'deep-cycle', type: 'focus-result', ok: false, error: 'A cycle is already running.' });

// Finishing the whole task is reported with the session.
await patchState({ endsAt: Date.now() + 10 * 60000 });
await msg({ type: 'finish' }); await wait();
await refresh();
assert.ok(await popup.isVisible('#task-done'));
await popup.check('#task-done');
await popup.fill('#note', 'Bridge shipped');
await popup.click('text=Save note'); await wait();
const logged = (await heard(app, 'sessions')).at(-1).sessions.at(-1);
assert.equal(logged.taskId, 'task-9'); assert.equal(logged.taskDone, true); assert.equal(logged.note, 'Bridge shipped');
assert.ok(logged.rev > 1);
await msg({ type: 'endSession' }); await wait();

// Focus started from the app, without changing your usual timer settings.
const usual = (await get('settings')).cycles;
await say(app, 'focus', { taskId: 'task-2', title: 'Second task', cycles: 4 });
assert.equal((await heard(app, 'focus-result')).at(-1).ok, true);
state = await get('state');
assert.equal(state.phase, 'focus'); assert.equal(state.session.taskId, 'task-2'); assert.equal(state.plan.total, 4);
assert.equal((await get('settings')).cycles, usual);
await msg({ type: 'endSession' }); await wait();

// Right-click capture: queued, handed to the open app tab, dropped once confirmed.
await sw.evaluate(() => chrome.contextMenus.onClicked.dispatch(
  { menuItemId: 'deep-work-inbox', pageUrl: 'https://example.com/a', linkUrl: 'https://example.com/read-me', selectionText: 'A good read' }, { title: 'Page' }));
await wait();
const queued = (await heard(app, 'captures')).at(-1).captures;
assert.deepEqual([queued[0].url, queued[0].title], ['https://example.com/read-me', 'A good read']);
await say(app, 'ack-captures', { ids: queued.map((c) => c.id) });
assert.deepEqual(await get('captures'), []);

// With no app tab open, a small window is opened to collect it; nothing is put in its address.
await app.close();
const opened = ctx.waitForEvent('page');
await sw.evaluate(() => chrome.contextMenus.onClicked.dispatch(
  { menuItemId: 'deep-work-inbox', pageUrl: 'https://example.com/private-page', selectionText: 'secret words' }, { title: 'Page' }));
const small = await opened;
await wait();
assert.equal(small.url(), `${APP}/#/capture`);
assert.equal((await get('captures')).length, 1, 'kept until the app confirms');
await small.close();
await sw.evaluate(() => chrome.storage.local.set({ captures: [] }));

/* ---------- dashboard ---------- */
const dash = await ctx.newPage();
await dash.goto(`${base}/dashboard.html#log`); await wait();
assert.equal(await dash.locator('#rows img').count(), 0, 'task text is never parsed as HTML');
await dash.goto(`${base}/dashboard.html#settings`); await wait();
assert.equal(await dash.inputValue('#token'), '', 'token not written into the page');
assert.ok((await msg({ type: 'connect', token: '', source: '00000000-0000-0000-0000-000000000000' })).ok, 'saved token reused');
if (shots) await dash.screenshot({ path: `${shots}/settings.png`, fullPage: true });
await dash.goto(`${base}/dashboard.html#sites`); await wait();
await dash.fill('#site', 'https://www.YouTube.com/'); await dash.press('#site', 'Enter'); await wait();
assert.ok((await get('settings')).blocklist.includes('youtube.com'));
await dash.goto(`${base}/dashboard.html#settings`); await wait();
await dash.fill('#appUrl', 'http://example.com'); await dash.click('#app button'); await wait();
assert.match(await dash.textContent('#app-status'), /https/, 'plain http refused outside your own network');
await dash.fill('#appUrl', ''); await dash.click('#app button'); await wait();
assert.equal((await get('settings')).appUrl, '');
assert.deepEqual(await sw.evaluate(async () => (await chrome.scripting.getRegisteredContentScripts()).map((c) => c.id)), [], 'link off');

assert.deepEqual(errors, []);
console.log('ALL PASSED');
await ctx.close(); server.close(); fs.rmSync(profile, { recursive: true, force: true });

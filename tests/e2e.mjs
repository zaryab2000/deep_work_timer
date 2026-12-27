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

assert.deepEqual(errors, []);
console.log('ALL PASSED');
await ctx.close(); server.close(); fs.rmSync(profile, { recursive: true, force: true });

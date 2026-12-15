const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const vm = require('node:vm');
const { webcrypto } = require('node:crypto');
const { resolveObjectURL } = require('node:buffer');
const H = require('../extension/history.js');
const manifest = require('../extension/manifest.json');
const source = name => readFileSync(join(__dirname, '../extension', name), 'utf8');

// Wednesday, local time. Every save (even after worker restart) has the same clock.
class FixedDate extends Date {
  constructor(...args) { super(...(args.length ? args : [FixedDate.now()])); }
  static now() { return new Date(2025, 2, 12, 12).getTime(); }
}

function channel(defaultSender = {}) {
  let receive;
  return {
    onMessage: { addListener(listener) { receive = listener; } },
    sendMessage(message, sender = defaultSender) {
      return new Promise((resolve, reject) => {
        const async = receive(structuredClone(message), sender, result => resolve(structuredClone(result)));
        if (!async) reject(new Error('No listener for ' + message.type));
      });
    },
  };
}

function extension() {
  const data = {};
  // Independent reads must return independent snapshots: shared objects mask lost updates.
  const local = {
    async get(keys) {
      return structuredClone(keys === null ? data : Object.fromEntries([keys].flat().map(key => [key, data[key]])));
    },
    async set(values) { Object.assign(data, structuredClone(values)); },
    async remove(keys) { for (const key of [keys].flat()) delete data[key]; },
  };
  const chrome = { storage: { local } };
  function restart() {
    const getURL = path => `chrome-extension://fixture/${path}`;
    chrome.runtime = channel({ url: getURL('popup.html') });
    chrome.runtime.getURL = getURL;
    const worker = vm.createContext({ chrome, Date: FixedDate, crypto: webcrypto, TextEncoder, URL });
    worker.importScripts = name => vm.runInContext(source(name), worker);
    vm.runInContext(source(manifest.background.service_worker), worker);
  }
  restart();
  return { chrome, data, local, restart, request: message => chrome.runtime.sendMessage(message) };
}

const sun = 'Sunday, March 9, 2025';
const sat = 'Saturday, March 22, 2025';
const row = (date, duration, times = '9:00 AM 10:00 AM') => `${date} ${times} ${duration} Edit Delete`;

function sheet(ext, id, title, rows, status = '', wages = [], period = 'March 9 – March 22') {
  const page = channel();
  const labels = Object.entries({ 'Hire Title': title }).map(([textContent, value]) => ({
    textContent, parentElement: { querySelector: () => ({ textContent: value }) },
  }));
  const document = {
    body: { innerText: status },
    querySelectorAll: selector => selector === 'label' ? labels : rows.map(innerText => ({ innerText })),
    querySelector(selector) {
      if (selector === '#pp-tab h3') return { textContent: period };
      if (selector === '#currHireTable') return {
        querySelectorAll: () => wages.map(([job, rate]) => ({
          querySelector: name => ({ textContent: name.startsWith('th') ? job : rate }),
        })),
      };
    },
  };
  const window = { location: { hostname: 'north.campus', search: `?tsID=${id}` } };
  const chrome = { runtime: { onMessage: page.onMessage, sendMessage: ext.request } };
  vm.runInNewContext(source('content.js'), { chrome, document, window, URLSearchParams, Date: FixedDate });
  return page.sendMessage({ type: wages.length ? 'GET_WAGE_DATA' : 'GET_TIMESHEET_DATA' });
}

// Small event/element surface to exercise the actual popup entry point in Node.
async function popup(ext, response) {
  const document = { activeElement: null };
  class Element {
    children = [];
    events = {};
    dataset = {};
    style = { setProperty(name, value) { this[name] = value; } };
    flags = new Set();
    classList = {
      add: key => this.flags.add(key), remove: key => this.flags.delete(key),
      toggle: (key, on) => on ? this.flags.add(key) : this.flags.delete(key),
    };
    constructor(text = '', value = '') { this.textContent = text; this.value = value; }
    set innerHTML(text) { this.html = text; this.children = []; }
    get innerHTML() { return this.html ?? this.textContent; }
    get firstElementChild() { return this.children[0]; }
    get lastElementChild() { return this.children.at(-1); }
    append(...items) { this.children.push(...items); }
    appendChild(item) { this.append(item); }
    add(option) { this.append(option); }
    replaceChildren(...items) {
      if (this.contains(document.activeElement)) document.activeElement = null;
      this.children = items;
    }
    contains(item) { return this.children.includes(item); }
    setAttribute(name, value) { this[name] = value; }
    removeAttribute(name) { delete this[name]; }
    addEventListener(name, callback) { this.events[name] = callback; }
    focus() { document.activeElement = this; }
    scrollIntoView() { this.scrolled = true; }
    querySelectorAll() { return []; }
  }
  const elements = new Map();
  const downloads = [];
  document.createElement = tag => {
    const element = new Element();
    if (tag === 'a') element.click = () => downloads.push({ name: element.download, file: resolveObjectURL(element.href) });
    return element;
  };
  document.getElementById = id => {
    if (!elements.has(id)) elements.set(id, new Element());
    return elements.get(id);
  };
  const tabs = {
    query: async () => [{ id: 1, url: 'tsx_stumanagetimesheet.aspx' }],
    sendMessage: async () => response,
  };
  const context = vm.createContext({
    chrome: { ...ext.chrome, tabs }, document, Option: Element, Date: FixedDate,
    window: { confirm: text => ext.confirm?.(text) ?? false },
    Blob, URL, TextEncoder, TextDecoder, setTimeout: callback => callback(),
  });
  vm.runInContext(source('history.js'), context);
  vm.runInContext(source('comparisons.js'), context);
  vm.runInContext(source('payday.js'), context);
  await vm.runInContext(source('popup.js'), context);
  return { get: document.getElementById, document, downloads };
}

test('weekly goal validates before writing and clears independently of history and the rolling cache', async () => {
  const ext = extension();
  const save = hours => ext.request({ type: 'SAVE_WEEKLY_GOAL', hours });
  await ext.request({ type: 'CONFIGURE_HISTORY', action: 'enable' });
  const response = await sheet(ext, 'a', 'Lab', [row(sun, '1 hr')]);
  await popup(ext, response);
  const before = structuredClone(ext.data);
  const backup = H.backupJSON(before);
  assert.equal((await save('168')).ok, true);
  for (const invalid of ['0', '-1', '168.05', '1.001', '1.01', '1e1', 'Infinity', NaN, null]) {
    assert.equal((await save(invalid)).ok, false);
  }
  assert.deepEqual(ext.data, { ...before, weeklyGoalMinutes: 10080 });
  assert.equal(H.backupJSON(ext.data), backup);
  await ext.request({ type: 'CONFIGURE_HISTORY', action: 'clear' });
  assert.equal(ext.data.weeklyGoalMinutes, 10080);
  ext.restart();
  const { get } = await popup(ext, null);
  assert.equal(get('weekly-goal').value, '168');
  assert.match(get('weekly-progress').textContent, /No saved hours/);
  get('weekly-goal').value = '';
  await get('goal-form').events.submit({ preventDefault() {} });
  assert.equal(get('weekly-progress').hidden, true);
  assert.equal(Object.hasOwn(ext.data, 'weeklyGoalMinutes'), false);
  assert.deepEqual(ext.data.timesheets, before.timesheets);
});

test('selected Sunday week shows only observed all-job progress across a year boundary', async () => {
  const ext = extension();
  await ext.request({ type: 'CONFIGURE_HISTORY', action: 'enable' });
  await popup(ext, await sheet(ext, 'a', 'Lab', [row('Sunday, December 29, 2024', '30 mins')]));
  const { get } = await popup(ext, await sheet(ext, 'b', 'Desk', [
    row('Saturday, January 4, 2025', '1 hr'), row('Sunday, January 5, 2025', '2 hrs'),
  ]));
  const progress = get('weekly-progress');
  assert.equal(progress.hidden, true);
  get('weekly-goal').value = '1.75';
  await get('goal-form').events.submit({ preventDefault() {} });
  assert.equal(ext.data.weeklyGoalMinutes, 105);
  assert.equal(progress.hidden, false);
  assert.match(progress.textContent, /2025-01-05.*2h observed .*1h 45m goal/);
  const jobs = get('job-scope');
  jobs.value = jobs.children.find(option => option.textContent.startsWith('Lab')).value;
  get('year-scope').value = '2024';
  jobs.events.change();
  assert.match(get('period-totals').textContent, /2024-12-29: 30m/);
  assert.match(progress.textContent, /All jobs.*Sun 2024-12-29.*1h 30m observed .*1h 45m goal/);
});

test('week navigation crosses heatmap pages and months without stealing button focus', async () => {
  const ext = extension();
  await ext.request({ type: 'CONFIGURE_HISTORY', action: 'enable' });
  await ext.request({ type: 'SAVE_WEEKLY_GOAL', hours: '5' });
  const wed = 'Wednesday, November 27, 2024';
  await popup(ext, await sheet(ext, 'a', 'Desk', [row(wed, '1 hr')]));
  const { get, document } = await popup(ext, await sheet(ext, 'b', 'Lab', [
    row('Wednesday, November 20, 2024', '1 hr'), row(wed, '30 mins'),
    row('Wednesday, December 4, 2024', '2 hrs'), row('Saturday, February 22, 2025', '1 hr'),
  ]));
  const jobs = get('job-scope');
  jobs.value = jobs.children.find(option => option.textContent.startsWith('Lab')).value;
  jobs.events.change();
  const grid = get('heatmap');
  const cell = key => grid.children.find(button => button.dataset.day === key);
  cell('2024-12-04').events.click();
  const previous = get('previous-week');
  previous.focus();
  previous.events.click({ detail: 0 });
  assert.equal(document.activeElement, previous);
  assert.equal(cell('2024-11-27')['aria-pressed'], 'true');
  assert.equal(get('newer-days').disabled, false);
  assert.equal(grid.lastElementChild.dataset.day, '2024-11-30');
  assert.match(get('day-detail').textContent, /Nov 27 .*Lab .*30m/);
  assert.equal(get('period-totals').textContent, 'Week of 2024-11-24: 30m · 2024-11: 1h 30m');
  assert.match(get('weekly-progress').textContent, /Sun 2024-11-24 .*1h 30m observed .*5h goal/);

  const day = cell('2024-11-27');
  day.focus();
  day.events.keydown({ key: 'ArrowDown', currentTarget: day, preventDefault() {} });
  assert.equal(document.activeElement, cell('2024-12-04'));
  assert.equal(document.activeElement['aria-pressed'], 'true');
  assert.equal(get('newer-days').disabled, true);
  assert.equal(get('period-totals').textContent, 'Week of 2024-12-01: 2h · 2024-12: 2h');
  assert.match(get('weekly-progress').textContent, /Sun 2024-12-01 .*2h observed/);
});

test('week controls reach partial filtered weeks and stop at both ends', async () => {
  const ext = extension();
  await ext.request({ type: 'CONFIGURE_HISTORY', action: 'enable' });
  const { get, document } = await popup(ext, await sheet(ext, 'a', 'Lab', [
    row('Sunday, December 29, 2024', '1 hr'), row('Wednesday, January 1, 2025', '30 mins'),
    row('Sunday, January 5, 2025', '2 hrs'),
  ]));
  get('year-scope').value = '2025';
  get('year-scope').events.change();
  const previous = get('previous-week');
  const next = get('next-week');
  previous.focus();
  previous.events.click();
  assert.equal(document.activeElement, previous);
  assert.equal(previous['aria-disabled'], 'true');
  assert.equal(next['aria-disabled'], 'false');
  previous.events.click();
  assert.match(get('day-detail').textContent, /Jan 1 /);
  assert.equal(get('period-totals').textContent, 'Week of 2024-12-29: 30m · 2025-01: 2h 30m');
  next.focus();
  next.events.click();
  assert.equal(document.activeElement, next);
  assert.equal(next['aria-disabled'], 'true');
  assert.equal(previous['aria-disabled'], 'false');
  assert.match(get('day-detail').textContent, /Jan 5 /);
});

test('popup backs up all years only on click; preview, cancel and separate confirmation work with capture off', async () => {
  const source = extension();
  await source.request({ type: 'CONFIGURE_HISTORY', action: 'enable' });
  const response = await sheet(source, 'a', 'Lab', [row(sun, '1 hr'), row('Tuesday, December 31, 2024', '30 mins')]);
  const from = await popup(source, response);
  from.get('year-scope').value = '2024';
  from.get('year-scope').events.change();
  assert.equal(from.downloads.length, 0);
  await from.get('backup-history').events.click();
  assert.equal(from.downloads.length, 1);
  const { file, name } = from.downloads[0];
  assert.equal(name, 'jobx-history.json');
  assert.equal(file.type, 'application/json');
  const dest = extension();
  const { get } = await popup(dest, null);
  const input = get('restore-file');
  const confirm = get('restore-confirm');
  input.files = [file];
  await input.events.change();
  assert.match(get('restore-status').textContent, /2024-12-31 – 2025-03-09.*Sheets: 1.*Distinct shifts: 2.*Days: 2/);
  assert.equal(confirm.disabled, false);
  assert.deepEqual(dest.data, {});
  get('restore-cancel').events.click();
  await confirm.events.click();
  assert.deepEqual(dest.data, {});
  input.files = [file];
  await input.events.change();
  await Promise.all([confirm.events.click(), confirm.events.click()]);
  assert.match(get('restore-status').textContent, /Sheets added: 1/);
  assert.equal(get('saved-total').textContent, '1h 30m');
  assert.equal(get('capture-toggle').checked, false);
  assert.deepEqual(Object.keys(dest.data), [H.PREFIX + 'north.campus|a']);
  assert.equal(get('backup-history').disabled, false);
});

test('file size is checked before reading; bad UTF-8, picker cancel and out-of-order reads invalidate confirmation', async () => {
  const ext = extension();
  const { get } = await popup(ext, null);
  const input = get('restore-file');
  const confirm = get('restore-confirm');
  const choose = file => { input.files = [file]; return input.events.change(); };
  const fixture = id => new Blob([JSON.stringify({ format: 'jobx-history', version: 1, snapshots: [{
    host: 'north.campus', tsId: id, hireId: '', jobTitle: 'Lab',
    shifts: [{ id: '9:00am|10:00am|1', dateKey: '2025-03-09', minutes: 60 }],
  }] })]);
  let reads = 0;
  for (const size of [0, H.MAX_BACKUP_BYTES + 1]) {
    await choose({ size, arrayBuffer() { reads++; } });
    assert.equal(confirm.disabled, true);
  }
  assert.equal(reads, 0);
  await choose(fixture('cancel'));
  input.events.cancel();
  await confirm.events.click();
  assert.deepEqual(ext.data, {});
  const bad = await fixture('bad').arrayBuffer();
  const bytes = new Uint8Array(bad);
  bytes[bytes.indexOf('L'.charCodeAt(0))] = 255;
  await choose(new Blob([bytes]));
  assert.equal(confirm.disabled, true);
  assert.equal(get('restore-status').flags.has('error'), true);
  const first = fixture('first');
  let finish;
  const delayed = () => choose({ size: first.size, arrayBuffer: () => new Promise(resolve => { finish = resolve; }) });
  const canceled = delayed();
  get('restore-cancel').events.click();
  finish(await first.arrayBuffer());
  await canceled;
  assert.equal(confirm.disabled, true);
  const stale = delayed();
  await choose(fixture('latest'));
  finish(await first.arrayBuffer());
  await stale;
  await confirm.events.click();
  assert.deepEqual(Object.keys(ext.data), [H.PREFIX + 'north.campus|latest']);
});

test('worker requires popup confirmation and revalidates untrusted text without disclosing parse input', async () => {
  const ext = extension();
  const { observation } = await sheet(ext, 'a', 'Lab', [row(sun, '1 hr')]);
  await H.configure(ext.local, 'enable');
  await H.capture(ext.local, observation);
  const text = H.backupJSON(ext.data);
  await H.configure(ext.local, 'clear');
  const before = structuredClone(ext.data);
  const message = { type: 'RESTORE_HISTORY', text, revision: H.previewRestore(ext.data, text).revision };
  assert.equal((await ext.request(message)).ok, false);
  message.confirmed = true;
  assert.equal((await ext.chrome.runtime.sendMessage(message, { tab: { id: 1 } })).ok, false);
  const invalid = await ext.request({ ...message, text: 'not-json-private-fixture' });
  assert.equal(invalid.ok, false);
  assert.doesNotMatch(invalid.error, /private-fixture/);
  assert.deepEqual(ext.data, before);
  assert.deepEqual(await ext.request(message), { ok: true, value: 1 });
  assert.deepEqual(ext.data.historySettings, before.historySettings);
  assert.deepEqual(ext.data.timesheets, before.timesheets);
});

test('legacy visible parser accepts loose times, rollover and long durations without recording a partial history snapshot', async () => {
  const ext = extension();
  const response = await sheet(ext, '10', 'Library', [
    row(sun, '1 hr 33 mins'), row(sun, '45 mins', '9 AM 9:45 AM'),
    row('Friday, February 29, 2025', '2 hrs'), row(sat, '25 hrs'),
    row(sat, '1 hr', '9:00 AM - 10:00 AM'), row(sun, '0 mins'), 'Summary 1 hr Edit',
  ]);
  assert.deepEqual(response.entries, [
    { dateKey: '2025-03-09', hours: 1 + 33 / 60 }, { dateKey: '2025-03-09', hours: 0.75 },
    { dateKey: '2025-03-01', hours: 2 }, { dateKey: '2025-03-22', hours: 25 },
  ]);
  assert.equal(response.byDay['2025-03-09'], 2.3);
  assert.equal(response.observation.complete, false);
  assert.equal(H.cleanObservation(response.observation), null);
  assert.deepEqual(ext.data.timesheets['10'].entries, response.entries);
});

test('concurrent classic saves and removal preserve every unrelated job and the legacy schema', async () => {
  const ext = extension();
  await sheet(ext, 'old', 'Old', [row(sun, '2 hrs')]);
  await Promise.all([
    sheet(ext, 'one', 'Library', [row(sun, '1 hr')]),
    ext.request({ type: 'REMOVE_TIMESHEET', tsId: 'old' }),
    sheet(ext, 'two', 'Lab', [row(sat, '30 mins')]),
    sheet(ext, '__proto__', 'Desk', [row(sun, '2 hrs')]),
  ]);
  assert.deepEqual(Object.keys(ext.data.timesheets).sort(), ['__proto__', 'one', 'two']);
  assert.equal(ext.data.timesheets.__proto__.jobTitle, 'Desk');
  assert.deepEqual(ext.data.timesheets.one, {
    tsId: 'one', jobTitle: 'Library', payPeriod: 'March 9 – March 22',
    lastUpdated: new FixedDate().toISOString(), entries: [{ dateKey: '2025-03-09', hours: 1 }],
    byDay: { '2025-03-09': 1 },
  });
  assert.equal(ext.data.timesheets.two.byDay['2025-03-22'], 0.5);
  assert.equal(ext.data.historySettings, undefined);
});

test('blank submitted current sheet falls back without importing cached entries; only past locked sheets expire', async () => {
  const ext = extension();
  const initial = await sheet(ext, 'a', 'Lab', [row(sun, '45 mins')]);
  const blank = await sheet(ext, 'a', '', [], 'Submitted');
  assert.deepEqual(blank.entries, initial.entries);
  assert.deepEqual(blank.window, initial.window);
  assert.equal(blank.jobTitle, 'Lab');
  assert.equal(blank.observation.shifts.length, 0);
  assert.equal(H.cleanObservation(blank.observation), null);
  const old = await sheet(ext, 'b', 'Desk', [row('Saturday, March 8, 2025', '30 mins')]);
  assert.deepEqual((await sheet(ext, 'b', '', [])).entries, old.entries);
  assert.deepEqual((await sheet(ext, 'b', '', [], 'Pending approval')).entries, []);
  assert.deepEqual(Object.keys(ext.data.timesheets), ['a']);
  await sheet(ext, 'c', 'Desk', [row('Saturday, March 8, 2025', '15 mins')]);
  await sheet(ext, 'd', 'Tutor', [row(sat, '10 mins')]);
  assert.deepEqual(Object.keys(ext.data.timesheets), ['a', 'd']);
});

test('combined Sunday–Saturday fortnight: same-day grouped shifts, both job bars, weekly subtotals and wages', async () => {
  const ext = extension();
  await Promise.all([
    sheet(ext, '', '', [], '', [[' LIBRARY  assistant ', '$20.00']]),
    sheet(ext, '', '', [], '', [['Desk', '15.00'], ['__proto__', '$12']]),
  ]);
  assert.equal(ext.data.wagesByJob.__proto__.hourlyWage, 12);
  await sheet(ext, 'b', 'Desk', [row(sun, '1 hr'), row(sat, '2 hrs'), row('Sunday, March 23, 2025', '8 hrs')]);
  const response = await sheet(ext, 'a', 'Library Assistant', [
    row(sun, '1 hr 30 mins'), row(sun, '30 mins', '2:00 PM 2:30 PM'), row(sat, '1 hr'),
  ]);
  assert.equal(response.window.startKey, '2025-03-09');
  assert.equal(response.window.days.length, 14);
  assert.equal(response.window.days.at(-1).key, '2025-03-22');
  const { get } = await popup(ext, response);
  const chart = get('chart').children;
  assert.equal(chart.length, 16);
  for (const index of [0, 14]) {
    assert.match(chart[index].innerHTML, />3h</);
    assert.equal(chart[index].innerHTML.match(/class="bar-seg"/g).length, 2);
  }
  assert.match(chart[7].innerHTML, />3h<.*\$55\.00/);
  assert.match(chart[15].innerHTML, />3h<.*\$50\.00/);
  assert.match(get('legend').innerHTML, /Library Assistant .*3h.*Desk .*3h/);
  assert.equal(get('summary').hidden, false);
  assert.equal(get('total-hours').textContent, '6h');
  assert.equal(get('worked-days').textContent, '2');
  assert.equal(get('daily-average').textContent, '3h');
  assert.equal(get('pay-total').textContent, '$105.00');
  assert.equal(get('pay-coverage').textContent, '');
  assert.equal(get('saved-total').textContent, 'No saved hours');
});

test('each weekly estimate covers only hours with rates, never zero for unpriced work', async () => {
  const ext = extension();
  await sheet(ext, '', '', [], '', [['Desk', '$18']]);
  await sheet(ext, 'desk', 'Desk', [row(sun, '1 hr 15 mins')]);
  const lab = await sheet(ext, 'lab', 'Lab', [row(sun, '30 mins'), row(sat, '2 hrs')]);
  const { get } = await popup(ext, lab);
  assert.equal(get('total-hours').textContent, '3h 45m');
  assert.equal(get('pay-total').textContent, '$22.50');
  assert.equal(get('pay-coverage').textContent, 'for 1h 15m of 3h 45m');
  assert.match(get('chart').children[7].innerHTML, /est \$22\.50 for 1h 15m of 1h 45m/);
  assert.match(get('chart').children[15].innerHTML, /2h<.*rate missing/);
  assert.doesNotMatch(get('chart').children[15].innerHTML, /\$/);
  assert.match(get('legend').innerHTML, /Lab .*2h 30m.*rate missing.*Desk .*\$18\.00/);
  assert.match(get('status').textContent, /dashboard/);

  await sheet(ext, '', '', [], '', [['Lab', '$16']]);
  const synced = await popup(ext, lab);
  assert.equal(synced.get('pay-total').textContent, '$62.50');
  assert.match(synced.get('chart').children[7].innerHTML, /est \$30\.50$/);
  assert.match(synced.get('chart').children[15].innerHTML, /est \$32\.00$/);
  assert.doesNotMatch(synced.get('legend').innerHTML, /rate missing/);
  assert.doesNotMatch(synced.get('status').textContent, /dashboard/);
});

test('coverage counts minutes exactly and rounds money only after adding priced shifts', async () => {
  const ext = extension();
  await sheet(ext, '', '', [], '', [['Desk', '$17.55']]);
  await sheet(ext, 'a', 'Desk', [row(sun, '1 min')]);
  await sheet(ext, 'b', 'Desk', [row(sun, '1 min')]);
  const lab = await sheet(ext, 'c', 'Lab', [row(sat, '1 min')]);
  const { get } = await popup(ext, lab);
  assert.equal(get('pay-total').textContent, '$0.59');
  assert.equal(get('pay-coverage').textContent, 'for 2m of 3m');
  assert.match(get('chart').children[7].innerHTML, /est \$0\.59$/);
  assert.doesNotMatch(get('chart').children[15].innerHTML, /\$/);
});

test('empty weeks have no estimate and out-of-period wages do not affect coverage', async () => {
  const ext = extension();
  await sheet(ext, '', '', [], '', [['Desk', '$18']]);
  await sheet(ext, 'desk', 'Desk', [row('Sunday, March 23, 2025', '1 hr')]);
  const lab = await sheet(ext, 'lab', 'Lab', [row(sun, '20 mins')]);
  const { get } = await popup(ext, lab);
  assert.doesNotMatch(get('pay-total').textContent, /\$/);
  assert.match(get('chart').children[7].innerHTML, /rate missing/);
  assert.doesNotMatch(get('chart').children[15].innerHTML, /rate missing|\$/);
  assert.match(get('status').textContent, /dashboard/);
});

test('dashboard refresh clears unreadable rates, preserves absent titles, and counts explicit zero as known', async () => {
  const ext = extension();
  await sheet(ext, '', '', [], '', [['Desk', '$21'], ['Lab', '$16'], ['Tutor', '$18']]);
  await sheet(ext, 'desk', 'Desk', [row(sun, '1 hr')]);
  const lab = await sheet(ext, 'lab', 'Lab', [row(sat, '2 hrs')]);
  for (const unreadable of ['', '—', 'Contact supervisor', '$12 or $14', '-$3.00', '0 or more', '$00.001']) {
    const refresh = await sheet(ext, '', '', [], '', [['Desk', '$21'], ['Lab', unreadable]]);
    assert.equal(refresh.count, 1);
    assert.equal(refresh.unavailable, 1);
    assert.equal(ext.data.wagesByJob.lab.hourlyWage, null);
    assert.equal(ext.data.wagesByJob.tutor.hourlyWage, 18);
    const { get } = await popup(ext, lab);
    assert.equal(get('pay-total').textContent, '$21.00');
    assert.equal(get('pay-coverage').textContent, 'for 1h of 3h');
    assert.match(get('chart').children[15].innerHTML, /rate missing/);
  }
  const zero = await sheet(ext, '', '', [], '', [['Lab', '$0.00']]);
  assert.equal(zero.count, 1);
  assert.equal(zero.unavailable, 0);
  assert.equal(ext.data.wagesByJob.lab.hourlyWage, 0);
  const { get } = await popup(ext, lab);
  assert.equal(get('pay-total').textContent, '$21.00');
  assert.match(get('chart').children[15].innerHTML, /est \$0\.00$/);
  assert.match(get('legend').innerHTML, /Lab .*@ \$0\.00\/h/);
  assert.doesNotMatch(get('status').textContent, /dashboard/);
});

test('one dashboard refresh never guesses when normalized titles have different or unknown rates', async () => {
  const ext = extension();
  const open = wages => sheet(ext, '', '', [], '', wages);
  await open([['Help Desk', '$23']]);
  const response = await sheet(ext, 'desk', 'Help Desk', [row(sun, '1 hr')]);
  const one = [' HELP desk ', '$17.50/hr'];
  const two = ['Help  Desk', '$22'];
  const unknown = ['Help Desk', '\u00a0'];
  for (const rows of [[one, two], [two, one], [one, unknown], [unknown, one], [one, unknown, one]]) {
    const result = await open(rows);
    assert.equal(result.count, 0);
    assert.equal(result.unavailable, 1);
    assert.equal(ext.data.wagesByJob['help desk'].hourlyWage, null);
    assert.match((await popup(ext, response)).get('pay-total').textContent, /^Rate missing$/);
  }
  const consistent = await open([one, ['help desk', '$17.50']]);
  assert.equal(consistent.count, 1);
  assert.equal(consistent.unavailable, 0);
  assert.equal((await popup(ext, response)).get('pay-total').textContent, '$17.50');
});

test('week-two popup keeps the first week of the displayed fortnight and excludes the next period', async () => {
  const ext = extension();
  const period = 'March 2 – March 15';
  await sheet(ext, 'future', 'Tutor', [row('Sunday, March 16, 2025', '6 hrs')], '', [], 'March 16 – March 29');
  await sheet(ext, 'old', 'Tutor', [row('Saturday, March 1, 2025', '5 hrs')], '', [], 'February 16 – March 1');
  await sheet(ext, 'first', 'Lab', [row('Saturday, March 8, 2025', '2 hrs')], '', [], period);
  assert.equal(ext.data.timesheets.old, undefined);
  const current = await sheet(ext, 'second', 'Desk', [row(sun, '1 hr')], '', [], period);
  const { get } = await popup(ext, current);
  assert.equal(get('total-hours').textContent, '3h');
  assert.match(get('chart').children[7].innerHTML, />2h</);
  assert.match(get('chart').children[15].innerHTML, />1h</);
  assert.doesNotMatch(get('legend').innerHTML, /Tutor/);
  assert.equal(current.window.startKey, '2025-03-02');
  assert.equal(current.window.days.at(-1).key, '2025-03-15');
  const blank = await sheet(ext, 'second', 'Desk', [], '', [], '');
  assert.deepEqual(blank.window, current.window);
  const submitted = await sheet(ext, 'first', 'Lab', [], 'Submitted', [], period);
  const submittedPopup = await popup(ext, submitted);
  assert.equal(submitted.observation.shifts.length, 0);
  const reopened = await sheet(ext, 'second', 'Desk', [row(sun, '1 hr')], '', [], period);
  assert.equal((await popup(ext, reopened)).get('total-hours').textContent, '3h');
  assert.equal(submittedPopup.get('total-hours').textContent, '3h');
  const otherProfile = await sheet(extension(), 'first', 'Lab', [], 'Submitted', [], period);
  assert.deepEqual(otherProfile.entries, []);
  assert.equal(ext.data.historySettings, undefined);
});

test('only a matching, confirmed current fortnight extends first-week cache retention', async () => {
  const ext = extension();
  const current = 'March 2 – March 15';
  const old = 'February 23 – March 8';
  for (const [saved, opened] of [[old, old], ['', ''], [current, ''], [old, current], [current, old]]) {
    await sheet(ext, 'first', 'Lab', [row('Saturday, March 8, 2025', '2 hrs')], '', [], saved);
    const locked = await sheet(ext, 'first', 'Lab', [], 'Locked', [], opened);
    assert.deepEqual(locked.entries, []);
    assert.equal(ext.data.timesheets.first, undefined);
  }
  await sheet(ext, 'prior', 'Tutor', [row('Saturday, March 8, 2025', '4 hrs')], '', [], old);
  const desk = await sheet(ext, 'second', 'Desk', [row(sun, '1 hr')], '', [], current);
  assert.equal(ext.data.timesheets.prior, undefined);
  assert.equal((await popup(ext, desk)).get('total-hours').textContent, '1h');
});

test('pay-period bounds use local calendar days and ignore unrelated or incomplete headings', async () => {
  const ext = extension();
  const rows = [row('Wednesday, January 7, 2026', '45 mins')];
  const open = period => sheet(ext, 'one', 'Lab', rows, '', [], period);
  const current = await open('December 28, 2025 – January 10, 2026');
  assert.equal(current.window.startKey, '2025-12-28');
  assert.equal(current.window.days.at(-1).key, '2026-01-10');
  assert.ok(current.window.days.every(day => day.date === day.key));
  for (const label of ['', 'December 28 – January 9', 'December 28, 2024 – January 10, 2025', 'March 2 – March 15']) {
    assert.equal((await open(label)).window.startKey, '2026-01-04');
  }
});

test('three twenty-minute jobs make a full hour without rounding each bar first', async () => {
  const ext = extension();
  await sheet(ext, 'a', 'A', [row(sun, '20 mins')]);
  await sheet(ext, 'b', 'B', [row(sun, '20 mins')]);
  const response = await sheet(ext, 'c', 'C', [row(sun, '20 mins')]);
  const { get } = await popup(ext, response);
  assert.equal(get('total-hours').textContent, '1h');
  assert.match(get('chart').firstElementChild.innerHTML, />1h</);
});

test('same-clock edits across worker restarts win deterministically; identical formatted shifts deduplicate', async () => {
  const ext = extension();
  const { generation } = (await ext.request({ type: 'CONFIGURE_HISTORY', action: 'enable' })).value;
  const capture = async (id, duration, times) => {
    const { observation } = await sheet(ext, id, 'Lab', [row(sun, duration, times)]);
    return ext.request({ type: 'CAPTURE_HISTORY', observation, generation });
  };
  await capture('z', '1 hr', '09:00 AM 10:00 AM');
  ext.restart();
  await capture('a', '45 mins', '9:00am 10:00am');
  const current = () => H.summarize(ext.data, ext.data.historySettings.epoch).days.get('2025-03-09');
  assert.equal(current().minutes, 45);
  await Promise.all([capture('a', '40 mins'), capture('a', '35 mins')]);
  assert.equal(current().minutes, 35);
  await ext.request({ type: 'CONFIGURE_HISTORY', action: 'clear' });
  assert.equal((await capture('a', '30 mins')).value, false);
  assert.equal(current(), undefined);
});

test('day activation retains keyboard focus; changing year scopes grid and details but not all-time hours', async () => {
  const ext = extension();
  await ext.request({ type: 'CONFIGURE_HISTORY', action: 'enable' });
  const response = await sheet(ext, 'a', 'Lab', [row(sun, '1 hr'), row('Tuesday, December 31, 2024', '30 mins')]);
  const { get, document } = await popup(ext, response);
  const grid = get('heatmap');
  assert.equal(grid.children.length, 84);
  const button = grid.children.find(cell => cell.dataset.day === '2025-03-09');
  button.focus();
  button.events.click();
  assert.equal(document.activeElement, button);
  assert.equal(button['aria-pressed'], 'true');
  assert.match(get('day-detail').textContent, /Lab .*1h/);
  const blank = grid.children[1];
  blank.events.click();
  assert.match(get('day-detail').textContent, /No saved hours/);
  assert.equal(button['aria-pressed'], 'false');
  get('year-scope').value = '2024';
  get('year-scope').events.change();
  assert.equal(get('saved-total').textContent, '1h 30m');
  assert.match(get('history-summary').textContent, /2024: 30m/);
  assert.equal(get('work-days').textContent, 1);
  assert.match(get('period-totals').textContent, /2024-12: 30m/);
  assert.equal(grid.lastElementChild.dataset.day, '2024-12-31');
});

test('a history storage failure remains visible alongside successful pay-period parsing', async () => {
  const ext = extension();
  await ext.request({ type: 'CONFIGURE_HISTORY', action: 'enable' });
  const response = await sheet(ext, 'a', 'Lab', [row(sun, '1 hr')]);
  ext.local.set = async () => { throw new Error('storage full'); };
  const { get } = await popup(ext, response);
  assert.match(get('history-status').textContent, /could not be saved: storage full/);
  assert.equal(get('summary').hidden, false);
  assert.equal(get('total-hours').textContent, '1h');
});

test('history options download the weekly summary for the active filters, without changing storage', async () => {
  const ext = extension();
  await ext.request({ type: 'CONFIGURE_HISTORY', action: 'enable' });
  await popup(ext, await sheet(ext, 'a', 'Lab', [row('Sunday, December 29, 2024', '30 mins')]));
  const { get, downloads } = await popup(ext, await sheet(ext, 'b', 'Desk', [
    row('Saturday, January 4, 2025', '1 hr'), row('Sunday, January 5, 2025', '2 hrs'),
  ]));
  const before = structuredClone(ext.data);
  const jobs = get('job-scope');
  const year = get('year-scope');
  const button = get('export-history-weeks');
  jobs.value = jobs.children.find(option => option.textContent.startsWith('Desk')).value;
  year.value = '2025';
  jobs.events.change();
  assert.equal(button.disabled, false);
  button.events.click();
  assert.equal(downloads[0].name, 'jobx-saved-weeks-2025.csv');
  assert.equal(await downloads[0].file.text(), [
    'Week starting Sunday,Observed days,Minutes',
    '"2024-12-29","1","60"', '"2025-01-05","1","120"', '',
  ].join('\r\n'));
  year.value = '2024';
  year.events.change();
  assert.equal(button.disabled, true);
  button.events.click();
  assert.equal(downloads.length, 1);
  assert.deepEqual(ext.data, before);
});

const realSheet = 'https://north.studentemployment.ngwebsolutions.com/tsx_stuManageTimesheet.aspx?tsID=87';

function visitedSheet(ext, {
  url = realSheet, rows = [row(sun, '1 hr')], title = 'Lab', hasPeriod = true,
  visibility = 'visible', sender = {},
} = {}) {
  const location = new URL(url);
  const page = channel();
  const events = new Map();
  const messages = [];
  let parsing = 0;
  const document = {
    visibilityState: visibility,
    addEventListener: (name, callback) => events.set(name, callback),
    removeEventListener: name => events.delete(name),
    querySelector: selector => selector === '#pp-tab h3' && hasPeriod ? { textContent: 'March 9 – March 22' } : null,
    querySelectorAll(selector) {
      if (selector === 'label') return [{
        textContent: 'Hire Title',
        parentElement: { querySelector: () => ({ textContent: title }) },
      }];
      parsing++;
      return rows.map(innerText => ({ innerText }));
    },
  };
  const chrome = { runtime: { onMessage: page.onMessage, sendMessage(message) {
    messages.push(message.type);
    return ext.chrome.runtime.sendMessage(message, {
      url, frameId: 0, tab: { id: 1 }, documentLifecycle: 'active', ...sender,
    });
  } } };
  vm.runInNewContext(source('content.js'), { chrome, document, window: { location }, URLSearchParams, Date: FixedDate });
  return {
    messages,
    parses: () => parsing,
    setVisible() { document.visibilityState = 'visible'; events.get('visibilitychange')?.(); },
    flush: () => new Promise(resolve => setImmediate(resolve)),
  };
}

test('visit capture is separately opt-in; hidden visits wait, then save once without the rolling cache', async () => {
  const ext = extension();
  const set = action => ext.request({ type: 'CONFIGURE_HISTORY', action });
  assert.equal((await set('enable-automatic')).ok, false);
  await set('enable');
  const off = visitedSheet(ext);
  await off.flush();
  assert.deepEqual(off.messages, ['GET_AUTOMATIC_CAPTURE']);
  assert.equal(off.parses(), 0);
  assert.equal(H.summarize(ext.data, ext.data.historySettings.epoch).days.size, 0);
  await set('enable-automatic');
  const visit = visitedSheet(ext, { visibility: 'hidden' });
  await visit.flush();
  assert.deepEqual(visit.messages, []);
  visit.setVisible();
  await visit.flush();
  visit.setVisible();
  assert.deepEqual(visit.messages, ['GET_AUTOMATIC_CAPTURE', 'CAPTURE_VISITED_TIMESHEET']);
  assert.equal(visit.parses(), 1);
  assert.equal(H.summarize(ext.data, ext.data.historySettings.epoch).days.get('2025-03-09').minutes, 60);
  assert.equal(ext.data.timesheets, undefined);
  assert.equal(ext.data.wagesByJob, undefined);

  const before = structuredClone(ext.data);
  await visitedSheet(ext).flush();
  assert.deepEqual(ext.data, before, 'an exact revisit does not rewrite its timestamp');
  const edited = visitedSheet(ext, { rows: [row(sun, '2 hrs', '9:00 AM 11:00 AM')] });
  await edited.flush();
  assert.equal(H.summarize(ext.data, ext.data.historySettings.epoch).days.get('2025-03-09').minutes, 120);

  await set('disable-automatic');
  assert.equal(ext.data.historySettings.enabled, true);
  assert.equal(ext.data.historySettings.automatic, false);
  assert.equal(H.summarize(ext.data, ext.data.historySettings.epoch).days.size, 1);
  const manual = await sheet(ext, 'manual', 'Desk', [row(sat, '1 hr')]);
  await popup(ext, manual);
  assert.equal(H.summarize(ext.data, ext.data.historySettings.epoch).days.get('2025-03-22').minutes, 60);
  await set('enable-automatic');
  await set('disable');
  await set('enable');
  assert.equal(ext.data.historySettings.automatic, false);
});

test('automatic capture avoids dashboards, partial rows and wrong documents, and rejects stale or mismatched submissions', async () => {
  const ext = extension();
  const config = action => ext.request({ type: 'CONFIGURE_HISTORY', action });
  await config('enable');
  await config('enable-automatic');
  await visitedSheet(ext).flush();
  const before = structuredClone(ext.data);
  const dashboard = visitedSheet(ext, { url: realSheet.replace('tsx_stuManageTimesheet.aspx', 'jobx_userdashboard.aspx') });
  const absent = visitedSheet(ext, { hasPeriod: false });
  const partial = visitedSheet(ext, { rows: [row(sun, '2 hrs'), `${sun} bad row Edit Delete`] });
  const blank = visitedSheet(ext, { rows: [] });
  const impostor = visitedSheet(ext, { url: realSheet.replace('.com/', '.com.example/') });
  const duplicateTs = visitedSheet(ext, { url: realSheet + '&TSID=88' });
  const frame = visitedSheet(ext, { sender: { frameId: 1 } });
  const discarded = visitedSheet(ext, { sender: { documentLifecycle: 'prerender' } });
  await partial.flush();
  assert.deepEqual(dashboard.messages, []);
  assert.equal(absent.parses(), 0);
  assert.deepEqual(partial.messages, ['GET_AUTOMATIC_CAPTURE']);
  assert.deepEqual(blank.messages, ['GET_AUTOMATIC_CAPTURE']);
  for (const rejected of [impostor, duplicateTs, frame, discarded]) assert.equal(rejected.parses(), 0);
  assert.deepEqual(ext.data, before);

  const sender = { url: realSheet, frameId: 0, tab: { id: 1 } };
  const send = message => ext.chrome.runtime.sendMessage(message, sender);
  const generation = ext.data.historySettings.generation;
  const observation = { host: new URL(realSheet).hostname, tsId: '87', jobTitle: 'Lab', complete: true,
    shifts: [{ id: 'fresh-shift', dateKey: '2025-03-15', minutes: 90 }] };
  const automatic = { type: 'CAPTURE_VISITED_TIMESHEET', observation, generation };
  assert.equal((await send({ ...automatic, observation: { ...observation, tsId: '88' } })).value, false);
  assert.equal((await send({ ...automatic, observation: { ...observation, host: 'other.studentemployment.ngwebsolutions.com' } })).value, false);
  assert.equal((await send({ ...automatic, type: 'CAPTURE_HISTORY' })).ok, false);
  assert.equal((await send({ type: 'CONFIGURE_HISTORY', action: 'clear' })).ok, false);
  assert.deepEqual(ext.data, before);
  await config('clear');
  assert.equal(ext.data.historySettings.automatic, true);
  assert.equal((await send(automatic)).value, false, 'pre-clear request cannot restore deleted history');
  assert.equal(H.summarize(ext.data, ext.data.historySettings.epoch).days.size, 0);
  await config('disable-automatic');
  assert.equal((await send({ ...automatic, generation: ext.data.historySettings.generation })).value, false);
});

test('popup exposes automatic capture only as a separate, subordinate opt-in', async () => {
  const ext = extension();
  const status = await popup(ext, undefined);
  const auto = status.get('automatic-capture');
  assert.equal(auto.disabled, true);
  assert.equal(auto.checked, false);
  const manual = status.get('capture-toggle');
  manual.checked = true;
  await manual.events.change();
  assert.equal(auto.disabled, false);
  assert.equal(auto.checked, false);
  auto.checked = true;
  await auto.events.change();
  assert.equal(ext.data.historySettings.automatic, true);
  manual.checked = false;
  await manual.events.change();
  assert.equal(auto.disabled, true);
  assert.equal(auto.checked, false);
  assert.equal(ext.data.historySettings.automatic, false);
});

test('manual and automatic captures cannot add a snapshot that strict backup recovery would reject', async () => {
  const ext = extension();
  await ext.request({ type: 'CONFIGURE_HISTORY', action: 'enable' });
  await ext.request({ type: 'CONFIGURE_HISTORY', action: 'enable-automatic' });
  const badTitle = 'J'.repeat(513);
  const visit = visitedSheet(ext, { title: badTitle });
  await visit.flush();
  assert.deepEqual(visit.messages, ['GET_AUTOMATIC_CAPTURE', 'CAPTURE_VISITED_TIMESHEET']);
  const manual = await sheet(ext, 'bad|id', badTitle, [row(sun, '1 hr')]);
  assert.equal(manual.entries.length, 1, 'classic visible parser is unaffected');
  assert.ok(ext.data.timesheets['bad|id']);
  await popup(ext, manual);
  assert.equal(H.summarize(ext.data, ext.data[H.SETTINGS].epoch).sheetCount, 0);

  const valid = visitedSheet(ext);
  await valid.flush();
  const text = H.backupJSON(ext.data);
  assert.equal(H.previewRestore({}, text).adding, 1);
});

test('history coverage reports all local sheets without implying continuous or lifetime data', async () => {
  const ext = extension();
  const fixture = id => ({
    host: 'north.campus', tsId: String(id), jobTitle: 'Lab', hireId: '',
    shifts: [{ id: '2025-03-09|9:00am|10:00am|1', dateKey: '2025-03-09', minutes: 60 }],
  });
  const text = JSON.stringify({ format: 'jobx-history', version: 1,
    snapshots: Array.from({ length: H.MAX_OBSERVATIONS }, (_, id) => fixture(id)) });
  const add = type => ext.request(type);
  const { revision } = H.previewRestore(ext.data, text);
  await add({ type: 'RESTORE_HISTORY', text, revision, confirmed: true });
  const full = await popup(ext, undefined);
  assert.match(full.get('coverage').textContent, /160 of 160 sheets saved locally across all jobs/);
  assert.equal(full.get('retention-warning').hidden, false);
  assert.match(full.get('retention-warning').textContent, /History is full.*Back up/);
  const config = (await add({ type: 'CONFIGURE_HISTORY', action: 'enable' })).value;
  await add({ type: 'CAPTURE_HISTORY', generation: config.generation,
    observation: { ...fixture('new'), complete: true } });
  const trimmed = await popup(ext, undefined);
  assert.equal(trimmed.get('retention-warning').hidden, false);
  assert.match(trimmed.get('retention-warning').textContent, /Older sheets have been dropped/);
  await add({ type: 'CONFIGURE_HISTORY', action: 'clear' });
  const cleared = await popup(ext, undefined);
  assert.match(cleared.get('coverage').textContent, /0 of 160 sheets/);
  assert.equal(cleared.get('retention-warning').hidden, true);
});

test('release acceptance: automatic capture starts off and restore previews a conflict without changing capture or local rows', async () => {
  const ext = extension();
  const current = await popup(ext, null);
  assert.equal(current.get('capture-toggle').checked, false);
  assert.equal(current.get('automatic-capture').checked, false);
  assert.equal(current.get('automatic-capture').disabled, true);

  const initialVisit = visitedSheet(ext);
  await initialVisit.flush();
  assert.deepEqual(initialVisit.messages, ['GET_AUTOMATIC_CAPTURE']);
  assert.equal(initialVisit.parses(), 0);
  assert.deepEqual(ext.data, {});

  await ext.request({ type: 'CONFIGURE_HISTORY', action: 'enable' });
  await popup(ext, await sheet(ext, 'fixture-local', 'Synthetic Desk', [row(sun, '1 hr')]));
  await ext.request({ type: 'CONFIGURE_HISTORY', action: 'disable' });
  ext.restart();

  const restored = await popup(ext, null);
  const get = restored.get;
  const localKey = H.PREFIX + 'north.campus|fixture-local';
  const before = structuredClone(ext.data);
  const fileInput = get('restore-file');
  const confirm = get('restore-confirm');
  const backup = (tsId, minutes, day) => ({
    host: 'north.campus', tsId, hireId: '', jobTitle: 'Synthetic Desk',
    shifts: [{ id: `${day}|9:00am|10:00am|1`, dateKey: day, minutes }],
  });
  const file = new Blob([JSON.stringify({
    format: 'jobx-history', version: 1,
    snapshots: [backup('fixture-local', 15, '2025-03-09'), backup('fixture-new', 120, '2025-03-10')],
  })], { type: 'application/json' });
  const choose = async () => {
    fileInput.files = [file];
    await fileInput.events.change();
  };

  await choose();
  assert.match(get('restore-status').textContent, /Sheets to add: 1 · Local matches kept: 1/);
  assert.equal(confirm.disabled, false);
  assert.deepEqual(ext.data, before, 'preview is read-only');
  await get('restore-cancel').events.click();
  assert.equal(confirm.disabled, true);
  assert.deepEqual(ext.data, before, 'cancel is read-only');

  await choose();
  await confirm.events.click();
  assert.match(get('restore-status').textContent, /Sheets added: 1/);
  assert.deepEqual(ext.data[localKey], before[localKey], 'local conflict wins');
  assert.deepEqual(ext.data.historySettings, before.historySettings);
  assert.equal(get('capture-toggle').checked, false);
  assert.equal(get('automatic-capture').checked, false);
  assert.equal(get('saved-total').textContent, '3h');
  await choose();
  assert.match(get('restore-status').textContent, /Sheets to add: 0 · Local matches kept: 2/);
  assert.equal(confirm.disabled, true, 'repeat restore is a no-op');
});

async function payday(ext) {
  const { get, downloads } = await popup(ext, null);
  get('payday-tab').events.click();
  await new Promise(resolve => setImmediate(resolve));
  const field = name => get('payday-' + name);
  const select = (name, value) => {
    field(name).value = value;
    field(name).events.change();
  };
  const enter = (input, value) => {
    input.value = value;
    input.events.input();
  };
  const check = (input, checked = true) => {
    input.checked = checked;
    input.events.change();
  };
  return { get, field, downloads, select, enter, check };
}

test('Payday uses saved shifts across New Year, resets on period or job change and rounds the whole period once', async () => {
  const ext = extension();
  await ext.request({ type: 'CONFIGURE_HISTORY', action: 'enable' });
  const day = 'Sunday, December 29, 2024';
  await popup(ext, await sheet(ext, 'desk', 'Desk', [
    row('Saturday, December 28, 2024', '1 hr'), row(day, '1 min'), row('Saturday, January 11, 2025', '1 min'),
    row('Sunday, January 12, 2025', '15 mins'),
  ]));
  await popup(ext, await sheet(ext, 'second', 'Desk', [row(day, '1 min')]));
  await popup(ext, await sheet(ext, 'lab', 'Lab', [row('Wednesday, January 1, 2025', '30 mins')]));
  await sheet(ext, 'rates', '', [], '', [['Desk', '$10.00'], ['Lab', '$12.13']]);
  const before = structuredClone(ext.data);
  const { field, get, select, check } = await payday(ext);
  assert.equal(field('check').hidden, true);
  assert.match(field('period').children.find(item => item.value === '2024-12-29').textContent, /2024.*2025/);
  select('period', '2024-12-29');
  check(field('reviewed'));
  assert.equal(field('estimate').textContent, 'Estimated gross $6.40 · 32m');
  assert.equal(field('rows').children.length, 2);
  select('job', field('job').children.find(item => item.textContent.includes('Desk')).value);
  assert.equal(field('reviewed').checked, false);
  check(field('reviewed'));
  assert.equal(field('estimate').textContent, 'Estimated gross $0.33 · 2m');
  select('period', '2025-01-12');
  assert.equal(field('estimate').textContent, 'Estimated gross $2.50 · 15m');
  get('history-tab').events.click();
  assert.equal(field('check').hidden, true);
  assert.deepEqual(ext.data, before);
});

test('Payday lists unpriced shifts, rejects invalid rates and exports only shift details', async () => {
  const ext = extension();
  const empty = await payday(ext);
  assert.match(empty.field('notice').textContent, /Save a timesheet/);
  await ext.request({ type: 'CONFIGURE_HISTORY', action: 'enable' });
  await popup(ext, await sheet(ext, 'desk', 'Desk', [row(sun, '1 hr')]));
  await popup(ext, await sheet(ext, 'lab', '=Lab', [row(sat, '30 mins'), row(sat, '30 mins')]));
  await sheet(ext, 'rates', '', [], '', [['Desk', '$16.50']]);
  const before = structuredClone(ext.data);
  const { field, select, enter, check, downloads } = await payday(ext);
  select('period', '2025-03-09');
  check(field('reviewed'));
  assert.match(field('estimate').textContent, /^1h without a rate · est \$16.50 for 1h$/);
  const group = field('rows').children.find(item => item.children[0].textContent.includes('=Lab'));
  const rate = group.children[0].children[0];
  const details = group.children[1];
  assert.equal(details.open, true);
  assert.equal(details.children[1].children.length, 2);
  assert.match(details.children[1].children[0].children[0].children[1], /2025-03-22 .*9:00am–10:00am .*30m .*Sheet lab/);
  for (const value of ['', '-1', '0.000', '1e2', '1000000']) {
    enter(rate, value);
    assert.equal(rate['aria-invalid'], 'true');
    assert.match(field('estimate').textContent, /^1h without a rate/);
  }
  enter(rate, '0.00');
  assert.equal(field('estimate').textContent, 'Estimated gross $16.50 · 2h');
  enter(rate, '17.25');
  assert.equal(field('estimate').textContent, 'Estimated gross $33.75 · 2h');
  field('export').events.click();
  assert.equal(downloads.length, 1);
  const csv = await downloads[0].file.text();
  assert.equal(csv.trim().split('\r\n').length, 4);
  assert.match(csv, /"'=Lab","9:00am","10:00am","30","17.25"/);
  assert.doesNotMatch(csv, /33\.75|north\.campus/);
  assert.deepEqual(ext.data, before);
});

test('Payday does not infer rates between same-title hires, even if just one job is selected', async () => {
  const ext = extension();
  await ext.request({ type: 'CONFIGURE_HISTORY', action: 'enable' });
  const a = await sheet(ext, 'a', 'Desk', [row(sun, '1 hr')]);
  a.observation.hireId = 'A';
  await popup(ext, a);
  const b = await sheet(ext, 'b', 'DESK', [row(sun, '1 hr')]);
  b.observation.hireId = 'B';
  await popup(ext, b);
  await sheet(ext, 'rates', '', [], '', [['Desk', '$16.50']]);
  const { field, select, check } = await payday(ext);
  select('period', '2025-03-09');
  assert.equal(field('review').hidden, false);
  check(field('reviewed'));
  assert.equal(field('estimate').textContent, '2h without a rate');
  select('job', field('job').children[1].value);
  assert.equal(field('estimate').textContent, '1h without a rate');
});

test('Payday exports only reviewed rows, can swap copies and never alters saved shifts', async () => {
  const ext = extension();
  await ext.request({ type: 'CONFIGURE_HISTORY', action: 'enable' });
  await popup(ext, await sheet(ext, 'original', 'Desk', [row(sun, '1 hr')]));
  await popup(ext, await sheet(ext, 'correction', 'Desk', [row(sun, '45 mins')]));
  await popup(ext, await sheet(ext, 'moved', 'Desk', [row(sun, '1 hr', '9:15 AM 10:15 AM')]));
  await sheet(ext, 'rates', '', [], '', [['Desk', '$15.00']]);
  const before = structuredClone(ext.data);
  const { field, select, check, downloads } = await payday(ext);
  select('period', '2025-03-09');
  const details = field('rows').children[0].children[1];
  assert.equal(details.open, true);
  const [current, previous, changed] = details.children[1].children.map(item => item.children[0].children[0]);
  assert.match(current['aria-label'], /Desk .*2025-03-09 .*45m .*Sheet correction/);
  assert.match(previous['aria-label'], /Sheet original .*other copy/);
  assert.match(changed['aria-label'], /9:15am–10:15am .*Sheet moved/);
  assert.deepEqual([current.checked, previous.checked, changed.checked], [true, false, true]);
  assert.match(field('estimate').textContent, /^Review .*1h 45m/);
  assert.equal(field('export').disabled, true);
  field('export').events.click();
  assert.equal(downloads.length, 0);
  check(current, false);
  check(changed, false);
  assert.equal(field('reviewed').disabled, true);
  assert.equal(field('estimate').textContent, 'No shifts selected');
  check(previous);
  check(field('reviewed'));
  assert.equal(field('estimate').textContent, 'Estimated gross $15.00 · 1h');
  field('export').events.click();
  const csv = await downloads[0].file.text();
  assert.equal(csv.trim().split('\r\n').length, 2);
  assert.match(csv, /"Desk","9:00am","10:00am","60","15.00"/);
  assert.doesNotMatch(csv, /15\.08|original|correction|moved|9:15am/);
  check(changed);
  assert.equal(field('reviewed').checked, false);
  assert.equal(field('export').disabled, true);
  assert.match(field('estimate').textContent, /^Review/);
  select('period', '2025-03-09');
  assert.match(field('estimate').textContent, /1h 45m/);
  assert.deepEqual(ext.data, before);
});

const comparisonKey = 'paydayComparisonsV1';
const comparison = {
  start: '2025-03-09', end: '2025-03-22', minutes: 60, gross: 1575, estimate: 1500,
  oneJob: false, overlaps: false, trimmed: false,
};
const editComparison = (action, fields) => ({ type: 'EDIT_PAYDAY_COMPARISONS', confirmed: true, action, ...fields });

test('Payday has no stub inputs or comparison workflow, and old snapshots can only be deleted', async () => {
  assert.doesNotMatch(source('popup.html'), /payday-(gross|confirm|save"|result)|check-stub|id="reconcile"/);
  const ext = extension();
  const other = { ...comparison, gross: 1630 };
  ext.data[comparisonKey] = [comparison, other];
  const { get } = await popup(ext, null);
  assert.equal(get('payday-saved').hidden, false);
  const remove = get('payday-list').children[0].children[0];
  await remove.events.click();
  assert.deepEqual(ext.data[comparisonKey], [comparison, other]);
  assert.equal((await ext.request(editComparison('save', { row: { ...comparison, gross: 1675 } }))).ok, false);
  const del = editComparison('delete', { row: comparison });
  assert.equal((await ext.chrome.runtime.sendMessage(del, { url: 'https://example.test/' })).ok, false);
  assert.equal((await ext.request({ ...del, confirmed: false })).ok, false);
  assert.equal((await ext.request(editComparison('clear', { expected: [comparison] }))).ok, false);
  assert.deepEqual(ext.data[comparisonKey], [comparison, other]);
  ext.confirm = () => true;
  await remove.events.click();
  assert.deepEqual(ext.data[comparisonKey], [other]);
  await get('payday-clear').onclick();
  assert.equal(get('payday-saved').hidden, true);
  assert.equal(ext.data[comparisonKey], undefined);
});

test('Unreadable comparisons and storage failures do not silently destroy old snapshots', async () => {
  const ext = extension();
  ext.confirm = () => true;
  ext.data[comparisonKey] = [{ ...comparison, unknown: 'not readable' }];
  const { field } = await payday(ext);
  assert.match(field('count').textContent, /unreadable/);
  assert.equal(field('list').children.length, 0);
  const save = editComparison('save', { row: comparison });
  assert.equal((await ext.request(save)).ok, false);
  assert.equal(ext.data[comparisonKey][0].unknown, 'not readable');
  await field('clear').onclick();
  assert.equal(ext.data[comparisonKey], undefined);
  ext.data[comparisonKey] = [comparison];
  const remove = ext.local.remove;
  ext.local.remove = async () => { throw new Error('storage unavailable'); };
  const reopened = await payday(ext);
  await reopened.field('clear').onclick();
  assert.match(reopened.field('feedback').textContent, /Could not confirm/);
  assert.deepEqual(ext.data[comparisonKey], [comparison]);
  ext.local.remove = remove;
  await reopened.field('clear').onclick();
  assert.equal(ext.data[comparisonKey], undefined);
});

test('week planner uses all saved jobs across Dec/Jan, previews changes in minutes and writes nothing', async () => {
  const ext = extension();
  await ext.request({ type: 'CONFIGURE_HISTORY', action: 'enable' });
  await ext.request({ type: 'SAVE_WEEKLY_GOAL', hours: '3.5' });
  await popup(ext, await sheet(ext, 'a', 'Lab', [row('Tuesday, December 31, 2024', '30 mins')]));
  const { get } = await popup(ext, await sheet(ext, 'b', 'Desk', [
    row('Saturday, January 4, 2025', '1 hr'), row('Sunday, January 5, 2025', '2 hrs'),
  ]));
  get('history-tab').events.click();
  const before = structuredClone(ext.data);
  const plan = get('week-plan'), target = get('plan-target'), extra = get('plan-extra'), result = get('plan-result');
  get('job-scope').value = get('job-scope').children.find(o => o.textContent.startsWith('Lab')).value;
  get('year-scope').value = '2024';
  get('job-scope').events.change();
  plan.open = true;
  plan.events.toggle();
  assert.match(get('plan-week').textContent, /Sun 2024-12-29 .*All jobs .*1h 30m/);
  assert.match(get('plan-warning').textContent, /saved shifts only/);
  assert.doesNotMatch(get('plan-warning').textContent, /overlap/);
  assert.equal(target.value, '3.5');
  assert.match(result.textContent, /2h to target/);
  extra.value = '1.25';
  extra.events.input();
  assert.match(result.textContent, /2h 45m .*45m to target/);
  target.value = '2.75';
  target.events.input();
  assert.match(result.textContent, /At target/);
  target.value = '2.7';
  target.events.input();
  assert.match(result.textContent, /3m over target/);
  get('heatmap').children.find(b => b.dataset.day === '2024-12-30').events.click();
  assert.equal(extra.value, '1.25');
  get('heatmap').children.find(b => b.dataset.day === '2024-12-23').events.click();
  assert.equal(extra.value, '');
  assert.equal(target.value, '3.5');
  assert.match(get('plan-week').textContent, /No saved hours/);
  extra.value = '1';
  extra.events.input();
  get('period-tab').events.click();
  assert.equal(plan.open, false);
  assert.equal(extra.value, '');
  assert.deepEqual(ext.data, before);
});

test('planner clears stale estimates for invalid input and accepts zero extra without a saved goal', async () => {
  const { get } = await popup(extension(), null);
  const plan = get('week-plan'), target = get('plan-target'), extra = get('plan-extra'), result = get('plan-result');
  plan.open = true;
  plan.events.toggle();
  for (const bad of ['', '0', '-4', '168.05', '1e0', '0.02', 'NaN']) {
    target.value = bad;
    target.events.input();
    assert.match(result.textContent, /^Enter a target/);
  }
  target.value = '.5';
  for (const bad of ['-1', '1.01', '168.05', '1e1', 'Infinity']) {
    extra.value = bad;
    extra.events.input();
    assert.match(result.textContent, /^Enter 0–168 additional/);
  }
  extra.value = '0';
  extra.events.input();
  assert.match(result.textContent, /0h .*30m to target/);
});

test('planner warns on prior Saturday overnight overlaps and dropped observations', async () => {
  const ext = extension();
  await ext.request({ type: 'CONFIGURE_HISTORY', action: 'enable' });
  await popup(ext, await sheet(ext, 'a', 'Desk', [row('Saturday, March 8, 2025', '2 hrs', '11:00 PM 1:00 AM')]));
  ext.data[H.RETENTION] = { epoch: ext.data[H.SETTINGS].epoch };
  const { get } = await popup(ext, await sheet(ext, 'b', 'Lab', [row(sun, '1 hr', '12:30 AM 1:30 AM')]));
  get('week-plan').open = true;
  get('week-plan').events.toggle();
  assert.match(get('plan-week').textContent, /2025-03-09 .*1h saved$/);
  assert.match(get('plan-warning').textContent, /dropped.*overlap.*double counting/);
});

test('History selects the complete JobX heading even when only week two has shifts', async () => {
  const ext = extension();
  await H.configure(ext.local, 'enable');
  const { get } = await popup(ext, await sheet(ext, 'desk', 'Desk', [row(sat, '2 hrs')]));
  const cells = get('heatmap').children;
  const selected = () => cells.filter(button => button.flags.has('in-range'));
  assert.equal(selected().length, 14);
  assert.equal(selected()[0].dataset.day, '2025-03-09');
  assert.equal(selected().at(-1).dataset.day, '2025-03-22');
  assert.equal(get('selected-hours').textContent, '2h');
  selected()[2].events.click();
  assert.equal(selected().length, 14);
  assert.equal(get('selected-hours').textContent, '2h');
  assert.equal(selected()[2]['aria-pressed'], 'true');
  assert.match(get('day-detail').textContent, /No saved hours/);
  get('payday-tab').events.click();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(get('payday-period').value, '2025-03-09');
  assert.equal(get('payday-estimate').textContent, '2h without a rate');
});

test('Conflicting JobX headings stay separate when filtering History by job', async () => {
  const ext = extension();
  await H.configure(ext.local, 'enable');
  await popup(ext, await sheet(ext, 'desk', 'Desk', [row(sun, '1 hr')]));
  const { get } = await popup(ext, await sheet(ext, 'lab', 'Lab', [row(sun, '2 hrs')], '', [], 'March 2 – March 15'));
  const cells = () => get('heatmap').children.filter(cell => cell.flags.has('in-range'));
  assert.equal(cells().length, 7);
  const jobs = get('job-scope');
  for (const [title, start, hours] of [['Desk', '2025-03-09', '1h'], ['Lab', '2025-03-02', '2h']]) {
    jobs.value = jobs.children.find(option => option.textContent.startsWith(title)).value;
    jobs.events.change();
    assert.equal(cells().length, 14);
    assert.equal(cells()[0].dataset.day, start);
    assert.equal(get('selected-hours').textContent, hours);
  }
});

test('History keeps a fortnight on one page and can switch to a different sheet', async () => {
  const ext = extension();
  await H.configure(ext.local, 'enable');
  await popup(ext, await sheet(ext, 'old', 'Lab', [row('Wednesday, November 20, 2024', '2 hrs')]));
  await popup(ext, await sheet(ext, 'both', 'Lab', [
    row('Wednesday, November 27, 2024', '30 mins'), row('Wednesday, December 4, 2024', '1 hr'),
  ]));
  const { get } = await popup(ext, await sheet(ext, 'new', 'Lab', [row('Saturday, February 22, 2025', '2 hrs')]));
  const cells = () => get('heatmap').children;
  const selected = () => cells().filter(button => button.flags.has('in-range'));
  assert.equal(selected().length, 7);
  cells().find(b => b.dataset.day === '2024-12-04').events.click();
  assert.equal(selected().length, 14);
  assert.equal(selected()[0].dataset.day, '2024-11-24');
  assert.equal(get('selected-hours').textContent, '1h 30m');
  get('older-days').events.click();
  assert.equal(cells().at(-1).dataset.day, '2024-11-23');
  assert.equal(get('selected-hours').textContent, '2h');
});

test('History respects year filters for a period spanning New Year and aligns the weekdays', async () => {
  const ext = extension();
  await H.configure(ext.local, 'enable');
  const { get } = await popup(ext, await sheet(ext, 'both', 'Lab', [
    row('Sunday, December 29, 2024', '30 mins'), row('Tuesday, January 7, 2025', '1 hr'),
  ]));
  assert.equal(get('selected-hours').textContent, '1h 30m');
  get('year-scope').value = '2025';
  get('year-scope').events.change();
  const cells = get('heatmap').children;
  assert.equal(cells[0].dataset.day, '2025-01-01');
  assert.equal(cells[0].style.gridColumnStart, 4);
  assert.equal(cells.filter(b => b.flags.has('in-range')).length, 11);
  assert.equal(get('selected-hours').textContent, '1h');
});

test('History cells show the day number and retain full dates for hover and screen readers', async () => {
  const ext = extension();
  await H.configure(ext.local, 'enable');
  const { get } = await popup(ext, await sheet(ext, 'a', 'Desk', [row(sun, '1 hr')]));
  const day = get('heatmap').children.find(cell => cell.dataset.day === '2025-03-09');
  assert.equal(day.children[0].textContent, '9');
  assert.equal(day.title, new Date('2025-03-09T12:00:00').toLocaleDateString(undefined, {
    weekday: 'long', month: 'long', day: 'numeric', year: 'numeric',
  }));
  assert.equal(day['aria-label'], day.title + ': 1h');
});

test('History keeps the campus visible when the same title occurs in two jobs on a day', async () => {
  const ext = extension();
  await H.configure(ext.local, 'enable');
  await popup(ext, await sheet(ext, 'a', 'Desk', [row(sun, '1 hr')]));
  const local = ext.data[H.PREFIX + 'north.campus|a'];
  ext.data[H.PREFIX + 'south.campus|b'] = { ...local, sheet: 'south.campus|b' };
  const { get } = await popup(ext, null);
  assert.match(get('day-detail').textContent, /north\.campus 1h/);
  assert.match(get('day-detail').textContent, /south\.campus 1h/);
});

test('Payday offers either week of a saved JobX shift even outside any published calendar', async () => {
  const ext = extension();
  await H.configure(ext.local, 'enable');
  await popup(ext, await sheet(ext, 'a', 'Desk', [row('Sunday, December 19, 2027', '1 hr')]));
  const { field, select } = await payday(ext);
  assert.deepEqual(field('period').children.slice(1).map(o => o.value), ['2027-12-19', '2027-12-12']);
  for (const start of ['2027-12-12', '2027-12-19']) {
    select('period', start);
    assert.equal(field('estimate').textContent, '1h without a rate');
  }
});

test('Payday estimates the chosen two-week window across New Year and excludes adjacent shifts', async () => {
  const ext = extension();
  await H.configure(ext.local, 'enable');
  await popup(ext, await sheet(ext, 'fixture', 'Library', [
    row('Saturday, December 19, 2026', '2 hrs'),
    row('Sunday, December 20, 2026', '1 hr'),
    row('Saturday, January 2, 2027', '30 mins'),
    row('Sunday, January 3, 2027', '3 hrs'),
  ]));
  ext.data.wagesByJob = { library: { hourlyWage: 10 } };
  const before = structuredClone(ext.data);
  const { field, select } = await payday(ext);
  select('period', '2026-12-20');
  assert.equal(field('estimate').textContent, 'Estimated gross $15.00 · 1h 30m');
  assert.deepEqual(ext.data, before);
});

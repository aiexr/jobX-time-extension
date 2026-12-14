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
    style = {};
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
  vm.runInContext(source('student-calendar.js'), context);
  vm.runInContext(source('payday.js'), context);
  vm.runInContext(source('reconciliation.js'), context);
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
    row('Wednesday, December 4, 2024', '2 hrs'), row('Sunday, February 23, 2025', '1 hr'),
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
  assert.match(get('history-range').textContent, /– 2024-12-01/);
  assert.match(get('day-detail').textContent, /^2024-11-27 .*Lab .*30m/);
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
  assert.match(get('day-detail').textContent, /^2025-01-01 /);
  assert.equal(get('period-totals').textContent, 'Week of 2024-12-29: 30m · 2025-01: 2h 30m');
  next.focus();
  next.events.click();
  assert.equal(document.activeElement, next);
  assert.equal(next['aria-disabled'], 'true');
  assert.equal(previous['aria-disabled'], 'false');
  assert.match(get('day-detail').textContent, /^2025-01-05 /);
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
  assert.equal(get('summary').textContent, '6h total · 2 days worked · avg 3h/day · est $105.00');
  assert.equal(get('saved-total').textContent, 'No saved hours');
});

test('each weekly estimate covers only hours with rates, never zero for unpriced work', async () => {
  const ext = extension();
  await sheet(ext, '', '', [], '', [['Desk', '$18']]);
  await sheet(ext, 'desk', 'Desk', [row(sun, '1 hr 15 mins')]);
  const lab = await sheet(ext, 'lab', 'Lab', [row(sun, '30 mins'), row(sat, '2 hrs')]);
  const { get } = await popup(ext, lab);
  assert.match(get('summary').textContent, /^3h 45m total .*est \$22\.50 for 1h 15m of 3h 45m$/);
  assert.match(get('chart').children[7].innerHTML, /est \$22\.50 for 1h 15m of 1h 45m/);
  assert.match(get('chart').children[15].innerHTML, /2h<.*rate missing/);
  assert.doesNotMatch(get('chart').children[15].innerHTML, /\$/);
  assert.match(get('legend').innerHTML, /Lab .*2h 30m.*rate missing.*Desk .*\$18\.00/);
  assert.match(get('status').textContent, /dashboard/);

  await sheet(ext, '', '', [], '', [['Lab', '$16']]);
  const synced = await popup(ext, lab);
  assert.match(synced.get('summary').textContent, /est \$62\.50$/);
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
  assert.match(get('summary').textContent, /est \$0\.59 for 2m of 3m$/);
  assert.match(get('chart').children[7].innerHTML, /est \$0\.59$/);
  assert.doesNotMatch(get('chart').children[15].innerHTML, /\$/);
});

test('empty weeks have no estimate and out-of-period wages do not affect coverage', async () => {
  const ext = extension();
  await sheet(ext, '', '', [], '', [['Desk', '$18']]);
  await sheet(ext, 'desk', 'Desk', [row('Sunday, March 23, 2025', '1 hr')]);
  const lab = await sheet(ext, 'lab', 'Lab', [row(sun, '20 mins')]);
  const { get } = await popup(ext, lab);
  assert.doesNotMatch(get('summary').textContent, /\$/);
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
    assert.match(get('summary').textContent, /est \$21\.00 for 1h of 3h$/);
    assert.match(get('chart').children[15].innerHTML, /rate missing/);
  }
  const zero = await sheet(ext, '', '', [], '', [['Lab', '$0.00']]);
  assert.equal(zero.count, 1);
  assert.equal(zero.unavailable, 0);
  assert.equal(ext.data.wagesByJob.lab.hourlyWage, 0);
  const { get } = await popup(ext, lab);
  assert.match(get('summary').textContent, /est \$21\.00$/);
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
    assert.match((await popup(ext, response)).get('summary').textContent, /rate missing$/);
  }
  const consistent = await open([one, ['help desk', '$17.50']]);
  assert.equal(consistent.count, 1);
  assert.equal(consistent.unavailable, 0);
  assert.match((await popup(ext, response)).get('summary').textContent, /est \$17\.50$/);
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
  assert.match(get('summary').textContent, /^3h total/);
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
  assert.match((await popup(ext, reopened)).get('summary').textContent, /^3h total/);
  assert.match(submittedPopup.get('summary').textContent, /^3h total/);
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
  assert.match((await popup(ext, desk)).get('summary').textContent, /^1h total/);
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
  assert.match(get('summary').textContent, /^1h total/);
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
  const button = grid.lastElementChild;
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
  assert.match(get('status').textContent, /Parsed 1 entry/);
  assert.match(get('summary').textContent, /1h total/);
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
  const check = (input = field('confirm'), checked = true) => {
    input.checked = checked;
    input.events.change();
  };
  return { get, field, downloads, select, enter, check, result: () => field('result').textContent };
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
  const { field, get, select, enter, check, result } = await payday(ext);
  assert.equal(field('check').hidden, true);
  assert.ok(field('period').children.some(item => item.textContent === '2024-12-29 – 2025-01-11'));
  select('period', '2024-12-29');
  check(field('reviewed'));
  assert.equal(field('estimate').textContent, 'Estimated gross $6.40 · 32m');
  assert.equal(field('rows').children.length, 2);
  for (const invalid of ['-6.40', '6.401', '6,40', '6e0', 'NaN', '99999999999', '0x10']) {
    enter(field('gross'), invalid);
    assert.match(result(), /Use dollars/);
  }
  enter(field('gross'), '6.4');
  assert.match(result(), /Confirm/);
  check();
  assert.match(result(), /matches/);
  enter(field('gross'), '6.39');
  assert.equal(result(), 'Gross is $0.01 below the estimate.');
  enter(field('gross'), '6.41');
  assert.equal(result(), 'Gross is $0.01 above the estimate.');
  select('job', field('job').children.find(item => item.textContent.includes('Desk')).value);
  assert.equal(field('reviewed').checked, false);
  check(field('reviewed'));
  assert.equal(field('estimate').textContent, 'Estimated gross $0.33 · 2m');
  assert.equal(field('gross').value, '');
  assert.equal(field('confirm').checked, false);
  enter(field('gross'), '0');
  check();
  assert.match(result(), /0\.33 below/);
  select('period', '2025-01-12');
  assert.equal(field('estimate').textContent, 'Estimated gross $2.50 · 15m');
  assert.equal(field('gross').value, '');
  assert.equal(result(), '');
  enter(field('gross'), '2.50');
  get('history-tab').events.click();
  assert.equal(field('gross').value, '');
  assert.deepEqual(ext.data, before);
});

test('Payday lists unpriced shifts, rejects invalid rates and keeps gross out of data and CSV', async () => {
  const ext = extension();
  const empty = await payday(ext);
  assert.match(empty.field('notice').textContent, /Save a timesheet/);
  await ext.request({ type: 'CONFIGURE_HISTORY', action: 'enable' });
  await popup(ext, await sheet(ext, 'desk', 'Desk', [row(sun, '1 hr')]));
  await popup(ext, await sheet(ext, 'lab', '=Lab', [row(sat, '30 mins'), row(sat, '30 mins')]));
  await sheet(ext, 'rates', '', [], '', [['Desk', '$16.50']]);
  const before = structuredClone(ext.data);
  const { field, select, enter, check, result, downloads } = await payday(ext);
  select('period', '2025-03-09');
  check(field('reviewed'));
  assert.match(field('estimate').textContent, /^1h without a rate · est \$16.50 for 1h$/);
  const group = field('rows').children.find(item => item.children[0].textContent.includes('=Lab'));
  const rate = group.children[0].children[0];
  const details = group.children[1];
  assert.equal(details.open, true);
  assert.equal(details.children[1].children.length, 2);
  assert.match(details.children[1].children[0].children[0].children[1], /2025-03-22 .*9:00am–10:00am .*30m .*Sheet lab/);
  enter(field('gross'), '327.31');
  for (const value of ['', '-1', '0.000', '1e2', '1000000']) {
    enter(rate, value);
    check();
    assert.equal(field('confirm').disabled, true);
    assert.match(result(), /valid hourly rate/);
  }
  enter(rate, '0.00');
  check();
  assert.match(result(), /310\.81 above/);
  enter(rate, '17.25');
  assert.match(result(), /Confirm/);
  check();
  assert.match(result(), /293\.56 above/);
  field('export').events.click();
  assert.equal(downloads.length, 1);
  const csv = await downloads[0].file.text();
  assert.equal(csv.trim().split('\r\n').length, 4);
  assert.match(csv, /"'=Lab","9:00am","10:00am","30","17.25"/);
  assert.doesNotMatch(csv, /327\.31|293\.56|north\.campus/);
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

test('Payday compares only reviewed rows, can swap copies and never alters saved shifts', async () => {
  const ext = extension();
  await ext.request({ type: 'CONFIGURE_HISTORY', action: 'enable' });
  await popup(ext, await sheet(ext, 'original', 'Desk', [row(sun, '1 hr')]));
  await popup(ext, await sheet(ext, 'correction', 'Desk', [row(sun, '45 mins')]));
  await popup(ext, await sheet(ext, 'moved', 'Desk', [row(sun, '1 hr', '9:15 AM 10:15 AM')]));
  await sheet(ext, 'rates', '', [], '', [['Desk', '$15.00']]);
  const before = structuredClone(ext.data);
  const { field, select, enter, check, result, downloads } = await payday(ext);
  select('period', '2025-03-09');
  const details = field('rows').children[0].children[1];
  assert.equal(details.open, true);
  const [current, previous, changed] = details.children[1].children.map(item => item.children[0].children[0]);
  assert.match(current['aria-label'], /Desk .*2025-03-09 .*45m .*Sheet correction/);
  assert.match(previous['aria-label'], /Sheet original .*other copy/);
  assert.match(changed['aria-label'], /9:15am–10:15am .*Sheet moved/);
  assert.deepEqual([current.checked, previous.checked, changed.checked], [true, false, true]);
  assert.match(field('estimate').textContent, /^Review .*1h 45m/);
  enter(field('gross'), '15.08');
  assert.equal(field('confirm').disabled, true);
  assert.equal(field('export').disabled, true);
  field('export').events.click();
  assert.equal(downloads.length, 0);
  check(current, false);
  check(changed, false);
  assert.equal(field('reviewed').disabled, true);
  assert.equal(field('estimate').textContent, 'No shifts selected');
  check(previous);
  check(field('reviewed'));
  check();
  assert.equal(result(), 'Gross is $0.08 above the estimate.');
  field('export').events.click();
  const csv = await downloads[0].file.text();
  assert.equal(csv.trim().split('\r\n').length, 2);
  assert.match(csv, /"Desk","9:00am","10:00am","60","15.00"/);
  assert.doesNotMatch(csv, /15\.08|original|correction|moved|9:15am/);
  check(changed);
  assert.equal(field('confirm').checked, false);
  assert.equal(field('reviewed').checked, false);
  assert.equal(field('export').disabled, true);
  assert.match(result(), /Review overlapping/);
  select('period', '2025-03-09');
  assert.match(field('estimate').textContent, /1h 45m/);
  assert.equal(field('gross').value, '');
  assert.deepEqual(ext.data, before);
});

const comparisonKey = 'paydayComparisonsV1';
const comparison = {
  start: '2025-03-09', end: '2025-03-22', minutes: 60, gross: 1575, estimate: 1500,
  oneJob: false, overlaps: false, trimmed: false,
};
const editComparison = (action, fields) => ({ type: 'EDIT_PAYDAY_COMPARISONS', confirmed: true, action, ...fields });

test('Payday saves only on separate confirmation, excludes identifiers and keeps snapshots independent of History', async () => {
  const ext = extension();
  await ext.request({ type: 'CONFIGURE_HISTORY', action: 'enable' });
  await popup(ext, await sheet(ext, 'private-sheet-id', 'Private employer', [row(sun, '1 hr')]));
  const before = structuredClone(ext.data);
  const { field, select, enter, check, downloads } = await payday(ext);
  select('period', comparison.start);
  const save = () => field('save').events.click();
  const rate = field('rows').children[0].children[0].children[0];
  enter(field('gross'), '15.75');
  check();
  assert.equal(field('save').disabled, true, 'missing rate');
  enter(rate, '15');
  assert.equal(field('save').disabled, true, 'unconfirmed coverage');
  check();
  enter(field('gross'), '1e5');
  assert.equal(field('save').disabled, true);
  enter(field('gross'), '15.75');
  assert.equal(field('save').disabled, false);
  let prompt;
  ext.confirm = text => { prompt = text; return false; };
  await save();
  assert.match(prompt, /gross \$15\.75.*estimate \$15\.00.*browser profile/);
  assert.deepEqual(ext.data, before);
  ext.confirm = () => true;
  await Promise.all([save(), save()]);
  assert.deepEqual(ext.data, { ...before, [comparisonKey]: [comparison] });
  assert.equal(H.backupJSON(ext.data), H.backupJSON(before));
  assert.equal(field('save').disabled, true);
  field('export').events.click();
  assert.doesNotMatch(await downloads[0].file.text(), /15\.75/);
  enter(field('gross'), '14');
  await save();
  assert.equal(ext.data[comparisonKey].length, 2);
  await ext.request({ type: 'CONFIGURE_HISTORY', action: 'clear' });
  ext.restart();
  const reopened = await payday(ext);
  const saved = reopened.field('list');
  assert.equal(reopened.field('check').hidden, true);
  assert.equal(reopened.field('saved').hidden, false);
  assert.equal(saved.children.length, 2);
  assert.match(saved.children[0].children[2].textContent, /Gross \$14.00 .*Estimate \$15.00 .*−\$1.00/);
  assert.match(saved.children[1].children[2].textContent, /\+\$0.75/);
  const kept = structuredClone(ext.data);
  delete kept[comparisonKey];
  ext.confirm = () => false;
  await saved.children[1].children[0].events.click();
  await reopened.field('clear').events.click();
  assert.equal(ext.data[comparisonKey].length, 2);
  ext.confirm = () => true;
  await saved.children[0].children[0].events.click();
  assert.deepEqual(ext.data[comparisonKey], [comparison]);
  await reopened.field('clear').events.click();
  assert.equal(reopened.field('saved').hidden, true);
  assert.deepEqual(ext.data, kept);
});

test('Payday snapshots require reviewed overlaps and preserve scope and trimmed coverage caveats', async () => {
  const ext = extension();
  ext.confirm = () => true;
  await ext.request({ type: 'CONFIGURE_HISTORY', action: 'enable' });
  await popup(ext, await sheet(ext, 'A', 'Desk', [row(sun, '1 hr')]));
  await popup(ext, await sheet(ext, 'B', 'Desk', [row(sun, '1 hr')]));
  ext.data[H.RETENTION] = { epoch: ext.data[H.SETTINGS].epoch };
  const { field, select, enter, check } = await payday(ext);
  select('period', comparison.start);
  select('job', field('job').children[1].value);
  enter(field('rows').children[0].children[0].children[0], '15');
  enter(field('gross'), '15.75');
  check();
  assert.equal(field('save').disabled, true);
  await field('save').events.click();
  assert.equal(ext.data[comparisonKey], undefined);
  check(field('reviewed'));
  check();
  await field('save').events.click();
  assert.deepEqual(ext.data[comparisonKey], [{ ...comparison, overlaps: true, oneJob: true, trimmed: true }]);
  assert.match(field('list').children[0].children[3].textContent, /1h .*One job .*Overlaps reviewed .*History trimmed/);
});

test('Comparison writes enforce popup confirmation, exact fields, safe bounds, queue ordering and stale clear protection', async () => {
  const ext = extension();
  const save = row => editComparison('save', { row });
  const other = { ...comparison, gross: 1630 };
  const sender = { url: 'https://example.test/' };
  assert.equal((await ext.chrome.runtime.sendMessage(save(comparison), sender)).ok, false);
  assert.equal((await ext.request({ ...save(comparison), confirmed: false })).ok, false);
  for (const invalid of [{ start: '2025-03-10', end: '2025-03-23' }, { end: '2025-03-23' },
    { gross: 1.1 }, { gross: 1e12 }, { gross: null }, { estimate: -1 }, { estimate: Infinity },
    { minutes: 0 }, { minutes: 1440 * 24000 + 1 }, { oneJob: 'false' }, { jobId: 'secret' }, { rates: [] }]) {
    assert.equal((await ext.request(save({ ...comparison, ...invalid }))).ok, false);
  }
  assert.deepEqual(ext.data, {});
  await Promise.all([comparison, other, comparison].map(row => ext.request(save(row))));
  assert.deepEqual(ext.data[comparisonKey], [other, comparison]);
  assert.equal((await ext.request(editComparison('clear', { expected: [comparison] }))).ok, false);
  assert.deepEqual(ext.data[comparisonKey], [other, comparison]);
  const rows = Array.from({ length: 104 }, (_, gross) => ({ ...comparison, gross }));
  ext.data[comparisonKey] = rows;
  assert.equal((await ext.request(save(other))).ok, false);
  assert.deepEqual(ext.data[comparisonKey], rows);
});

test('Unreadable or full comparison storage never silently replaces a snapshot', async () => {
  const ext = extension();
  ext.confirm = () => true;
  ext.data[comparisonKey] = [{ ...comparison, unknown: 'not readable' }];
  const { field } = await payday(ext);
  assert.match(field('count').textContent, /unreadable/);
  assert.equal(field('list').children.length, 0);
  const save = editComparison('save', { row: comparison });
  assert.equal((await ext.request(save)).ok, false);
  assert.equal(ext.data[comparisonKey][0].unknown, 'not readable');
  await field('clear').events.click();
  assert.equal(ext.data[comparisonKey], undefined);
  await ext.request(save);
  const remove = ext.local.remove;
  ext.local.remove = async () => { throw new Error('storage unavailable'); };
  const reopened = await payday(ext);
  await reopened.field('clear').events.click();
  assert.match(reopened.field('feedback').textContent, /Could not confirm/);
  assert.deepEqual(ext.data[comparisonKey], [comparison]);
  ext.local.remove = remove;
  await reopened.field('clear').events.click();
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

async function review(ext) {
  const { get, document, downloads } = await popup(ext, null);
  get('history-tab').events.click();
  const panel = get('reconcile');
  panel.open = true;
  await panel.events.toggle();
  const field = id => get('check-' + id);
  const select = (id, value) => {
    field(id).value = value;
    field(id).events.change();
  };
  const enter = (id, value) => {
    field(id).value = value;
    field(id).events.input();
  };
  return { get, document, downloads, panel, field, select, enter };
}

test('History reconciles immutable Payday totals with current shifts, clock gaps and optional stub inputs', async () => {
  const ext = extension();
  await H.configure(ext.local, 'enable');
  await popup(ext, await sheet(ext, 'before', 'Desk', [row('Saturday, March 8, 2025', '2 hrs', '11:00 PM 1:00 AM')]));
  await popup(ext, await sheet(ext, 'old', 'Desk', [row(sun, '2 hrs', '12:30 AM 2:30 AM')]));
  await popup(ext, await sheet(ext, 'new', 'Desk', [row(sun, '1 hr 30 mins', '12:30 AM 2:30 AM')]));
  await popup(ext, await sheet(ext, 'last', 'Lab', [row(sat, '1 hr', '11:30 PM 12:30 AM')]));
  await popup(ext, await sheet(ext, 'after', 'Lab', [row('Sunday, March 23, 2025', '1 hr')]));
  ext.data[comparisonKey] = [comparison, { ...comparison, gross: 0, minutes: 180, overlaps: true, trimmed: true }];
  ext.data.wagesByJob = { desk: { hourlyWage: 99 } };
  const before = structuredClone(ext.data);
  const { field, get, select, enter, document, downloads } = await review(ext);
  get('job-scope').value = get('job-scope').children[1].value;
  get('job-scope').events.change();
  assert.equal(field('period').children.length, 3);
  select('period', '0');
  assert.match(field('totals').textContent, /1h .*Gross \$15\.75 .*Estimate \$15\.00/);
  assert.match(field('gross').textContent, /\$0\.75 above/);
  assert.match(field('hours').textContent, /2 shifts .*2h 30m now .*1h 30m more/);
  assert.match(field('clocks').textContent, /3h.*30m less.*doesn’t record breaks/);
  assert.match(field('caution').textContent, /overlapping times/);
  assert.equal(field('days').children.length, 2);
  assert.match(field('list').children[0].textContent, /Desk.*Sheet new.*1h 30m counted.*30m below/);
  assert.match(field('list').children[1].textContent, /Sheet old.*older copy excluded/);
  field('days').children[1].events.click();
  assert.equal(document.activeElement, field('entries'));
  assert.equal(field('day').textContent, '2025-03-22');
  assert.match(field('list').children[0].textContent, /Lab.*Sheet last.*11:30pm–12:30am.*1h counted/);
  enter('stub', '2:30');
  enter('breaks', '30');
  assert.match(field('result').textContent, /matches stub hours.*2h 30m.*matches current saved time/);
  enter('stub', '2.51');
  enter('breaks', '0');
  assert.match(field('result').textContent, /36s below stub hours.*30m above/);
  enter('stub', '0');
  enter('breaks', '180');
  assert.match(field('result').textContent, /2h 30m above stub hours.*2h 30m below/);
  for (const value of ['1e2', '2:60', '0.001', '-1', 'Infinity', '181.5']) {
    enter('stub', value === '181.5' ? '1:5' : value);
    enter('breaks', value);
    assert.match(field('result').textContent, /Use hours.*whole break minutes/);
    assert.doesNotMatch(field('result').textContent, /matches/);
  }
  enter('breaks', '181');
  assert.equal(field('breaks')['aria-invalid'], 'true');
  select('period', '1');
  assert.equal(field('result').textContent, '');
  assert.equal(field('stub').value, '');
  assert.equal(field('breaks').value, '');
  assert.match(field('gross').textContent, /\$15\.00 below/);
  assert.match(field('caution').textContent, /dropped.*overlap choices/);
  assert.match(field('hours').textContent, /30m less/);
  assert.deepEqual(ext.data, before);
  assert.deepEqual(downloads, []);
});

test('History requires a fresh job choice even with matching hours and handles unclear clocks without inferring breaks', async () => {
  const ext = extension();
  await H.configure(ext.local, 'enable');
  for (const hireId of ['A', 'B']) {
    const response = await sheet(ext, hireId, 'Desk', [row(sun, hireId === 'A' ? '1 hr' : '45 mins',
      hireId === 'A' ? '9:00 AM 10:00 AM' : '9:00 AM 9:00 AM')]);
    response.observation.hireId = hireId;
    await popup(ext, response);
  }
  ext.data[comparisonKey] = [{ ...comparison, oneJob: true, gross: 1500 }];
  const { field, select, enter, get, panel } = await review(ext);
  select('period', '0');
  assert.match(field('gross').textContent, /matches the saved estimate/);
  assert.equal(field('current').hidden, true);
  assert.match(field('caution').textContent, /Choose the original job/);
  const choose = hire => select('job', field('job').children.find(o => o.textContent.includes(' · ' + hire + ' · ')).value);
  choose('A');
  assert.match(field('hours').textContent, /Same total/);
  assert.equal(field('list').children.length, 1);
  enter('stub', '1.00');
  enter('breaks', '15');
  choose('B');
  assert.equal(field('stub').value, '');
  assert.equal(field('breaks').value, '');
  assert.equal(field('breaks').disabled, true);
  assert.match(field('clocks').textContent, /unclear/);
  assert.match(field('hours').textContent, /15m less/);
  enter('stub', '0.75');
  assert.match(field('result').textContent, /matches stub hours/);
  get('period-tab').events.click();
  assert.equal(panel.open, false);
  assert.equal(field('stub').value, '');
  assert.equal(field('totals').textContent, '');
  assert.equal(field('list').children.length, 0);
});

test('Review never equates cleared History with zero, or replaces invalid comparison storage', async () => {
  const ext = extension();
  const { field, panel, select } = await review(ext);
  assert.match(field('notice').textContent, /Save a comparison/);
  ext.data[comparisonKey] = [comparison, { ...comparison, oneJob: true }];
  await panel.events.toggle();
  for (const value of ['0', '1']) {
    select('period', value);
    assert.match(field('caution').textContent, /No current shifts/);
    assert.equal(field('current').hidden, true);
    assert.equal(field('hours').textContent, '');
    assert.match(field('totals').textContent, /15\.75/);
  }
  ext.data[comparisonKey] = [{ ...comparison, gross: -1 }];
  await panel.events.toggle();
  assert.match(field('notice').textContent, /unreadable/);
  assert.equal(field('picker').hidden, true);
  assert.equal(ext.data[comparisonKey][0].gross, -1);
  ext.local.get = async () => { throw new Error('private'); };
  await panel.events.toggle();
  assert.match(field('notice').textContent, /Could not load/);
  assert.doesNotMatch(field('notice').textContent, /private/);
});

test('History review invalidates stale comparisons on local changes, even across racing reads', async () => {
  const ext = extension();
  await H.configure(ext.local, 'enable');
  await popup(ext, await sheet(ext, 'a', 'Lab', [row(sun, '1 hr')]));
  ext.data[comparisonKey] = [comparison];
  const listeners = [];
  ext.chrome.storage.onChanged = { addListener(fn) { listeners.push(fn); } };
  const changed = key => Promise.all(listeners.map(fn => fn({ [key]: {} }, 'local')));
  const { field, panel, select, enter } = await review(ext);
  select('period', '0');
  enter('stub', '1');
  await changed('wagesByJob');
  assert.match(field('result').textContent, /matches/);
  const original = ext.local.get;
  let release;
  const stale = structuredClone(ext.data);
  ext.local.get = () => new Promise(resolve => { release = () => resolve(stale); });
  const pending = changed(H.PREFIX + 'a');
  assert.equal(field('result').textContent, '');
  assert.equal(field('list').children.length, 0);
  ext.local.get = original;
  delete ext.data[comparisonKey];
  await changed(comparisonKey);
  release();
  await pending;
  assert.equal(field('picker').hidden, true);
  assert.match(field('notice').textContent, /Save a comparison/);
  panel.open = false;
  await panel.events.toggle();
  assert.equal(field('notice').textContent, '');
});

test('Review counts overnight work by start date across New Year and suppresses invalid durations', async () => {
  const ext = extension();
  await H.configure(ext.local, 'enable');
  const first = await sheet(ext, 'a', 'Desk', [row('Tuesday, December 31, 2024', '2 hrs', '11:00 PM 1:00 AM')]);
  await popup(ext, first);
  await popup(ext, await sheet(ext, 'b', 'Desk', [row('Wednesday, January 1, 2025', '30 mins', '1:00 AM 1:30 AM')]));
  ext.data[comparisonKey] = [{ ...comparison, start: '2024-12-29', end: '2025-01-11', oneJob: true }];
  const { field, select, panel } = await review(ext);
  const choose = () => {
    select('period', '0');
    assert.equal(field('current').hidden, true);
    select('job', field('job').children[1].value);
  };
  choose();
  assert.equal(field('caution').textContent, '');
  assert.match(field('hours').textContent, /2h 30m now/);
  assert.match(field('days').children[0].textContent, /2024-12-31 .*2h$/);
  assert.match(field('days').children[1].textContent, /2025-01-01 .*30m$/);
  ext.data[H.PREFIX + 'north.campus|a'].shifts[0].minutes = -1;
  await panel.events.toggle();
  choose();
  assert.match(field('caution').textContent, /invalid/);
  assert.equal(field('current').hidden, true);
});

test('Dartmouth student calendar covers only the two published schedules, including their boundary days', () => {
  const calendar = vm.runInNewContext(source('student-calendar.js') + '\nDartmouthStudent');
  const dates = [];
  for (let day = Date.parse('2025-12-21'); day <= Date.parse('2027-12-18'); day += 86400000) {
    const key = new Date(day).toISOString().slice(0, 10);
    dates.push(key);
    assert.equal(calendar.forDays([key]).length, 1, key);
  }
  const periods = calendar.forDays(dates);
  assert.equal(periods.length, 52);
  assert.equal(calendar.forDays(['2025-12-20', '2027-12-19']).length, 0);
  assert.match(calendar.label('2025-12-21', '2026-01-03'), /2026-01-09/);
  assert.match(calendar.label('2027-12-05', '2027-12-18'), /2027-12-24/);
  assert.match(calendar.label('2026-12-20', '2027-01-01'), /No exact work period/);
  for (const { start, end, paycheck } of periods) {
    assert.equal(Date.parse(end) - Date.parse(start), 13 * 86400000);
    assert.equal(new Date(start).getUTCDay(), 0);
    assert.ok(paycheck > end);
  }
});

test('Payday opts in to published work dates in place, keeping manual dates and excluding adjacent shifts', async () => {
  const ext = extension();
  await H.configure(ext.local, 'enable');
  await popup(ext, await sheet(ext, 'fixture', 'Library', [
    row('Saturday, December 19, 2026', '2 hrs'),
    row('Sunday, December 20, 2026', '1 hr'),
    row('Saturday, January 2, 2027', '30 mins'),
    row('Sunday, January 3, 2027', '3 hrs'),
    row('Sunday, December 19, 2027', '4 hrs'),
  ]));
  ext.data.wagesByJob = { library: { hourlyWage: 10 } };
  const before = structuredClone(ext.data);
  const { field, get, check, select, enter } = await payday(ext);
  const options = () => field('period').children.slice(1).map(o => o.value);
  const manual = options();
  assert.equal(field('calendar').checked, false);
  assert.ok(manual.includes('2026-12-13'));
  select('period', '2026-12-13');
  enter(field('gross'), '30');
  check();
  assert.equal(field('save').disabled, false);
  assert.equal(field('paycheck').textContent, '');
  check(field('calendar'));
  assert.deepEqual(options(), ['2027-01-03', '2026-12-20', '2026-12-06']);
  assert.equal(field('period').value, '');
  assert.equal(field('save').disabled, true);
  assert.equal(field('export').disabled, true);
  assert.equal(field('gross').value, '');
  assert.equal(field('confirm').checked, false);
  for (const [start, date, hours] of [
    ['2026-12-06', '2026-12-25', '2h'],
    ['2027-01-03', '2027-01-22', '3h'],
    ['2026-12-20', '2027-01-08', '1h 30m'],
  ]) {
    select('period', start);
    assert.ok(field('paycheck').textContent.includes('Published paycheck date · ' + date));
    assert.ok(field('estimate').textContent.endsWith(' · ' + hours));
  }
  assert.deepEqual(ext.data, before);
  enter(field('gross'), '15');
  check();
  ext.confirm = () => true;
  await field('save').events.click();
  const saved = { ...comparison, start: '2026-12-20', end: '2027-01-02', minutes: 90, gross: 1500 };
  assert.deepEqual(ext.data, { ...before, [comparisonKey]: [saved] });
  check(field('calendar'), false);
  assert.deepEqual(options(), manual);
  assert.equal(field('period').value, '2026-12-13');
  assert.equal(field('paycheck').textContent, '');
  assert.equal(field('gross').value, '');
  check(field('calendar'));
  select('period', '2026-12-20');
  get('history-tab').events.click();
  assert.equal(field('calendar').checked, false);
  assert.equal(field('paycheck').textContent, '');
  assert.deepEqual(ext.data, { ...before, [comparisonKey]: [saved] });
});

test('Payday with only uncovered shifts offers manual dates without a calendar guess', async () => {
  const ext = extension();
  await H.configure(ext.local, 'enable');
  await popup(ext, await sheet(ext, 'fixture', 'Desk', [row('Sunday, December 19, 2027', '1 hr')]));
  const { field, check, select } = await payday(ext);
  check(field('calendar'));
  assert.equal(field('period').disabled, true);
  assert.equal(field('period').children.length, 1);
  assert.match(field('paycheck').textContent, /Uncheck for manual dates/);
  check(field('calendar'), false);
  assert.equal(field('period').disabled, false);
  select('period', '2027-12-19');
  assert.equal(field('check').hidden, false);
  assert.equal(field('paycheck').textContent, '');
});

test('History looks up exact dates only on request, even after shifts are cleared, without rewriting a snapshot', async () => {
  const ext = extension();
  ext.data[comparisonKey] = [
    { ...comparison, start: '2026-12-20', end: '2027-01-02' },
    { ...comparison, start: '2026-12-13', end: '2026-12-26' },
    comparison,
  ];
  const before = structuredClone(ext.data);
  const { field, select, panel } = await review(ext);
  select('period', '0');
  assert.equal(field('paycheck').textContent, '');
  field('calendar').checked = true;
  field('calendar').events.change();
  assert.match(field('paycheck').textContent, /2027-01-08.*Bank timing may vary/);
  for (const index of ['1', '2']) {
    select('period', index);
    assert.match(field('paycheck').textContent, /No exact work period/);
    assert.doesNotMatch(field('paycheck').textContent, /2027-01-08/);
  }
  select('period', '0');
  panel.open = false;
  await panel.events.toggle();
  assert.equal(field('calendar').checked, false);
  assert.equal(field('paycheck').textContent, '');
  assert.deepEqual(ext.data, before);
});

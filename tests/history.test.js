const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('../extension/history.js');

function storage() {
  const data = {};
  return {
    data,
    async get(keys) {
      if (keys === null) return { ...data };
      return { [keys]: data[keys] };
    },
    async set(values) { Object.assign(data, values); },
    async remove(keys) { for (const key of [keys].flat()) delete data[key]; },
  };
}

const shift = (id, dateKey, minutes) => ({ id, dateKey, minutes });
const observation = (tsId, shifts, jobTitle = ' Library  Assistant ') => ({
  host: 'campus.studentemployment.ngwebsolutions.com', tsId, jobTitle, shifts, complete: true,
});
const saved = async s => H.summarize(await s.get(null), s.data.historySettings.epoch);

test('opt-in only; no migration from rolling cache, and repeated observations never add hours', async () => {
  const s = storage();
  s.data.timesheets = { '7': { byDay: { '2025-02-01': 100 } } };
  const a = observation('7', [shift('a', '2025-02-02', 90)]);
  assert.equal(await H.capture(s, a), false);
  await H.configure(s, 'enable');
  assert.equal((await saved(s)).days.size, 0);
  await H.capture(s, a);
  await H.capture(s, a);
  assert.equal((await saved(s)).days.get('2025-02-02').minutes, 90);
  assert.equal((await saved(s)).days.has('2025-02-01'), false);
});

test('an edit replaces a whole sheet snapshot; distinct sheets overlap without loss', async () => {
  const s = storage();
  await H.configure(s, 'enable');
  await H.capture(s, observation('7', [shift('original', '2025-02-02', 120)]));
  await H.capture(s, observation('8', [shift('same-time', '2025-02-02', 60)], 'Lab Tutor'));
  assert.equal((await saved(s)).days.get('2025-02-02').minutes, 180);
  await H.capture(s, observation('7', [shift('edited', '2025-02-03', 75)]));
  const result = await saved(s);
  assert.equal(result.days.get('2025-02-02').minutes, 60);
  assert.equal(result.days.get('2025-02-03').minutes, 75);
  const [library] = result.days.get('2025-02-03').jobs.keys();
  assert.equal(result.jobs.get(library).title, 'Library Assistant');
  const scoped = H.filterHistory(result, library);
  assert.equal(scoped.days.has('2025-02-02'), false);
  assert.equal(scoped.days.get('2025-02-03').minutes, 75);
});

test('local calendar keys validate leap days and reject rollovers and malformed snapshots', async () => {
  assert.equal(H.localDay('2024-02-29'), '2024-02-29');
  for (const date of ['2025-02-29', '2025-04-31', '2025-13-01', '2025-1-01']) assert.equal(H.localDay(date), null);
  const s = storage();
  await H.configure(s, 'enable');
  await H.capture(s, observation('7', [shift('a', '2024-02-29', 120)]));
  assert.equal(await H.capture(s, observation('7', [], 'Library Assistant')), false);
  assert.equal(await H.capture(s, { ...observation('7', [shift('a', '2025-04-31', 60)]), complete: false }), false);
  assert.equal((await saved(s)).days.get('2024-02-29').minutes, 120);
});

test('disable leaves saved history intact; clear rotates epoch without touching current cache', async () => {
  const s = storage();
  await H.configure(s, 'enable');
  await H.capture(s, observation('7', [shift('a', '2025-03-01', 60)]));
  s.data.timesheets = { '7': { byDay: { '2025-03-01': 1 } } };
  await H.configure(s, 'disable');
  assert.equal(await H.capture(s, observation('7', [shift('a', '2025-03-01', 150)])), false);
  assert.equal((await saved(s)).days.get('2025-03-01').minutes, 60);
  await H.configure(s, 'clear');
  assert.equal((await saved(s)).days.size, 0);
  assert.equal(s.data.timesheets['7'].byDay['2025-03-01'], 1);
  await H.configure(s, 'enable');
  assert.equal((await saved(s)).days.size, 0);
});

test('bounded repeat visits keep the newest snapshot rather than accumulating hours', async () => {
  const s = storage();
  await H.configure(s, 'enable');
  for (let i = 0; i < 165; i++) {
    await H.capture(s, observation('7', [shift('a', '2025-06-01', i + 1)]));
  }
  assert.equal((await saved(s)).days.get('2025-06-01').minutes, 165);
  assert.ok(Object.keys(s.data).filter(key => key.startsWith(H.PREFIX)).length <= 160);
});

test('simultaneous observations for different sheets survive independent storage writes', async () => {
  const s = storage();
  await H.configure(s, 'enable');
  await Promise.all([
    H.capture(s, observation('7', [shift('a', '2025-05-01', 60)])),
    H.capture(s, observation('8', [shift('a', '2025-05-01', 90)], 'Kitchen')),
  ]);
  assert.equal((await saved(s)).days.get('2025-05-01').minutes, 150);
});

test('related sheets deduplicate normalized clocks, not other shifts, days, hires, jobs or campuses', async () => {
  const s = storage();
  await H.configure(s, 'enable');
  const date = '2025-05-01';
  const common = shift('09:00 AM|10:00 AM|1', date, 60);
  const related = observation('b', [
    shift('9:00am|10:00am|1', date, 55),
    shift('11:00am|11:30am|1', date, 30),
    shift('9:00am|10:00am|1', '2025-05-02', 60),
  ], 'library ASSISTANT');
  await H.capture(s, observation('a', [common]));
  await H.capture(s, related);
  await H.capture(s, { ...observation('a', [common]), host: 'other.campus' });
  await H.capture(s, { ...observation('c', [common]), hireId: 'second' });
  await H.capture(s, observation('d', [common], 'Library Clerk'));
  const result = await saved(s);
  assert.equal(result.jobs.size, 4);
  assert.equal(result.days.get(date).minutes, 265);
  assert.equal(result.days.get('2025-05-02').minutes, 60);
  // A title change does not change the identity of the replaced timesheet.
  await H.capture(s, { ...observation('b', [shift('x', date, 5)], 'Renamed'), host: related.host.toUpperCase() });
  const edited = await saved(s);
  assert.equal(edited.days.has('2025-05-02'), false);
  assert.equal(edited.days.get(date).minutes, 245);
});

test('partial, duplicate, impossible and oversized snapshots leave the last complete sheet intact', async () => {
  const s = storage();
  await H.configure(s, 'enable');
  const date = '2025-03-09';
  const rows = Array.from({ length: 150 }, (_, i) => shift(String(i), date, 2));
  assert.equal(await H.capture(s, observation('7', rows)), true);
  for (const bad of [
    { ...observation('7', [rows[0]]), complete: false },
    observation('7', [rows[0]], ' Unknown  JOB '),
    observation('7', [rows[0], null]),
    observation('7', [rows[0], rows[0]]),
    observation('7', [...rows, shift('extra', date, 1)]),
    ...[0, -2, 1441, 1.5, NaN].map(n => observation('7', [shift('x', date, n)])),
  ]) assert.equal(await H.capture(s, bad), false);
  assert.equal((await saved(s)).days.get(date).minutes, 300);
});

test('cap is distinct sheets by recency, not shifts, titles or visits', async () => {
  const s = storage();
  await H.configure(s, 'enable');
  const save = i => H.capture(s, observation(String(i), [shift(String(i), '2025-07-05', i + 1)]));
  for (let i = 0; i < 160; i++) await save(i);
  await save(0);
  await save(160);
  const records = Object.keys(s.data).filter(id => id.startsWith(H.PREFIX));
  assert.equal(records.length, 160);
  assert.equal((await saved(s)).days.get('2025-07-05').minutes, 161 * 162 / 2 - 2);
});

test('queued clear and pause fence stale reads even after re-enabling; failed writes release the queue', async () => {
  const s = storage();
  const first = await H.configure(s, 'enable');
  const item = observation('7', [shift('x', '2025-04-02', 10)]);
  const [savedFirst, , paused] = await Promise.all([
    H.capture(s, item, first.generation),
    H.configure(s, 'disable'),
    H.capture(s, item, first.generation),
  ]);
  assert.equal(savedFirst, true);
  assert.equal(paused, false);
  assert.equal((await saved(s)).days.size, 1);
  const active = await H.configure(s, 'enable');
  assert.equal(await H.capture(s, item, first.generation), false);
  const [, cleared, stale] = await Promise.all([
    H.capture(s, item, active.generation), H.configure(s, 'clear'), H.capture(s, item, active.generation),
  ]);
  assert.equal(stale, false);
  assert.equal(cleared.enabled, true);
  assert.equal((await saved(s)).days.size, 0);
  const set = s.set;
  s.set = async () => { throw new Error('quota'); };
  await assert.rejects(H.capture(s, item, cleared.generation), /quota/);
  s.set = set;
  assert.equal(await H.capture(s, item, cleared.generation), true);
  assert.equal((await saved(s)).days.get('2025-04-02').minutes, 10);
});

test('job and year scopes preserve all-time bounds; Sunday weeks and months use only filtered shifts', async () => {
  const s = storage();
  await H.configure(s, 'enable');
  await H.capture(s, observation('__proto__', [
    shift('a', '2024-12-31', 120), shift('b', '2025-01-01', 60),
    shift('c', '2025-01-04', 45), shift('d', '2025-01-05', 105),
    shift('e', '2025-03-09', 20),
  ], '__proto__'));
  await H.capture(s, observation('constructor', [shift('a', '2025-01-01', 90)], 'constructor'));
  const all = await saved(s);
  const [job] = all.days.get('2024-12-31').jobs.keys();
  assert.equal(H.filterHistory(all).allTime, 440);
  const view = H.filterHistory(all, job, '2025');
  assert.equal(view.allTime, 350);
  assert.equal(view.first, '2024-12-31');
  assert.equal(view.last, '2025-03-09');
  assert.equal(view.total, 230);
  assert.equal(view.days.size, 4);
  assert.equal(view.days.get('2025-01-01').minutes, 60);
  assert.equal(view.weeks.get('2024-12-29'), 105);
  assert.equal(view.weeks.get('2025-01-05'), 105);
  assert.equal(view.months.get('2025-01'), 210);
  assert.equal(view.busiest, '2024-12-29');
  const empty = H.filterHistory(all, job, '2023');
  assert.equal(empty.days.size, 0);
  assert.equal(empty.allTime, 350);
  assert.equal(empty.busiest, '');
});

test('CSV is ordered and filtered by job and year, quotes cells and neutralizes spreadsheet formulas', async () => {
  const s = storage();
  await H.configure(s, 'enable');
  const item = { ...observation('1', [
    shift('x', '2025-02-01', 50), shift('y', '2025-01-02', 60),
    shift('z', '2025-01-02', 30), shift('o', '2024-02-01', 15),
  ], '  =SUM(1,2) \"Desk\"'), hireId: '+123' };
  await H.capture(s, item);
  await H.capture(s, observation('2', [shift('x', '2025-02-01', 90)], 'Other'));
  const all = await saved(s);
  const [job] = all.days.get('2025-01-02').jobs.keys();
  const csv = H.toCSV(H.filterHistory(all, job, '2025'));
  const fields = `\"${item.host}\",\"'=SUM(1,2) \"\"Desk\"\"\",\"'+123\"`;
  assert.equal(csv, `Date,Campus,Job,Hire ID,Minutes\r\n\"2025-01-02\",${fields},\"90\"\r\n\"2025-02-01\",${fields},\"50\"\r\n`);
  for (const prefix of ['-', '+', '@', '\t=', '\u200b@', '＝']) {
    await H.capture(s, observation('1', [shift('x', '2025-01-02', 10)], prefix + 'formula'));
    assert.ok(H.toCSV(await saved(s)).includes(`\"'${prefix.trim()}formula\"`));
  }
});

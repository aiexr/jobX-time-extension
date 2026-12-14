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

const backupDay = '2024-02-29';
const backupSheet = (tsId, minutes = 60) => ({
  host: 'north.campus', tsId, jobTitle: 'Lab', hireId: 'A',
  shifts: [shift(`${backupDay}|9:00am|10:00am|1`, backupDay, minutes)],
});
const backupText = (...snapshots) => JSON.stringify({ format: 'jobx-history', version: 1, snapshots });

test('backup contains only retained current-epoch snapshots in precedence order, not local keys or metadata', async () => {
  const s = storage();
  const { epoch } = await H.configure(s, 'enable');
  for (const id of ['one', 'two']) await H.capture(s, { ...backupSheet(id), complete: true });
  await H.capture(s, { ...backupSheet('one', 35), complete: true });
  const current = s.data[H.PREFIX + 'north.campus|one'];
  current.extra = 'omit';
  current.shifts[0].extra = 'omit';
  s.data[H.PREFIX + 'older'] = { ...current, time: 1, jobTitle: 'Older' };
  s.data[H.PREFIX + 'cleared'] = { ...current, epoch: 'old', sheet: 'north.campus|removed' };
  s.data.timesheets = { cached: {} };
  s.data.wagesByJob = { lab: {} };
  await H.configure(s, 'disable');
  const text = H.backupJSON(s.data);
  assert.deepEqual(JSON.parse(text), JSON.parse(backupText(backupSheet('one', 35), backupSheet('two'))));
  assert.equal(H.summarize(s.data, epoch).days.get(backupDay).minutes, 35);

  const fresh = storage();
  const preview = H.previewRestore(fresh.data, text);
  assert.equal(preview.shifts, 1);
  assert.equal(await H.restore(fresh, text, preview.revision), 2);
  assert.equal(Object.hasOwn(fresh.data, H.SETTINGS), false);
  assert.equal(H.summarize(fresh.data).days.get(backupDay).minutes, 35);
  assert.equal(H.backupJSON(fresh.data), text);
  await H.configure(fresh, 'enable');
  assert.equal((await saved(fresh)).days.get(backupDay).minutes, 35);
  await H.configure(fresh, 'clear');
  assert.equal((await saved(fresh)).days.size, 0);
});

test('restore preserves local sheets and overlapping clocks, distinct occurrences and hires; repeating is a no-op', async () => {
  const s = storage();
  await H.configure(s, 'enable');
  await H.capture(s, { ...backupSheet('same', 40), complete: true });
  await H.configure(s, 'disable');
  s.data.timesheets = { cache: { byDay: {} } };
  s.data.wagesByJob = { lab: { hourlyWage: 10 } };
  s.data.public = { enabled: false };
  const before = structuredClone(s.data);
  const text = backupText(
    { ...backupSheet('same', 20), host: 'NORTH.CAMPUS', jobTitle: 'Renamed' },
    { ...backupSheet('other'), jobTitle: '  LAB ', shifts: [
      shift('09:00 AM | 10:00 AM | 1', backupDay, 60),
      shift('09:00 AM | 10:00 AM | 2', backupDay, 25),
    ] },
    { ...backupSheet('__proto__', 10), hireId: 'B', jobTitle: 'constructor' },
    { ...backupSheet('same', 15), host: 'south.campus' },
    { ...backupSheet('second', 30), hireId: 'C' },
  );
  const p = H.previewRestore(s.data, text);
  assert.deepEqual([p.adding, p.conflicts, p.overLimit], [4, 1, 0]);
  assert.equal(await H.restore(s, text, p.revision), 4);
  for (const [key, value] of Object.entries(before)) assert.deepEqual(s.data[key], value);
  assert.equal((await saved(s)).days.get(backupDay).minutes, 40 + 25 + 10 + 15 + 30);
  assert.equal(Object.hasOwn(s.data, H.PREFIX + 'north.campus|__proto__'), true);
  const repeated = H.previewRestore(s.data, text);
  assert.equal(repeated.adding, 0);
  s.set = async () => assert.fail('a repeated restore must not write');
  assert.equal(await H.restore(s, text, repeated.revision), 0);
});

test('restore validates the entire versioned file twice and never writes malformed or oversized data', async () => {
  const s = storage();
  let writes = 0;
  s.set = async () => { writes++; };
  const good = backupSheet('good');
  const other = backupSheet('other');
  const row = other.shifts[0];
  const revision = H.previewRestore(s.data, backupText(good)).revision;
  const malformed = [
    null, {}, [], { ...other, host: 'bad..campus' }, { ...other, host: 'a'.repeat(254) },
    { ...other, tsId: 1 }, { ...other, tsId: ' ' }, { ...other, tsId: 'bad|id' },
    { ...other, tsId: 'a'.repeat(257) }, { ...other, jobTitle: 'Unknown job' },
    { ...other, jobTitle: 'x'.repeat(513) }, { ...other, hireId: {} }, { ...other, hireId: '\u0000' },
    { ...other, key: 'timesheets' }, { ...other, time: 99 }, { ...other, epoch: 'foreign' },
    { ...other, ['__proto__']: { polluted: true } }, { ...other, shifts: [] },
    { ...other, shifts: Array(151).fill(row) }, { ...other, shifts: [row, { ...row, id: '09:00 AM|10:00 AM|1' }] },
    { ...good, host: 'NORTH.CAMPUS', tsId: ' good ' },
    ...[null, { ...row, constructor: {} }, { ...row, dateKey: '2025-02-29', id: '9:00am|10:00am|1' },
      { ...row, dateKey: '2024-02-28' }, { ...row, id: '13:00am|10:00am|1' }, { ...row, id: '9:00am|10:00am|2' },
      { ...row, id: ' '.repeat(241) + row.id }, ...[0, 1441, 1.2, '60', false].map(minutes => ({ ...row, minutes })),
    ].map(bad => ({ ...other, shifts: [bad] })),
  ];
  const file = JSON.parse(backupText(good));
  const invalid = [
    null, file, '', 'not json', '{', 'null', '[]', '{}', backupText(), JSON.stringify({ snapshots: [good] }),
    ...[{ version: undefined }, { version: '1' }, { version: 2 }, { format: 'other' },
      { ['__proto__']: { polluted: true } }, { historySettings: {} }, { wagesByJob: {} },
    ].map(change => JSON.stringify({ ...file, ...change })),
    ...malformed.map(item => backupText(good, item)),
    backupText(...Array.from({ length: 161 }, (_, i) => backupSheet(String(i)))),
    backupText(good).padEnd(H.MAX_BACKUP_BYTES + 1),
  ];
  for (const text of invalid) {
    assert.throws(() => H.previewRestore(s.data, text), /Invalid or unsupported/);
    await assert.rejects(H.restore(s, text, revision), /Invalid or unsupported/);
  }
  assert.equal(writes, 0);
  assert.equal(Object.hasOwn(Object.prototype, 'polluted'), false);
});

test('backup limits count UTF-8 bytes; full sheets fit and the newest missing sheets fill only free slots', async () => {
  const s = storage();
  const full = { ...backupSheet('newest'), jobTitle: 'Café', shifts: Array.from({ length: 150 }, (_, i) =>
    shift(`9:00am|10:00am|${i + 1}`, backupDay, 1)) };
  const text = backupText(full, backupSheet('older'));
  const atLimit = text + ' '.repeat(H.MAX_BACKUP_BYTES - Buffer.byteLength(text));
  assert.equal(H.previewRestore({}, atLimit).shifts, 151);
  assert.throws(() => H.previewRestore({}, atLimit + ' '), /Invalid or unsupported/);
  const initial = backupText(...Array.from({ length: 159 }, (_, i) => backupSheet(String(i))));
  await H.restore(s, initial, H.previewRestore(s.data, initial).revision);
  const preview = H.previewRestore(s.data, text);
  assert.deepEqual([preview.adding, preview.overLimit], [1, 1]);
  await H.restore(s, text, preview.revision);
  const retained = JSON.parse(H.backupJSON(s.data)).snapshots;
  assert.equal(retained.length, 160);
  assert.equal(retained.at(-1).tsId, 'newest');
  assert.equal(retained.at(-1).shifts.length, 150);
  assert.equal(H.previewRestore(s.data, text).adding, 0);
});

test('queued captures, clears and restores invalidate stale previews; a quota failure releases the queue', async () => {
  const s = storage();
  await H.configure(s, 'enable');
  const text = backupText(backupSheet('one'));
  const preview = () => H.previewRestore(s.data, text).revision;
  const beforeCapture = preview();
  await Promise.all([
    H.capture(s, { ...backupSheet('local'), complete: true }),
    assert.rejects(H.restore(s, text, beforeCapture), /History changed/),
  ]);
  const beforeClear = preview();
  await Promise.all([
    H.configure(s, 'clear'),
    assert.rejects(H.restore(s, text, beforeClear), /History changed/),
  ]);
  assert.equal((await saved(s)).days.size, 0);
  const set = s.set;
  s.set = async () => { throw new Error('quota'); };
  const revision = preview();
  await assert.rejects(H.restore(s, text, revision), /quota/);
  s.set = set;
  assert.equal(await H.restore(s, text, revision), 1);
  await assert.rejects(H.restore(s, text, revision), /History changed/);
  assert.equal((await saved(s)).days.get(backupDay).minutes, 60);
});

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

test('weekly CSV groups observed days once, sorts Sunday starts and clips the selected year and job', async () => {
  const s = storage();
  await H.configure(s, 'enable');
  await H.capture(s, observation('lab', [
    shift('lab-jan5', '2025-01-05', 40), shift('lab-jan4', '2025-01-04', 75),
    shift('lab-dec29', '2024-12-29', 25),
  ], '=Lab'));
  await H.capture(s, observation('desk', [shift('desk-jan4', '2025-01-04', 30)], '@Desk'));
  const all = await saved(s);
  const header = 'Week starting Sunday,Observed days,Minutes';
  assert.equal(H.toWeeklyCSV(H.filterHistory(all)), [
    header, '"2024-12-29","2","130"', '"2025-01-05","1","40"', '',
  ].join('\r\n'));
  assert.equal(H.toWeeklyCSV(H.filterHistory(all, '', '2025')), [
    header, '"2024-12-29","1","105"', '"2025-01-05","1","40"', '',
  ].join('\r\n'));
  const desk = [...all.jobs].find(([, value]) => value.title === '@Desk')[0];
  assert.equal(H.toWeeklyCSV(H.filterHistory(all, desk, '2025')), [
    header, '"2024-12-29","1","30"', '',
  ].join('\r\n'));
  assert.equal(H.toWeeklyCSV(H.filterHistory(all, desk, '2024')), header + '\r\n');
});

test('full retained history round-trips at maximum capacity without changing counts or adding settings', async () => {
  const source = storage();
  const maximum = Array.from({ length: H.MAX_OBSERVATIONS }, (_, n) => ({
    ...backupSheet(`snapshot-${n}`),
    // Different hires distinguish even identical clock ranges.
    hireId: `hire-${n}`,
    shifts: Array.from({ length: H.MAX_SHIFTS }, (_, i) =>
      shift(`${backupDay}|9:00am|10:00am|${i + 1}`, backupDay, n % 2 + 1)),
  }));
  const fixture = backupText(...maximum);
  const staged = H.previewRestore(source.data, fixture);
  assert.equal(staged.adding, H.MAX_OBSERVATIONS);
  await H.restore(source, fixture, staged.revision);
  const exported = H.backupJSON(source.data);
  assert.ok(Buffer.byteLength(exported) < H.MAX_BACKUP_BYTES);
  const destination = storage();
  const preview = H.previewRestore(destination.data, exported);
  assert.equal(preview.shifts, H.MAX_OBSERVATIONS * H.MAX_SHIFTS);
  await H.restore(destination, exported, preview.revision);
  assert.deepEqual(H.summarize(destination.data), H.summarize(source.data));
  assert.equal(H.backupJSON(destination.data), exported);
  assert.equal(destination.data[H.SETTINGS], undefined);
  assert.equal(destination.data[H.RETENTION], undefined);
});

test('only a new capture at capacity records retention loss, scoped to this history', async () => {
  const s = storage();
  const fixture = backupText(...Array.from({ length: H.MAX_OBSERVATIONS }, (_, i) => backupSheet(String(i))));
  await H.restore(s, fixture, H.previewRestore(s.data, fixture).revision);
  const { epoch } = await H.configure(s, 'enable');
  const summary = () => H.summarize(s.data, s.data[H.SETTINGS].epoch);
  assert.equal(summary().sheetCount, H.MAX_OBSERVATIONS);
  assert.equal(summary().trimmed, false);
  await H.capture(s, { ...backupSheet('20'), complete: true }, undefined, { recoverable: true });
  assert.equal(summary().trimmed, false, 'updating an existing sheet is not displacement');
  const extra = { ...backupSheet('overflow', 90), complete: true };
  await H.capture(s, extra, undefined, { recoverable: true });
  assert.equal(summary().sheetCount, H.MAX_OBSERVATIONS);
  assert.equal(summary().trimmed, true);
  assert.deepEqual(s.data[H.RETENTION], { epoch });
  assert.equal(JSON.parse(H.backupJSON(s.data)).snapshots.some(sheet => sheet.tsId === '159'), false);
  assert.equal(H.backupJSON(s.data).includes(H.RETENTION), false);
  await H.configure(s, 'disable');
  assert.equal(summary().trimmed, true, 'pause preserves coverage');
  await H.configure(s, 'clear');
  assert.equal(summary().trimmed, false);
  assert.equal(summary().sheetCount, 0);
  assert.equal(s.data[H.RETENTION], undefined);
});

test('Payday detects nested and overnight overlaps but not shifts touching at a boundary', () => {
  const row = (date, clock) => ({ day: '2025-03-' + date, job: 'a', clock, sources: [{ sheet: 'a', minutes: 15 }] });
  const result = H.paydayRows([
    row('09', '11:59am|12:00pm|1'), row('09', '12:00pm|1:00pm|1'),
    row('08', '11:00pm|3:00am|1'), row('09', '12:05am|12:10am|1'),
    row('09', '1:05am|1:10am|1'), row('09', '3:00am|4:00am|1'),
  ]);
  assert.deepEqual(result.map(r => r.overlap), [true, true, true, false, false, false]);
  assert.equal(result.every(r => r.included && r.minutes === 15), true);
});

test('Payday keeps separate campuses, jobs, hires and repeated rows, including when all clocks match', async () => {
  const s = storage();
  await H.configure(s, 'enable');
  const first = backupSheet('shared');
  for (const snapshot of [first, { ...first, host: 'south.campus' },
    { ...first, tsId: 'other', hireId: 'B' }, { ...first, tsId: 'unknown', hireId: '' },
    { ...first, tsId: 'desk', jobTitle: 'Desk', shifts: [
      ...first.shifts, shift('9:00am|10:00am|2', backupDay, 60),
    ] }]) {
    await H.capture(s, { ...snapshot, complete: true });
  }
  const data = await saved(s);
  const rows = H.paydayRows(data.shifts);
  assert.equal(data.jobs.size, 5);
  assert.equal(rows.length, 6);
  assert.ok(rows.every(row => row.overlap && row.included));
  assert.equal(rows.reduce((n, row) => n + row.minutes, 0), data.days.get(backupDay).minutes);
});

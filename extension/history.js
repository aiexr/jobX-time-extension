/* Local history is deliberately separate from the rolling timesheets cache. */
(function (root) {
  const PREFIX = 'history:observation:';
  const SETTINGS = 'historySettings';
  const RETENTION = 'historyRetention';
  const WEEKLY_GOAL = 'weeklyGoalMinutes';
  const MAX_OBSERVATIONS = 160;
  const MAX_SHIFTS = 150;
  const MAX_BACKUP_BYTES = 4 * 1024 * 1024;
  const BACKUP_FORMAT = 'jobx-history';
  // Before the first capture preference, restored sheets need a namespace
  // without creating settings. First opt-in keeps it; clear always rotates it.
  const INITIAL_EPOCH = 'initial';

  // All extension writes enter through the single MV3 worker. A failed operation
  // rejects its own caller, but must not block subsequent writes.
  let pending = Promise.resolve();
  function enqueueWrite(operation) {
    const result = pending.then(operation);
    pending = result.catch(() => {});
    return result;
  }

  function validGoalMinutes(minutes) {
    // The smallest two-decimal hour step that represents whole minutes is 0.05.
    return Number.isInteger(minutes) && minutes > 0 && minutes <= 168 * 60 && minutes % 3 === 0;
  }

  function parseGoalHours(hours, allowZero = false) {
    if (typeof hours !== 'string' || !/^(?:\d{1,3}|\d{0,3}\.\d{1,2})$/.test(hours)) return null;
    const value = Number(hours);
    if (allowZero && value === 0) return 0;
    const minutes = Math.round(value * 60);
    return validGoalMinutes(minutes) && minutes / 60 === value ? minutes : null;
  }

  function saveWeeklyGoal(storage, hours) {
    return enqueueWrite(async () => {
      if (hours === '') {
        await storage.remove(WEEKLY_GOAL);
        return null;
      }
      const minutes = parseGoalHours(hours);
      if (minutes === null) {
        throw new Error('Enter 0.05–168 hours in steps of 0.05, or leave blank.');
      }
      await storage.set({ [WEEKLY_GOAL]: minutes });
      return minutes;
    });
  }

  function localDay(value) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
    const [y, m, d] = value.split('-').map(Number);
    const date = new Date(y, m - 1, d);
    return date.getFullYear() === y && date.getMonth() === m - 1 && date.getDate() === d ? value : null;
  }

  function normalize(text) {
    return String(text || '').trim().replace(/\s+/g, ' ');
  }

  function jobKey(title) {
    const name = normalize(title).toLowerCase();
    return name && name !== 'unknown job' ? name : null;
  }

  function sheetKey(host, id) {
    if (typeof host !== 'string' || !/^[a-z0-9.-]+$/i.test(host) || !String(id || '').trim()) return null;
    return `${host.toLowerCase()}|${String(id).trim()}`;
  }

  // Older observations include display formatting in their clock strings.
  // Retain the occurrence ordinal so two matching rows on one sheet survive.
  function shiftKey(id) {
    return normalize(id).toLowerCase().replace(/\s*\|\s*/g, '|').replace(/\b0?(\d{1,2}):([0-5]\d)\s*([ap]m)\b/g, '$1:$2$3');
  }

  function cleanObservation(input) {
    if (!input || input.complete !== true || !Array.isArray(input.shifts) || !input.shifts.length || input.shifts.length > MAX_SHIFTS) return null;
    const sheet = sheetKey(input.host, input.tsId);
    const job = jobKey(input.jobTitle);
    if (!sheet || !job) return null;
    const shifts = [];
    const seen = new Set();
    for (const shift of input.shifts) {
      if (!shift || typeof shift.id !== 'string') return null;
      const day = localDay(shift.dateKey);
      const minutes = shift.minutes;
      const id = shiftKey(shift.id);
      const key = `${day}|${id}`;
      if (!day || !id || id.length > 240 || !Number.isInteger(minutes) || minutes <= 0 || minutes > 1440 || seen.has(key)) return null;
      seen.add(key);
      shifts.push({ id, dateKey: day, minutes });
    }
    const observation = { sheet, job, jobTitle: normalize(input.jobTitle), hireId: normalize(input.hireId), shifts };
    const start = localDay(input.confirmedStart);
    if (start && start === weekStart(start)) {
      const end = addDays(start, 13);
      if (shifts.every(row => row.dateKey >= start && row.dateKey <= end)) observation.confirmedStart = start;
    }
    return observation;
  }

  function latest(records, epoch) {
    const bySheet = new Map();
    for (const [key, record] of Object.entries(records)) {
      if (!key.startsWith(PREFIX) || !record || record.epoch !== epoch) continue;
      const previous = bySheet.get(record.sheet);
      if (!previous || record.time > previous.time || (record.time === previous.time && key > previous.key)) {
        bySheet.set(record.sheet, { ...record, key });
      }
    }
    return [...bySheet.values()].sort((a, b) => b.time - a.time || (a.key < b.key) - (a.key > b.key)).slice(0, MAX_OBSERVATIONS);
  }

  function summarize(records, epoch = INITIAL_EPOCH) {
    const sheets = latest(records, epoch);
    return {
      ...summarizeSheets(sheets),
      sheetCount: sheets.length,
      trimmed: records[RETENTION]?.epoch === epoch,
    };
  }

  function summarizeSheets(sheets) {
    const days = new Map();
    const jobs = new Map();
    const periods = [];
    const shifts = [];
    const seen = new Map();
    // Newest sheet wins if the same shift is also listed on a related sheet.
    for (const record of sheets) {
      const host = record.sheet.split('|', 1)[0].toLowerCase();
      const sheet = record.sheet.slice(host.length + 1);
      const hire = record.hireId || '';
      const job = JSON.stringify([host, jobKey(record.jobTitle), hire]);
      // Older sheets and v1 backups have no heading. Only two consecutive
      // weeks on the same sheet uniquely determine a fortnight.
      const weeks = [...new Set(record.shifts.map(row => weekStart(row.dateKey)))].sort();
      const start = record.confirmedStart ||
        (weeks.length === 2 && addDays(weeks[0], 7) === weeks[1] && weeks[0]);
      if (start) periods.push({ job, start });
      for (const shift of record.shifts) {
        const clock = clockKey(shift);
        const id = `${job}|${shift.dateKey}|${clock}`;
        // Keep other copies available to Payday without changing History totals.
        const source = { sheet, minutes: shift.minutes };
        if (seen.has(id)) {
          seen.get(id).sources.push(source);
          continue;
        }
        const row = { job, day: shift.dateKey, minutes: shift.minutes, clock, sources: [source] };
        seen.set(id, row);
        shifts.push(row);
        if (!jobs.has(job)) jobs.set(job, { title: record.jobTitle, host, hire });
        const day = days.get(shift.dateKey) || { minutes: 0, jobs: new Map() };
        day.minutes += shift.minutes;
        day.jobs.set(job, (day.jobs.get(job) || 0) + shift.minutes);
        days.set(shift.dateKey, day);
      }
    }
    return { days, jobs, periods, shifts, shiftCount: seen.size };
  }

  function calendarKey(date) {
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  }

  function weekStart(key) {
    const date = new Date(`${key}T12:00:00`);
    date.setDate(date.getDate() - date.getDay());
    return calendarKey(date);
  }

  function addDays(key, count) {
    const date = new Date(key + 'T12:00:00');
    date.setDate(date.getDate() + count);
    return calendarKey(date);
  }

  function filterHistory(data, scope = '', year = '') {
    const days = new Map();
    const weeks = new Map();
    const months = new Map();
    const periods = new Map();
    for (const { job, start } of data.periods || []) {
      if (scope && scope !== job) continue;
      for (const week of [start, addDays(start, 7)]) {
        // Different jobs can have different pay cycles.
        periods.set(week, periods.has(week) && periods.get(week) !== start ? null : start);
      }
    }
    for (const [week, start] of periods) {
      if (!start || periods.get(start) !== start || periods.get(addDays(start, 7)) !== start) periods.delete(week);
    }
    let allTime = 0, total = 0, first = '', last = '', busiest = '';
    let firstDay = '', lastDay = '';
    for (const [key, day] of data.days) {
      const minutes = scope ? day.jobs.get(scope) : day.minutes;
      if (!minutes) continue;
      allTime += minutes;
      if (!first || key < first) first = key;
      if (key > last) last = key;
      if (year && !key.startsWith(year)) continue;
      if (!firstDay || key < firstDay) firstDay = key;
      if (key > lastDay) lastDay = key;
      days.set(key, scope ? { minutes, jobs: new Map([[scope, minutes]]) } : day);
      total += minutes;
      const week = weekStart(key);
      const month = key.slice(0, 7);
      weeks.set(week, (weeks.get(week) || 0) + minutes);
      months.set(month, (months.get(month) || 0) + minutes);
    }
    for (const [week, minutes] of weeks) {
      if (!busiest || minutes > weeks.get(busiest) || (minutes === weeks.get(busiest) && week < busiest)) busiest = week;
    }
    return { days, jobs: data.jobs, year, allTime, total, first, last, firstDay, lastDay, periods, weeks, months, busiest };
  }

  function csvCell(value) {
    let text = String(value);
    if (/^[\s\p{Cc}\p{Cf}]*[=+@\-＝＋＠－]/u.test(text) || /^[\t\r\n]/.test(text)) text = "'" + text;
    return `"${text.replace(/"/g, '""')}"`;
  }

  function clockMinutes(time) {
    const match = /^(1[0-2]|[1-9]):([0-5]\d)([ap])m$/.exec(time);
    if (!match) return null;
    return ((Number(match[1]) % 12) + (match[3] === 'p' ? 12 : 0)) * 60 + Number(match[2]);
  }

  // The selected dates and job are already scoped. Start with exactly what
  // History counts; overlapping times alone never mean two shifts are one.
  function paydayRows(shifts) {
    const rows = [];
    for (const { day, job, clock, sources } of shifts) {
      const [from, to] = clock.split('|').map(clockMinutes);
      // Use civil minutes, not the current device's time zone. Never
      // recompute paid minutes from wall time (breaks, DST, corrections).
      const midnight = Date.parse(day + 'T00:00:00Z') / 60000;
      const known = from != null && to != null;
      const start = midnight + (known ? from : 0);
      const end = midnight + (known ? to + (to <= from ? 1440 : 0) : 1440);
      sources.forEach(({ sheet, minutes }, index) => {
        rows.push({ day, job, clock, sheet, minutes, start, end, included: index === 0,
          span: known && from !== to ? end - start : null,
          overlap: sources.length > 1, copy: index > 0 });
      });
    }
    rows.sort((a, b) => a.start - b.start || a.end - b.end);
    // Carry the furthest-ending shift so nested intervals are caught too.
    let furthest;
    for (const row of rows) {
      if (furthest && row.start < furthest.end) row.overlap = furthest.overlap = true;
      if (!furthest || row.end > furthest.end) furthest = row;
    }
    return rows;
  }

  function paydayCSV(rows, jobs, rates) {
    const lines = ['Date,Job,Start,End,Minutes,Hourly rate (USD)'];
    for (const { day, job, clock, minutes } of rows) {
      const [start, end] = clock.split('|');
      const cents = rates.get(job);
      const wage = cents == null ? '' : (cents / 100).toFixed(2);
      lines.push([day, jobs.get(job).title, start, end, minutes, wage].map(csvCell).join(','));
    }
    return lines.join('\r\n') + '\r\n';
  }

  function toCSV({ days, jobs }) {
    const rows = ['Date,Campus,Job,Hire ID,Minutes'];
    for (const key of [...days.keys()].sort()) {
      for (const [job, minutes] of [...days.get(key).jobs].sort(([a], [b]) => a.localeCompare(b))) {
        const { host, title, hire } = jobs.get(job);
        rows.push([key, host, title, hire, minutes].map(csvCell).join(','));
      }
    }
    return rows.join('\r\n') + '\r\n';
  }

  function toWeeklyCSV({ days, weeks }) {
    const rows = ['Week starting Sunday,Observed days,Minutes'];
    const daysPerWeek = new Map();
    for (const key of days.keys()) {
      const week = weekStart(key);
      daysPerWeek.set(week, (daysPerWeek.get(week) || 0) + 1);
    }
    for (const week of [...weeks.keys()].sort()) {
      rows.push([week, daysPerWeek.get(week), weeks.get(week)].map(csvCell).join(','));
    }
    return rows.join('\r\n') + '\r\n';
  }

  // The parser includes the day in the ID; older clocks may omit it.
  function clockKey(shift) {
    const id = shiftKey(shift.id);
    return id.startsWith(shift.dateKey + '|') ? id.slice(shift.dateKey.length + 1) : id;
  }

  function exactFields(value, names) {
    return value !== null && typeof value === 'object' && !Array.isArray(value) &&
      Object.keys(value).length === names.length && names.every(name => Object.hasOwn(value, name));
  }

  function validText(value, limit) {
    return typeof value === 'string' && value.length <= limit && !/[\p{Cc}\p{Cs}]/u.test(value);
  }

  function invalidBackup() {
    throw new Error('Invalid or unsupported JobX history backup.');
  }

  function validateSnapshot(snapshot) {
    const { host, tsId, jobTitle, hireId, shifts } = snapshot;
    if (!validText(host, 253) || !host.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label)) ||
        !validText(tsId, 256) || tsId.includes('|') || !validText(jobTitle, 512) || !validText(hireId, 256) ||
        !Array.isArray(shifts) || !shifts.length || shifts.length > MAX_SHIFTS) invalidBackup();

    const occurrences = new Map();
    for (const shift of shifts) {
      if (!exactFields(shift, ['id', 'dateKey', 'minutes']) || !validText(shift.id, 240) ||
          typeof shift.dateKey !== 'string' || shift.dateKey.length !== 10 || shift.dateKey[0] === '0') invalidBackup();
      const clock = clockKey(shift);
      const match = /^((?:[1-9]|1[0-2]):[0-5]\d[ap]m\|(?:[1-9]|1[0-2]):[0-5]\d[ap]m)\|([1-9]\d{0,2})$/.exec(clock);
      if (!match) invalidBackup();
      const key = `${shift.dateKey}|${match[1]}`;
      const count = (occurrences.get(key) || 0) + 1;
      if (Number(match[2]) !== count) invalidBackup();
      occurrences.set(key, count);
    }
    const observation = cleanObservation({ host, tsId, jobTitle, hireId, shifts, complete: true });
    if (!observation) invalidBackup();
    return observation;
  }

  function checkBackupSize(text) {
    if (typeof text !== 'string' || !text.length || text.length > MAX_BACKUP_BYTES ||
        new TextEncoder().encode(text).byteLength > MAX_BACKUP_BYTES) invalidBackup();
  }

  function backupJSON(records) {
    const retained = latest(records, records[SETTINGS]?.epoch ?? INITIAL_EPOCH);
    if (!retained.length) invalidBackup();
    const snapshots = retained.map(record => {
      const separator = record.sheet.indexOf('|');
      if (separator < 1) invalidBackup();
      const host = record.sheet.slice(0, separator);
      const tsId = record.sheet.slice(separator + 1);
      const { jobTitle, hireId, shifts } = validateSnapshot({
        host, tsId, jobTitle: record.jobTitle, hireId: record.hireId || '',
        shifts: record.shifts.map(({ id, dateKey, minutes }) => ({ id, dateKey, minutes })),
      });
      return { host, tsId, jobTitle, hireId, shifts };
    });
    // Array order carries recency. Never export storage keys, clocks of
    // observation, epochs, settings or any other fields from local storage.
    const text = JSON.stringify({ format: BACKUP_FORMAT, version: 1, snapshots });
    checkBackupSize(text);
    return text;
  }

  function parseBackup(text) {
    checkBackupSize(text);
    let file;
    try { file = JSON.parse(text); }
    catch { invalidBackup(); }
    if (!exactFields(file, ['format', 'version', 'snapshots']) || file.format !== BACKUP_FORMAT || file.version !== 1 ||
        !Array.isArray(file.snapshots) || !file.snapshots.length || file.snapshots.length > MAX_OBSERVATIONS) invalidBackup();
    const seen = new Set();
    return file.snapshots.map(snapshot => {
      if (!exactFields(snapshot, ['host', 'tsId', 'jobTitle', 'hireId', 'shifts'])) invalidBackup();
      const observation = validateSnapshot(snapshot);
      if (seen.has(observation.sheet)) invalidBackup();
      seen.add(observation.sheet);
      return observation;
    });
  }

  function restorePlan(records, sheets) {
    const config = records[SETTINGS];
    const epoch = config?.epoch ?? INITIAL_EPOCH;
    const local = latest(records, epoch);
    const known = new Set(local.map(record => record.sheet));
    const additions = [];
    let conflicts = 0;
    for (const sheet of sheets) {
      if (known.has(sheet.sheet)) conflicts++;
      else if (local.length + additions.length < MAX_OBSERVATIONS) additions.push(sheet);
    }
    // Captures advance the newest time, restores increase the count, and
    // configuration changes rotate generation, including clear and pause.
    const revision = JSON.stringify([epoch, config?.generation, local.length, local[0]?.time]);
    return { additions, conflicts, revision, epoch, oldest: local.at(-1)?.time };
  }

  function previewRestore(records, text) {
    const sheets = parseBackup(text);
    const { additions, conflicts, revision } = restorePlan(records, sheets);
    const { days, jobs, shiftCount } = summarizeSheets(sheets);
    let first = '', last = '';
    for (const day of days.keys()) {
      if (!first || day < first) first = day;
      if (day > last) last = day;
    }
    return {
      revision, sheets: sheets.length, jobs: jobs.size, shifts: shiftCount, days: days.size, first, last,
      adding: additions.length, conflicts, overLimit: sheets.length - conflicts - additions.length,
    };
  }

  function restore(storage, text, revision) {
    return enqueueWrite(async () => {
      const sheets = parseBackup(text);
      const records = await storage.get(null);
      const plan = restorePlan(records, sheets);
      if (revision !== plan.revision) throw new Error('History changed. Preview the file again.');
      if (!plan.additions.length) return 0;
      // Put imports below every local sheet, preserving file order even for
      // overlaps. A single set commits the batch without removing local data.
      let time = plan.oldest ?? Date.now() * 1000;
      const batch = Object.create(null);
      for (const observation of plan.additions) {
        batch[PREFIX + observation.sheet] = { ...observation, epoch: plan.epoch, time: --time };
      }
      await storage.set(batch);
      return plan.additions.length;
    });
  }

  function capture(storage, input, generation, { automatic = false, recoverable = false } = {}) {
    return enqueueWrite(async () => {
      const observation = cleanObservation(input);
      if (!observation) return false;
      // Production captures must be readable by the exact same strict
      // backup validator; the live pay-period parser remains independent.
      if (recoverable) {
        try {
          const [host, ...idParts] = observation.sheet.split('|');
          validateSnapshot({
            host, tsId: idParts.join('|'), jobTitle: observation.jobTitle,
            hireId: observation.hireId, shifts: observation.shifts,
          });
        } catch { return false; }
      }
      const all = await storage.get(null);
      const config = all[SETTINGS];
      if (!config?.enabled || !config.epoch || (generation !== undefined && generation !== config.generation)) return false;
      if (automatic && (config.automatic !== true || !generation)) return false;
      const previous = latest(all, config.epoch);
      // Persist the tie-breaker across worker restarts, including clock rollback.
      const time = Math.max(Date.now() * 1000, (previous[0]?.time || 0) + 1);
      const key = PREFIX + observation.sheet;
      const current = all[key];
      if (automatic && current?.epoch === config.epoch && current.jobTitle === observation.jobTitle &&
          current.confirmedStart === observation.confirmedStart &&
          current.hireId === observation.hireId && Array.isArray(current.shifts) && current.shifts.length === observation.shifts.length &&
          current.shifts.every((row, i) => {
            const next = observation.shifts[i];
            return row.id === next.id && row.dateKey === next.dateKey && row.minutes === next.minutes;
          })) return true;
      const batch = { [key]: { ...observation, epoch: config.epoch, generation: config.generation, time } };
      // Only a genuinely new sheet at the cap can evict a retained sheet.
      // Record a boolean scoped to this history epoch, never IDs or hours.
      if (previous.length === MAX_OBSERVATIONS && !previous.some(record => record.sheet === observation.sheet) &&
          all[RETENTION]?.epoch !== config.epoch) {
        batch[RETENTION] = { epoch: config.epoch };
      }
      await storage.set(batch);
      const keep = new Set([key]);
      for (const record of previous) {
        if (keep.size === MAX_OBSERVATIONS) break;
        if (record.sheet !== observation.sheet) keep.add(record.key);
      }
      const stale = Object.keys(all).filter(id => id.startsWith(PREFIX) && !keep.has(id));
      if (stale.length) await storage.remove(stale);
      return true;
    });
  }

  function configure(storage, action) {
    return enqueueWrite(async () => {
      const old = (await storage.get(SETTINGS))[SETTINGS];
      if (!['enable', 'disable', 'clear', 'enable-automatic', 'disable-automatic'].includes(action)) {
        throw new Error('Unsupported history setting.');
      }
      const clear = action === 'clear';
      const changingAutomatic = action.endsWith('-automatic');
      if (action === 'enable-automatic' && old?.enabled !== true) {
        throw new Error('Turn on saved history first.');
      }
      let epoch = clear ? null : old?.epoch;
      if (!clear && !epoch) {
        const all = await storage.get(null);
        if (Object.keys(all).some(key => key.startsWith(PREFIX) && all[key]?.epoch === INITIAL_EPOCH)) epoch = INITIAL_EPOCH;
      }
      const next = {
        enabled: clear || changingAutomatic ? old?.enabled === true : action === 'enable',
        automatic: action !== 'disable' && (changingAutomatic ? action === 'enable-automatic' : old?.automatic === true),
        epoch: epoch || crypto.randomUUID(),
        generation: crypto.randomUUID(),
      };
      await storage.set({ [SETTINGS]: next });
      if (clear) {
        const stale = Object.keys(await storage.get(null)).filter(key => key.startsWith(PREFIX) || key === RETENTION);
        if (stale.length) await storage.remove(stale);
      }
      return next;
    });
  }

  root.JobXHistory = {
    PREFIX, SETTINGS, RETENTION, WEEKLY_GOAL, MAX_OBSERVATIONS, MAX_SHIFTS, MAX_BACKUP_BYTES,
    validGoalMinutes, parseGoalHours, saveWeeklyGoal,
    localDay, calendarKey, weekStart, addDays, jobKey, sheetKey, cleanObservation, summarize, filterHistory, toCSV, toWeeklyCSV, paydayRows, paydayCSV,
    backupJSON, previewRestore, restore, capture, configure, enqueueWrite,
  };
  if (typeof module !== 'undefined') module.exports = root.JobXHistory;
})(typeof globalThis !== 'undefined' ? globalThis : this);

/* Local history is deliberately separate from the rolling timesheets cache. */
(function (root) {
  const PREFIX = 'history:observation:';
  const SETTINGS = 'historySettings';
  const MAX_OBSERVATIONS = 160;
  const MAX_SHIFTS = 150;

  // All extension writes enter through the single MV3 worker. A failed operation
  // rejects its own caller, but must not block subsequent writes.
  let pending = Promise.resolve();
  function enqueueWrite(operation) {
    const result = pending.then(operation);
    pending = result.catch(() => {});
    return result;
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
    return { sheet, job, jobTitle: normalize(input.jobTitle), hireId: normalize(input.hireId), shifts };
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

  function summarize(records, epoch) {
    const days = new Map();
    const jobs = new Map();
    const seen = new Set();
    // Newest sheet wins if the same shift is also listed on a related sheet.
    for (const record of latest(records, epoch)) {
      const host = record.sheet.split('|', 1)[0].toLowerCase();
      const hire = record.hireId || '';
      const job = JSON.stringify([host, jobKey(record.jobTitle), hire]);
      for (const shift of record.shifts) {
        const id = `${job}|${shift.dateKey}|${shiftKey(shift.id)}`;
        if (seen.has(id)) continue;
        seen.add(id);
        if (!jobs.has(job)) jobs.set(job, { title: record.jobTitle, host, hire });
        const day = days.get(shift.dateKey) || { minutes: 0, jobs: new Map() };
        day.minutes += shift.minutes;
        day.jobs.set(job, (day.jobs.get(job) || 0) + shift.minutes);
        days.set(shift.dateKey, day);
      }
    }
    return { days, jobs };
  }

  function calendarKey(date) {
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  }

  function weekStart(key) {
    const date = new Date(`${key}T12:00:00`);
    date.setDate(date.getDate() - date.getDay());
    return calendarKey(date);
  }

  function filterHistory(data, scope = '', year = '') {
    const days = new Map();
    const weeks = new Map();
    const months = new Map();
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
    return { days, jobs: data.jobs, year, allTime, total, first, last, firstDay, lastDay, weeks, months, busiest };
  }

  function csvCell(value) {
    let text = String(value);
    if (/^[\s\p{Cc}\p{Cf}]*[=+@\-＝＋＠－]/u.test(text) || /^[\t\r\n]/.test(text)) text = "'" + text;
    return `"${text.replace(/"/g, '""')}"`;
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

  function capture(storage, input, generation) {
    return enqueueWrite(async () => {
      const observation = cleanObservation(input);
      if (!observation) return false;
      const all = await storage.get(null);
      const config = all[SETTINGS];
      if (!config?.enabled || !config.epoch || (generation !== undefined && generation !== config.generation)) return false;
      const previous = latest(all, config.epoch);
      // Persist the tie-breaker across worker restarts, including clock rollback.
      const time = Math.max(Date.now() * 1000, (previous[0]?.time || 0) + 1);
      const key = PREFIX + observation.sheet;
      await storage.set({ [key]: { ...observation, epoch: config.epoch, generation: config.generation, time } });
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
      const clear = action === 'clear';
      const next = {
        enabled: clear ? old?.enabled === true : action === 'enable',
        epoch: clear || !old?.epoch ? crypto.randomUUID() : old.epoch,
        generation: crypto.randomUUID(),
      };
      await storage.set({ [SETTINGS]: next });
      if (clear) {
        const stale = Object.keys(await storage.get(null)).filter(key => key.startsWith(PREFIX));
        if (stale.length) await storage.remove(stale);
      }
      return next;
    });
  }

  root.JobXHistory = { PREFIX, SETTINGS, MAX_OBSERVATIONS, MAX_SHIFTS, localDay, calendarKey, weekStart, jobKey, sheetKey, cleanObservation, summarize, filterHistory, toCSV, capture, configure, enqueueWrite };
  if (typeof module !== 'undefined') module.exports = root.JobXHistory;
})(typeof globalThis !== 'undefined' ? globalThis : this);

// Saved Payday snapshots contain totals only. Never reconstruct a selection
// from today's wages, the History filters or a coincidentally matching total.
function initReconciliation(history, storage, formatHours, formatCurrency) {
  const panel = document.getElementById('reconcile');
  const el = name => document.getElementById('check-' + name);
  const period = el('period');
  const job = el('job');
  const stub = el('stub');
  const breaks = el('breaks');
  const hours = minutes => formatHours(minutes / 60);
  const money = cents => formatCurrency(cents / 100);
  let version = 0;
  let snapshots, saved, snapshot, totals;

  function difference(delta, format, reference) {
    if (!delta) return 'matches ' + reference;
    return 'is ' + format(Math.abs(delta)) + (delta > 0 ? ' above ' : ' below ') + reference;
  }

  // A hundredth of an hour is exactly 36 seconds. Avoid rounding a stub
  // to the nearest minute and reporting an exact match.
  function stubSeconds(text) {
    const clock = /^(\d{1,6}):([0-5]\d)$/.exec(text);
    if (clock) return Number(clock[1]) * 3600 + Number(clock[2]) * 60;
    const decimal = /^(\d{1,6})(?:\.(\d{1,2}))?$/.exec(text);
    return decimal ? Number(decimal[1]) * 3600 + Number((decimal[2] || '').padEnd(2, '0')) * 36 : null;
  }

  function duration(seconds) {
    const minutes = Math.floor(seconds / 60);
    return [minutes && hours(minutes), seconds % 60 && seconds % 60 + 's'].filter(Boolean).join(' ');
  }

  function compare() {
    if (!totals) return;
    const { minutes, span } = totals;
    const messages = [];
    const seconds = stubSeconds(stub.value.trim());
    const invalidStub = !!stub.value.trim() && seconds === null;
    stub.setAttribute('aria-invalid', String(invalidStub));
    if (invalidStub) messages.push('Use hours like 7.50 or 7:30.');
    else if (seconds !== null) {
      messages.push('Current saved time ' + difference(minutes * 60 - seconds, duration, 'stub hours') + '.');
    }
    const text = span === null ? '' : breaks.value.trim();
    const invalidBreaks = !!text && (!/^\d{1,8}$/.test(text) || Number(text) > span);
    breaks.setAttribute('aria-invalid', String(invalidBreaks));
    if (invalidBreaks) messages.push('Enter whole break minutes from 0 to ' + span + '.');
    else if (text && span !== null) {
      const net = span - Number(text);
      messages.push('Clock time less breaks (' + hours(net) + ') ' +
        difference(net - minutes, hours, 'current saved time') + '.');
    }
    el('result').textContent = messages.join(' ');
  }

  function resetCurrent() {
    totals = null;
    stub.value = breaks.value = '';
    el('current').hidden = true;
    el('days').replaceChildren();
    el('list').replaceChildren();
    for (const id of ['hours', 'clocks', 'day', 'result', 'caution']) el(id).textContent = '';
  }

  function reset() {
    version++;
    snapshots = saved = snapshot = null;
    el('calendar').checked = false;
    el('paycheck').textContent = '';
    resetCurrent();
    el('picker').hidden = el('snapshot').hidden = true;
    period.replaceChildren();
    job.replaceChildren();
    for (const id of ['notice', 'totals', 'gross', 'context']) el(id).textContent = '';
  }

  function jobLabel(key) {
    const { title, hire, host } = saved.jobs.get(key);
    return [title, hire, host].filter(Boolean).join(' · ');
  }

  function showDay(day, rows, button, focus) {
    for (const child of el('days').children) child.setAttribute('aria-pressed', String(child === button));
    el('day').textContent = day;
    const list = el('list');
    list.replaceChildren();
    for (const row of rows) {
      const item = document.createElement('li');
      const [start, end, occurrence] = row.clock.split('|');
      const description = [jobLabel(row.job), 'Sheet ' + row.sheet, end && start + '–' + end,
        Number(occurrence) > 1 && 'row ' + occurrence + ' at this time',
        hours(row.minutes) + (row.copy ? ' · older copy excluded' : ' counted'),
        row.overlap && !row.copy && 'check overlap or copy'];
      if (row.copy) item.classList.add('copy');
      if (row.span === null) description.push('clock span unclear');
      else if (row.minutes !== row.span) description.push('saved time ' +
        difference(row.minutes - row.span, hours, hours(row.span) + ' on clock'));
      item.textContent = description.filter(Boolean).join(' · ');
      list.append(item);
    }
    el('entries').scrollTop = 0;
    if (focus) el('entries').focus();
  }

  function renderDays(rows) {
    const days = new Map();
    for (const row of rows) {
      if (!days.has(row.day)) days.set(row.day, { rows: [], minutes: 0 });
      const day = days.get(row.day);
      day.rows.push(row);
      if (row.included) day.minutes += row.minutes;
    }
    for (const [day, group] of days) {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = day + ' · ' + hours(group.minutes);
      button.setAttribute('aria-controls', 'check-entries');
      button.addEventListener('click', () => showDay(day, group.rows, button, true));
      el('days').append(button);
    }
    const first = days.keys().next().value;
    showDay(first, days.get(first).rows, el('days').firstElementChild, false);
  }

  function selectJob() {
    resetCurrent();
    if (!snapshot) return;
    const warnings = [];
    if (saved.trimmed || snapshot.trimmed) warnings.push('Older sheets were dropped ' +
      (saved.trimmed && snapshot.trimmed ? 'in both views.' : saved.trimmed ? 'from current History.' : 'before saving this comparison.'));
    if (snapshot.overlaps) warnings.push('The original overlap choices weren’t saved.');
    const { start, end, oneJob } = snapshot;
    if (oneJob && !job.value && job.children.length > 1) {
      warnings.push('Choose the original job. The snapshot doesn’t identify it.');
    } else {
      // Check adjacent dates for overlaps but count the full shift on its recorded date.
      const before = new Date(Date.parse(start) - 86400000).toISOString().slice(0, 10);
      const after = new Date(Date.parse(end) + 86400000).toISOString().slice(0, 10);
      const nearby = saved.shifts.filter(row => row.day >= before && row.day <= after && (!oneJob || row.job === job.value));
      const rows = history.paydayRows(nearby).filter(row => row.day >= start && row.day <= end);
      if (!rows.length) warnings.push('No current shifts for these dates. Missing records don’t mean zero hours.');
      else if (rows.some(row => !Number.isInteger(row.minutes) || row.minutes <= 0 || row.minutes > 1440)) {
        warnings.push('Some saved durations are invalid. Check the original sheets before comparing.');
      } else {
        if (rows.some(row => row.overlap)) warnings.push('Check overlapping times and copies. Only the newest matching copy counts.');
        renderCurrent(rows);
      }
    }
    el('caution').textContent = warnings.join(' ');
  }

  function renderCurrent(rows) {
    const included = rows.filter(row => row.included);
    const minutes = included.reduce((sum, row) => sum + row.minutes, 0);
    const span = included.every(row => row.span !== null) ?
      included.reduce((sum, row) => sum + row.span, 0) : null;
    totals = { minutes, span };
    const delta = minutes - snapshot.minutes;
    el('hours').textContent = included.length + (included.length === 1 ? ' shift' : ' shifts') +
      ' · ' + hours(minutes) + ' now · ' + (delta === 0 ? 'Same total as saved' :
        hours(Math.abs(delta)) + (delta > 0 ? ' more' : ' less') + ' than saved. Check edited or missing shifts.');
    breaks.disabled = span === null;
    if (span === null) el('clocks').textContent = 'Some clock spans are unclear. Break check unavailable.';
    else {
      const gap = span - minutes;
      const detail = gap === 0 ? 'Saved durations total the same.' :
        'Saved durations total ' + hours(Math.abs(gap)) + (gap > 0 ? ' less' : ' more') +
        ' than clock time. Check breaks, clock changes or corrections.';
      el('clocks').textContent = 'Clock spans total ' + hours(span) + '. ' + detail +
        ' History doesn’t record breaks separately.';
    }
    compare();
    renderDays(rows);
    el('current').hidden = false;
  }

  // A date match is for reference only. Snapshots don't identify a payroll.
  function showPaycheck() {
    el('paycheck').textContent = snapshot && el('calendar').checked ?
      DartmouthStudent.label(snapshot.start, snapshot.end) : '';
  }

  function selectPeriod() {
    snapshot = period.value && snapshots ? snapshots[Number(period.value)] : null;
    showPaycheck();
    el('snapshot').hidden = !snapshot;
    job.replaceChildren(new Option('Choose a job', ''));
    job.value = '';
    el('scope').hidden = true;
    for (const id of ['totals', 'gross', 'context']) el(id).textContent = '';
    if (snapshot) {
      const { gross, estimate, minutes, oneJob, start, end } = snapshot;
      el('totals').textContent = 'Saved selection ' + hours(minutes) + ' · Gross ' + money(gross) + ' · Estimate ' + money(estimate);
      el('gross').textContent = 'Stub gross ' + difference(gross - estimate, money, 'the saved estimate') + '.' +
        (gross === estimate ? '' : ' Check the dates and rates used then. Individual rates weren’t saved.');
      el('context').textContent = (oneJob ? 'One job' : 'All jobs') +
        ' · Current History ignores grid filters. The original shift list wasn’t saved.';
      if (oneJob) {
        const jobs = new Set(saved.shifts.filter(row => row.day >= start && row.day <= end).map(row => row.job));
        for (const key of jobs) job.add(new Option(jobLabel(key), key));
        el('scope').hidden = !jobs.size;
      }
    }
    selectJob();
  }

  async function refresh() {
    reset();
    if (!panel.open) return;
    const current = version;
    el('notice').textContent = 'Loading saved comparisons…';
    try {
      const records = await storage.get(null);
      if (current !== version || !panel.open) return;
      snapshots = JobXComparisons.read(records);
      if (!snapshots?.length) {
        el('notice').textContent = snapshots === null ? 'Saved comparisons are unreadable.' :
          'Save a comparison in Payday to review it here.';
        return;
      }
      saved = history.summarize(records, records[history.SETTINGS]?.epoch);
      snapshots = [...snapshots].sort((a, b) => b.start.localeCompare(a.start));
      period.add(new Option('Choose a saved period', ''));
      snapshots.forEach((row, index) => period.add(new Option(
        row.start + ' – ' + row.end + ' · ' + money(row.gross) + ' · ' + hours(row.minutes) +
        (row.oneJob ? ' · One job' : ' · All jobs') + ' · #' + (index + 1), String(index))));
      period.value = '';
      el('notice').textContent = '';
      el('picker').hidden = false;
    } catch {
      if (current !== version) return;
      reset();
      el('notice').textContent = 'Could not load local records. Close and reopen this review to retry.';
    }
  }

  panel.addEventListener('toggle', refresh);
  el('calendar').addEventListener('change', showPaycheck);
  period.addEventListener('change', selectPeriod);
  job.addEventListener('change', selectJob);
  stub.addEventListener('input', compare);
  breaks.addEventListener('input', compare);
  chrome.storage.onChanged?.addListener((changes, area) => {
    if (area === 'local' && panel.open && Object.keys(changes).some(key =>
      key.startsWith(history.PREFIX) || [history.SETTINGS, history.RETENTION, JobXComparisons.KEY].includes(key))) {
      return refresh();
    }
  });
  return { close() { panel.open = false; reset(); } };
}

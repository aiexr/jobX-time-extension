// This popup-only view reads saved observations, never the rolling chart.
// Rate corrections only apply while viewing this estimate.
function initPayday(history, storage, formatHours, formatCurrency, downloadFile, formatDateRange) {
  const el = name => document.getElementById('payday-' + name);
  const period = el('period');
  const scope = el('job');
  const reviewed = el('reviewed');
  const notice = el('notice');
  const exportButton = el('export');
  let revision = 0;
  let saved, wages;
  let rows = [];
  const inputs = new Map();
  const rates = new Map();

  // Decimal strings only. At most 160 × 150 shifts of 1440 minutes,
  // so even a six-digit rate in cents times all minutes is a safe integer.
  function cents(value) {
    const match = value.trim().match(/^(\d+)(?:\.(\d{1,2}))?$/);
    if (!match || match[1].length > 6) return null;
    return Number(match[1]) * 100 + Number((match[2] || '').padEnd(2, '0'));
  }

  const money = amount => formatCurrency(amount / 100);

  function updateSelection() {
    for (const entry of inputs.values()) {
      entry.duration = 0;
      entry.count = 0;
    }
    for (const row of rows) {
      if (!row.included) continue;
      const entry = inputs.get(row.job);
      entry.duration += row.minutes;
      entry.count++;
    }
    reviewed.checked = false;
    updateEstimate();
  }

  function updateEstimate() {
    let minutes = 0, missing = 0, centMinutes = 0;
    for (const [job, { input, summary, duration, count }] of inputs) {
      input.disabled = count === 0;
      if (!count) {
        input.setAttribute('aria-invalid', 'false');
        summary.textContent = 'No shifts selected';
        continue;
      }
      const rate = cents(input.value);
      rates.set(job, rate);
      minutes += duration;
      const hint = input.value.trim() ? 'check rate' : 'rate missing';
      input.setAttribute('aria-invalid', String(rate === null));
      const label = count + (count === 1 ? ' shift' : ' shifts') + ' · ' + formatHours(duration / 60);
      summary.textContent = label + ' · ' + (rate === null ? hint : 'est ' + money(Math.round(rate * duration / 60)));
      if (rate === null) missing += duration;
      else centMinutes += rate * duration;
    }
    // Round once after adding every job, just like the pay-period chart.
    const estimate = Math.round(centMinutes / 60);
    const hours = amount => formatHours(amount / 60);
    el('estimate').textContent = missing
      ? hours(missing) + ' without a rate' + (minutes > missing ? ' · est ' + money(estimate) + ' for ' + hours(minutes - missing) : '')
      : 'Estimated gross ' + money(estimate) + ' · ' + hours(minutes);
    const pending = !el('review').hidden && !reviewed.checked;
    reviewed.disabled = !minutes;
    if (!minutes) el('estimate').textContent = 'No shifts selected';
    else if (pending) el('estimate').textContent = 'Review · ' + el('estimate').textContent;
    exportButton.disabled = !minutes || pending;
  }

  function reset() {
    reviewed.checked = false;
    el('overlap').hidden = el('review').hidden = true;
    exportButton.disabled = true;
    el('check').hidden = true;
    el('estimate').textContent = '';
    el('rows').replaceChildren();
    rows = [];
    inputs.clear();
    rates.clear();
  }

  function select() {
    reset();
    notice.textContent = '';
    const start = period.value;
    if (!start) return;
    const end = history.addDays(start, 13);
    rows = history.paydayRows(saved.shifts.filter(s =>
      s.day >= start && s.day <= end && (!scope.value || s.job === scope.value)));
    if (!rows.length) {
      notice.textContent = 'No saved shifts for this job and period.';
      return;
    }
    if (saved.trimmed) notice.textContent = 'History has dropped older sheets. Check for missing shifts.';
    const titles = new Map();
    for (const { title } of saved.jobs.values()) {
      const key = history.jobKey(title);
      titles.set(key, (titles.get(key) || 0) + 1);
    }
    for (const row of rows) {
      const { job, day, clock, minutes, sheet } = row;
      if (!inputs.has(job)) {
        const { title } = saved.jobs.get(job);
        const key = history.jobKey(title);
        // The dashboard cache uses title only. Never select a winner
        // between identically named hires or campuses in saved history.
        const wage = titles.get(key) === 1 && Object.hasOwn(wages, key) ? wages[key]?.hourlyWage : null;
        const group = document.createElement('section');
        const label = document.createElement('label');
        label.textContent = (titles.get(key) === 1 ? title : jobName(job)) + ' · $/h';
        const input = document.createElement('input');
        input.type = 'text';
        input.inputMode = 'decimal';
        input.autocomplete = 'off';
        input.spellcheck = false;
        if (Number.isFinite(wage) && wage >= 0 && Number(wage.toFixed(2)) === wage) input.value = wage.toFixed(2);
        input.addEventListener('input', updateEstimate);
        label.append(input);
        const details = document.createElement('details');
        details.open = !input.value;
        const summary = document.createElement('summary');
        const list = document.createElement('ul');
        details.append(summary, list);
        group.append(label, details);
        el('rows').append(group);
        inputs.set(job, { input, summary, list, details });
      }
      const entry = inputs.get(job);
      const item = document.createElement('li');
      const [from, to, occurrence] = clock.split('|');
      const text = day + ' · ' + (to ? from + '–' + to + ' · ' : '') + formatHours(minutes / 60) +
        ' · Sheet ' + sheet + (Number(occurrence) > 1 ? ' · row ' + occurrence + ' at this time' : '') +
        (row.copy ? ' · other copy' : '');
      if (row.overlap) {
        el('overlap').hidden = el('review').hidden = false;
        entry.details.open = true;
        const label = document.createElement('label');
        const include = document.createElement('input');
        include.type = 'checkbox';
        include.checked = row.included;
        include.setAttribute('aria-label', 'Include ' + jobName(job) + ' · ' + text);
        include.addEventListener('change', () => {
          row.included = include.checked;
          updateSelection();
        });
        label.append(include, text);
        item.append(label);
      } else item.textContent = text;
      entry.list.append(item);
    }
    el('check').hidden = false;
    updateSelection();
  }

  function jobName(job) {
    const { title, host, hire } = saved.jobs.get(job);
    return [title, hire, host.replace(/\.studentemployment\.ngwebsolutions\.com$/, '')].filter(Boolean).join(' · ');
  }

  async function open(preferredStart) {
    const current = ++revision;
    reset();
    period.disabled = scope.disabled = true;
    period.replaceChildren(new Option('Choose a two-week period', ''));
    scope.replaceChildren(new Option('All jobs', ''));
    notice.textContent = 'Loading saved shifts…';
    try {
      const records = await storage.get(null);
      if (current !== revision) return;
      saved = history.summarize(records, records[history.SETTINGS]?.epoch);
      wages = records.wagesByJob || {};
      if (!saved.shifts.length) {
        notice.textContent = 'Save a timesheet in History first.';
        return;
      }
      // Older sheets may have no heading. A shift can fall in either week.
      const starts = new Set();
      const periods = history.filterHistory(saved).periods;
      for (const day of saved.days.keys()) {
        const sunday = history.weekStart(day);
        if (periods.has(sunday)) starts.add(periods.get(sunday));
        else {
          starts.add(sunday);
          starts.add(history.addDays(sunday, -7));
        }
      }
      for (const start of [...starts].sort().reverse()) {
        period.add(new Option(formatDateRange(start, history.addDays(start, 13)), start));
      }
      for (const job of saved.jobs.keys()) scope.add(new Option(jobName(job), job));
      period.disabled = scope.disabled = false;
      notice.textContent = '';
      if (starts.has(preferredStart)) {
        period.value = preferredStart;
        select();
      }
    } catch {
      if (current === revision) notice.textContent = 'Could not read saved shifts. Reopen Payday to try again.';
    }
  }

  period.addEventListener('change', select);
  scope.addEventListener('change', select);
  reviewed.addEventListener('change', updateEstimate);
  exportButton.addEventListener('click', () => {
    if (exportButton.disabled || !rows.length) return;
    const csv = history.paydayCSV(rows.filter(row => row.included), saved.jobs, rates);
    downloadFile(new Blob([csv], { type: 'text/csv;charset=utf-8' }), 'jobx-shifts-' + period.value + '.csv');
  });
  // An automatically captured correction must not leave a stale estimate open.
  chrome.storage.onChanged?.addListener((changes, area) => {
    if (area !== 'local' || el('view').hidden) return;
    if (Object.keys(changes).some(key => key.startsWith(history.PREFIX) ||
        [history.SETTINGS, history.RETENTION, 'wagesByJob'].includes(key))) open();
  });
  return { open, close() {
    revision++;
    reset();
  } };
}

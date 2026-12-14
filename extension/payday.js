// This popup-only view reads saved observations, never the rolling chart.
// A pay stub and any rate corrections stay in the current check's DOM.
function initPayday(history, storage, formatHours, formatCurrency, downloadFile) {
  const el = name => document.getElementById('payday-' + name);
  const period = el('period');
  const scope = el('job');
  const gross = el('gross');
  const confirm = el('confirm');
  const reviewed = el('reviewed');
  const output = el('result');
  const notice = el('notice');
  const exportButton = el('export');
  let revision = 0;
  let saved, wages;
  let rows = [];
  const inputs = new Map();
  const rates = new Map();

  function offset(key, days) {
    const date = new Date(key + 'T12:00:00');
    date.setDate(date.getDate() + days);
    return history.calendarKey(date);
  }

  // Decimal strings only. At most 160 × 150 shifts of 1440 minutes,
  // so even a six-digit rate in cents times all minutes is a safe integer.
  function cents(value, digits) {
    const match = value.trim().match(/^(\d+)(?:\.(\d{1,2}))?$/);
    if (!match || match[1].length > digits) return null;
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
    reviewed.checked = confirm.checked = false;
    compare();
  }

  function compare() {
    let minutes = 0, missing = 0, centMinutes = 0;
    for (const [job, { input, summary, duration, count }] of inputs) {
      input.disabled = count === 0;
      if (!count) {
        input.setAttribute('aria-invalid', 'false');
        summary.textContent = 'No shifts selected';
        continue;
      }
      const rate = cents(input.value, 6);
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
    confirm.disabled = exportButton.disabled || missing > 0;
    if (confirm.disabled) confirm.checked = false;
    const actual = cents(gross.value, 10);
    gross.setAttribute('aria-invalid', String(actual === null && !!gross.value.trim()));
    if (!minutes) output.textContent = 'Select at least one shift.';
    else if (pending) output.textContent = 'Review overlapping shifts before comparing or exporting.';
    else if (missing) output.textContent = 'Enter a valid hourly rate for each job to compare.';
    else if (!gross.value.trim()) output.textContent = '';
    else if (actual === null) output.textContent = 'Use dollars and cents, like 126.75.';
    else if (!confirm.checked) output.textContent = 'Confirm the shifts and rates before comparing.';
    else {
      const diff = actual - estimate;
      output.textContent = diff === 0 ? 'Gross matches the estimate.' :
        'Gross is ' + money(Math.abs(diff)) + (diff > 0 ? ' above' : ' below') + ' the estimate.';
    }
  }

  function reset() {
    gross.value = '';
    reviewed.checked = confirm.checked = false;
    el('overlap').hidden = el('review').hidden = true;
    exportButton.disabled = true;
    output.textContent = '';
    el('check').hidden = true;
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
    const end = offset(start, 13);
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
        label.textContent = jobName(job) + ' · $/h';
        const input = document.createElement('input');
        input.type = 'text';
        input.inputMode = 'decimal';
        input.autocomplete = 'off';
        input.spellcheck = false;
        input.placeholder = 'Rate';
        if (Number.isFinite(wage) && wage >= 0 && Number(wage.toFixed(2)) === wage) input.value = wage.toFixed(2);
        input.addEventListener('input', () => { confirm.checked = false; compare(); });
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

  async function open() {
    const current = ++revision;
    reset();
    period.disabled = scope.disabled = true;
    period.replaceChildren(new Option('Choose a two-week period', ''));
    scope.replaceChildren(new Option('All saved jobs', ''));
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
      // History stores dates, not pay-period boundaries. A saved shift
      // could be from either week. Let the user match their actual stub.
      const starts = new Set();
      for (const day of saved.days.keys()) {
        const sunday = history.weekStart(day);
        starts.add(sunday);
        starts.add(offset(sunday, -7));
      }
      for (const start of [...starts].sort().reverse()) {
        period.add(new Option(start + ' – ' + offset(start, 13), start));
      }
      for (const job of saved.jobs.keys()) scope.add(new Option(jobName(job), job));
      period.disabled = scope.disabled = false;
      notice.textContent = '';
    } catch {
      if (current === revision) notice.textContent = 'Could not read saved shifts. Reopen Payday to try again.';
    }
  }

  period.addEventListener('change', select);
  scope.addEventListener('change', select);
  gross.addEventListener('input', compare);
  confirm.addEventListener('change', compare);
  reviewed.addEventListener('change', compare);
  exportButton.addEventListener('click', () => {
    if (exportButton.disabled || !rows.length) return;
    const csv = history.paydayCSV(rows.filter(row => row.included), saved.jobs, rates);
    downloadFile(new Blob([csv], { type: 'text/csv;charset=utf-8' }), 'jobx-shifts-' + period.value + '.csv');
  });
  // An automatically captured correction must not leave a stale match open.
  chrome.storage.onChanged?.addListener((changes, area) => {
    if (area !== 'local' || el('view').hidden) return;
    if (Object.keys(changes).some(key => key.startsWith(history.PREFIX) ||
        [history.SETTINGS, history.RETENTION, 'wagesByJob'].includes(key))) open();
  });
  return { open, close() { revision++; reset(); } };
}

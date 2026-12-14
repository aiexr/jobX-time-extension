// This popup-only view reads saved observations, never the rolling chart.
// Rate corrections are transient. Only a confirmed aggregate comparison can be saved.
function initPayday(history, storage, formatHours, formatCurrency, downloadFile) {
  const el = name => document.getElementById('payday-' + name);
  const period = el('period');
  const calendar = el('calendar');
  const periodEnds = new Map();
  let manualStart = '';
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

  const comparisons = JobXComparisons;
  const save = el('save');
  const clear = el('clear');
  const feedback = el('feedback');
  let snapshots, candidate, editing = false, readVersion = 0;

  function updateSave() {
    const duplicate = candidate && snapshots?.some(row => comparisons.same(row, candidate));
    const full = snapshots?.length >= comparisons.LIMIT;
    save.disabled = editing || !snapshots || !candidate || !!duplicate || full;
    save.textContent = duplicate ? 'Comparison saved' : full ? 'Saved list full' : 'Save comparison';
  }

  function renderSaved() {
    const list = el('list');
    list.replaceChildren();
    updateSave();
    el('saved').hidden = snapshots === undefined || snapshots?.length === 0;
    if (el('saved').hidden) return;
    clear.disabled = editing;
    el('count').textContent = snapshots === null ? 'Saved comparisons unreadable' :
      'Saved comparisons (' + snapshots.length + ')';
    if (snapshots === null) return;
    for (const row of [...snapshots].sort((a, b) => b.start.localeCompare(a.start))) {
      const section = document.createElement('section');
      const del = document.createElement('button');
      del.type = 'button';
      del.classList.add('clear');
      del.disabled = editing;
      del.textContent = 'Delete';
      const dates = row.start + ' – ' + row.end;
      del.setAttribute('aria-label', 'Delete ' + dates + ' comparison, gross ' + money(row.gross));
      del.addEventListener('click', () => edit('delete', row));
      const heading = document.createElement('strong');
      heading.textContent = dates;
      const delta = row.gross - row.estimate;
      const totals = document.createElement('div');
      totals.textContent = 'Gross ' + money(row.gross) + ' · Estimate ' + money(row.estimate) +
        ' · Difference ' + (delta < 0 ? '−' : delta > 0 ? '+' : '') + money(Math.abs(delta));
      const detail = document.createElement('p');
      detail.textContent = formatHours(row.minutes / 60) + (row.oneJob ? ' · One job' : ' · All saved jobs') +
        (row.overlaps ? ' · Overlaps reviewed' : '') + (row.trimmed ? ' · History trimmed' : '');
      section.append(del, heading, totals, detail);
      list.append(section);
    }
  }

  async function loadSaved() {
    const version = ++readVersion;
    try {
      const records = await storage.get(comparisons.KEY);
      if (version !== readVersion) return;
      snapshots = comparisons.read(records);
    } catch {
      if (version !== readVersion) return;
      snapshots = undefined;
      feedback.textContent = 'Could not read saved comparisons. Reopen Payday to retry.';
    }
    renderSaved();
  }

  async function edit(action, row) {
    if (editing || snapshots === undefined) return;
    const prompt = action === 'clear' ? 'Delete all saved comparisons in this browser profile? History won’t change.' :
      action === 'delete' ? 'Delete this comparison for ' + row.start + ', gross ' + money(row.gross) + '?' :
      'Save ' + row.start + ' – ' + row.end + ', gross ' + money(row.gross) + ', estimate ' +
      money(row.estimate) + ' and ' + formatHours(row.minutes / 60) + ' in this browser profile? ' +
      'Also saves whether you filtered to one job, reviewed overlaps or had trimmed history. Anyone using this profile can see it.';
    if (!window.confirm(prompt)) return;
    const current = revision;
    editing = true;
    renderSaved();
    feedback.textContent = '';
    try {
      const data = action === 'clear' ? { expected: snapshots } : { row };
      const result = await chrome.runtime.sendMessage({ type: 'EDIT_PAYDAY_COMPARISONS', action, confirmed: true, ...data });
      if (!result?.ok) throw new Error();
      if (current === revision) feedback.textContent = action === 'save' ? 'Comparison saved for ' + row.start + ' – ' + row.end + '.' :
        action === 'delete' ? 'Comparison deleted.' : 'Comparisons cleared.';
    } catch {
      if (current === revision) feedback.textContent = 'Could not confirm that change. Check saved comparisons before retrying.';
    } finally {
      editing = false;
      if (!el('view').hidden) await loadSaved();
    }
  }

  save.addEventListener('click', () => {
    if (!save.disabled && candidate) return edit('save', candidate);
  });
  clear.addEventListener('click', () => edit('clear'));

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
    candidate = null;
    feedback.textContent = '';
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
      candidate = { start: period.value, end: periodEnds.get(period.value), gross: actual, estimate, minutes,
        oneJob: !!scope.value, overlaps: !el('review').hidden, trimmed: saved.trimmed };
      const diff = actual - estimate;
      output.textContent = diff === 0 ? 'Gross matches the estimate.' :
        'Gross is ' + money(Math.abs(diff)) + (diff > 0 ? ' above' : ' below') + ' the estimate.';
    }
    updateSave();
  }

  function reset() {
    el('paycheck').textContent = '';
    candidate = null;
    feedback.textContent = '';
    updateSave();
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
    const end = periodEnds.get(start);
    if (calendar.checked) {
      el('paycheck').textContent = end ? DartmouthStudent.label(start, end) :
        (periodEnds.size ? 'Showing published work periods with saved shifts.' : 'No saved shifts in published work periods.') +
        ' Uncheck for manual dates.';
    }
    if (!end) return;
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

  function populatePeriods() {
    periodEnds.clear();
    el('period-label').textContent = calendar.checked ? 'Work period' : 'Dates on pay stub';
    period.replaceChildren(new Option(calendar.checked ? 'Choose a work period' : 'Choose a two-week period', ''));
    if (calendar.checked) {
      for (const { start, end } of DartmouthStudent.forDays(saved.days.keys())) periodEnds.set(start, end);
    } else {
      // History stores dates, not pay-period boundaries. A saved shift
      // could be from either week. Let the user match their actual stub.
      const starts = new Set();
      for (const day of saved.days.keys()) {
        const sunday = history.weekStart(day);
        starts.add(sunday);
        starts.add(offset(sunday, -7));
      }
      for (const start of [...starts].sort().reverse()) periodEnds.set(start, offset(start, 13));
    }
    for (const [start, end] of periodEnds) period.add(new Option(start + ' – ' + end, start));
    period.disabled = !periodEnds.size;
    period.value = !calendar.checked && periodEnds.has(manualStart) ? manualStart : '';
  }

  function clearCalendar() {
    calendar.checked = false;
    calendar.disabled = true;
    manualStart = '';
    periodEnds.clear();
    el('period-label').textContent = 'Dates on pay stub';
  }

  async function open() {
    const current = ++revision;
    snapshots = undefined;
    clearCalendar();
    reset();
    renderSaved();
    loadSaved();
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
      for (const job of saved.jobs.keys()) scope.add(new Option(jobName(job), job));
      calendar.disabled = scope.disabled = false;
      populatePeriods();
      notice.textContent = '';
    } catch {
      if (current === revision) notice.textContent = 'Could not read saved shifts. Reopen Payday to try again.';
    }
  }

  calendar.addEventListener('change', () => {
    if (calendar.checked) manualStart = period.value;
    populatePeriods();
    select();
  });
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
    if (Object.hasOwn(changes, comparisons.KEY)) loadSaved();
    if (Object.keys(changes).some(key => key.startsWith(history.PREFIX) ||
        [history.SETTINGS, history.RETENTION, 'wagesByJob'].includes(key))) open();
  });
  return { open, close() {
    revision++;
    readVersion++;
    snapshots = undefined;
    clearCalendar();
    el('saved').open = false;
    renderSaved();
    reset();
  } };
}

const chartEl = document.getElementById('chart');
const summaryEl = document.getElementById('summary');
const statusEl = document.getElementById('status');

const H = JobXHistory;
const storage = chrome.storage.local;
const payday = initPayday(H, storage, formatHours, formatCurrency, downloadFile, formatDateRange);
const grid = document.getElementById('heatmap');
const previousWeek = document.getElementById('previous-week');
const nextWeek = document.getElementById('next-week');
const jobScope = document.getElementById('job-scope');
const yearScope = document.getElementById('year-scope');
const toggle = document.getElementById('capture-toggle');
const automaticToggle = document.getElementById('automatic-capture');
const clearButton = document.getElementById('clear-history');
const exportButton = document.getElementById('export-history');
const exportWeeksButton = document.getElementById('export-history-weeks');
const goalInput = document.getElementById('weekly-goal');
const goalButton = document.getElementById('save-goal');
let goalMinutes;
const planner = document.getElementById('week-plan');
const targetInput = document.getElementById('plan-target');
const extraInput = document.getElementById('plan-extra');
let plannedWeek;
let observedMinutes = 0;
const backupButton = document.getElementById('backup-history');
const restoreFile = document.getElementById('restore-file');
const restoreStatus = document.getElementById('restore-status');
const restoreConfirm = document.getElementById('restore-confirm');
const restoreCancel = document.getElementById('restore-cancel');
let selection;
let saved = { days: new Map(), jobs: new Map() };
let filtered;
let historyOffset = 0;
let selectedDay = '';
let activeDay;
let historyRevision = 0;

async function write(message) {
  const result = await chrome.runtime.sendMessage(message);
  if (!result?.ok) throw new Error(result?.error || 'Local storage unavailable');
  return result.value;
}

function historyStatus(message, error = false) {
  const status = document.getElementById('history-status');
  status.textContent = message;
  status.classList.toggle('error', error);
}

function showView(view) {
  for (const name of ['period', 'history', 'payday']) {
    document.getElementById(`${name}-view`).hidden = name !== view;
    const tab = document.getElementById(`${name}-tab`);
    tab.classList.toggle('selected', name === view);
    if (name === view) tab.setAttribute('aria-current', 'page');
    else tab.removeAttribute('aria-current');
  }
  if (view === 'payday') payday.open(selectedDay && filtered.periods.get(H.weekStart(selectedDay)));
  else payday.close();
  if (view === 'history') {
    revealRange();
    updateMonthHeading();
  } else {
    if (selection) resetRestore();
    document.getElementById('payday-saved').open = false;
    planner.open = false;
    resetPlan();
  }
}

function jobLabel(key) {
  const { title, host, hire } = saved.jobs.get(key);
  const campus = host.replace(/\.studentemployment\.ngwebsolutions\.com$/, '');
  return [title, hire, campus].filter(Boolean).join(' · ');
}

function hoursLabel(minutes) {
  return minutes ? formatHours(minutes / 60) : 'No saved hours';
}

function renderWeeklyGoal(week) {
  const progress = document.getElementById('weekly-progress');
  progress.hidden = !goalMinutes;
  // Use the full saved week, even if a job or year filter hides some shifts.
  const day = new Date(`${week}T12:00:00`);
  let observed = 0;
  for (let i = 0; i < 7; i++, day.setDate(day.getDate() + 1)) {
    observed += saved.days.get(H.calendarKey(day))?.minutes || 0;
  }
  const amount = observed ? `${hoursLabel(observed)} observed` : 'No saved hours';
  progress.textContent = goalMinutes ? `All jobs · Week of Sun ${week} · ${amount} / ${hoursLabel(goalMinutes)} goal` : '';
  observedMinutes = observed;
  if (plannedWeek !== week) {
    plannedWeek = week;
    resetPlan();
  }
}

function resetPlan() {
  targetInput.value = goalMinutes ? String(goalMinutes / 60) : '';
  extraInput.value = '';
  document.getElementById('plan-result').textContent = '';
  if (planner.open) openPlan();
}

function openPlan() {
  if (!planner.open || !plannedWeek) return;
  // Include both neighboring dates to catch overnight overlaps. Count the
  // full shift on its recorded date, exactly as History does.
  const day = new Date(`${plannedWeek}T12:00:00`);
  day.setDate(day.getDate() - 1);
  const before = H.calendarKey(day);
  day.setDate(day.getDate() + 8);
  const after = H.calendarKey(day);
  const nearby = saved.shifts.filter(s => s.day >= before && s.day <= after);
  const conflict = H.paydayRows(nearby).some(r => r.day >= plannedWeek && r.day < after && r.overlap);
  document.getElementById('plan-week').textContent =
    `Week of Sun ${plannedWeek} · All jobs · ${observedMinutes ? hoursLabel(observedMinutes) + ' saved' : 'No saved hours'}`;
  const warning = document.getElementById('plan-warning');
  warning.textContent = [
    saved.trimmed && 'Older sheets were dropped.',
    conflict && 'Some shifts overlap or have copies. Check for double counting.',
    'Estimates use saved shifts only. Missing hours can change the result.',
  ].filter(Boolean).join(' ');
  renderPlan();
}

function renderPlan() {
  const target = H.parseGoalHours(targetInput.value.trim());
  const extra = H.parseGoalHours(extraInput.value.trim() || '0', true);
  const result = document.getElementById('plan-result');
  if (target === null || extra === null) {
    result.textContent = target === null ? 'Enter a target of 0.05–168 hours in steps of 0.05.' :
      'Enter 0–168 additional hours in steps of 0.05.';
    return;
  }
  const projected = observedMinutes + extra;
  const gap = target - projected;
  const difference = gap ? `${hoursLabel(Math.abs(gap))} ${gap > 0 ? 'to target' : 'over target'}` : 'At target';
  result.textContent = `Estimated total: ${formatHours(projected / 60)} · ${difference}`;
}

async function saveWeeklyGoal(event) {
  event.preventDefault();
  const status = document.getElementById('goal-status');
  goalInput.disabled = goalButton.disabled = true;
  try {
    goalMinutes = await write({ type: 'SAVE_WEEKLY_GOAL', hours: goalInput.value });
    plannedWeek = undefined;
    renderWeeklyGoal(H.weekStart(selectedDay));
    status.classList.remove('error');
    status.textContent = goalMinutes ? 'Goal saved locally.' : 'Goal cleared.';
  } catch (error) {
    status.classList.add('error');
    status.textContent = `Goal not saved: ${error.message}`;
  } finally {
    goalInput.disabled = goalButton.disabled = false;
  }
}

function weekTarget(key, step) {
  if (!key || !filtered.firstDay) return '';
  const date = new Date(`${key}T12:00:00`);
  date.setDate(date.getDate() + step * 7);
  const target = H.calendarKey(date);
  const bound = step < 0 ? filtered.firstDay : filtered.lastDay;
  if (step < 0 ? target >= bound : target <= bound) return target;
  // A partial week is reachable even when the chosen weekday is outside it.
  return H.weekStart(target) === H.weekStart(bound) ? bound : '';
}

function revealRange() {
  if (!grid.clientHeight) return;
  const cells = grid.querySelectorAll('.in-range');
  if (!cells.length) return;
  const top = cells[0].offsetTop - 5;
  const last = cells[cells.length - 1];
  const bottom = last.offsetTop + last.offsetHeight + 5;
  if (top < grid.scrollTop) grid.scrollTop = top;
  else if (bottom > grid.scrollTop + grid.clientHeight) grid.scrollTop = bottom - grid.clientHeight;
}

function moveWeek(key, step, focus = false) {
  const target = weekTarget(key, step);
  if (!target) return;
  for (const button of grid.children) {
    if (button.dataset.day !== target) continue;
    selectDay(button);
    if (focus) button.focus();
    return;
  }
  historyOffset -= step;
  selectedDay = target;
  renderHistoryGrid(focus);
}

function weekKey(event) {
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
  event.preventDefault();
  moveWeek(event.currentTarget.dataset.day, event.key === 'ArrowUp' ? -1 : 1, true);
}

const rangeLabel = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
const dayLabel = new Intl.DateTimeFormat(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
const localDate = key => new Date(key + 'T12:00:00');

function formatDateRange(first, last) {
  return rangeLabel.formatRange(localDate(first), localDate(last));
}

function selectRange(week) {
  const period = filtered.periods.get(week);
  const start = period || week;
  const end = H.addDays(start, period ? 13 : 6);
  let first, last, minutes = 0;
  for (const cell of grid.children) {
    const key = cell.dataset.day;
    const included = key >= start && key <= end;
    cell.classList.toggle('in-range', included);
    if (included) {
      first ||= cell;
      last = cell;
      minutes += filtered.days.get(key)?.minutes || 0;
      cell.setAttribute('aria-describedby', 'selected-range selected-hours');
    } else cell.removeAttribute('aria-describedby');
  }
  // Use the visible dates for partial weeks at a year filter boundary.
  grid.style.setProperty('--from', first.dataset.row);
  grid.style.setProperty('--to', Number(last.dataset.row) + 1);
  const dates = formatDateRange(first.dataset.day, last.dataset.day);
  document.getElementById('selected-range').textContent = dates;
  document.getElementById('selected-hours').textContent = formatHours(minutes / 60);
  revealRange();
}

function selectDay(button) {
  if (activeDay) {
    activeDay.classList.remove('active');
    activeDay.setAttribute('aria-pressed', 'false');
  }
  activeDay = button;
  selectedDay = button.dataset.day;
  button.classList.add('active');
  button.setAttribute('aria-pressed', 'true');
  // Keep the navigation button focused even when it reaches a boundary.
  previousWeek.setAttribute('aria-disabled', String(!weekTarget(selectedDay, -1)));
  nextWeek.setAttribute('aria-disabled', String(!weekTarget(selectedDay, 1)));
  const day = filtered.days.get(selectedDay);
  const entries = day ? [...day.jobs] : [];
  const titles = entries.map(([key]) => H.jobKey(saved.jobs.get(key).title));
  const unique = new Set(titles).size === titles.length;
  const breakdown = entries.map(([key, minutes]) =>
    `${unique ? saved.jobs.get(key).title : jobLabel(key)} ${hoursLabel(minutes)}`).join(' · ') || 'No saved hours';
  document.getElementById('day-detail').textContent = `${dayLabel.format(localDate(selectedDay))} · ${breakdown}`;
  const week = H.weekStart(selectedDay);
  selectRange(week);
  const month = selectedDay.slice(0, 7);
  document.getElementById('period-totals').textContent =
    `Week of ${week}: ${hoursLabel(filtered.weeks.get(week))} · ${month}: ${hoursLabel(filtered.months.get(month))}`;
  renderWeeklyGoal(week);
}

const monthLabel = new Intl.DateTimeFormat(undefined, { month: 'long', year: 'numeric' });

function updateMonthHeading() {
  if (!grid.clientHeight) return;
  // Use the centers of the visible rows so a sliver of a clipped week
  // doesn't add an extra month to the heading.
  const visible = [...grid.children].filter(button => {
    const center = button.offsetTop + button.offsetHeight / 2 - grid.scrollTop;
    return center >= 0 && center < grid.clientHeight;
  });
  if (!visible.length) return;
  const date = button => localDate(button.dataset.day);
  const heading = document.getElementById('history-month');
  const text = monthLabel.formatRange(date(visible[0]), date(visible.at(-1)));
  if (heading.textContent !== text) heading.textContent = text;
}

function renderHistoryGrid(focus = false) {
  const { days, year, firstDay, lastDay } = filtered;
  grid.replaceChildren();
  activeDay = null;
  const latest = H.weekStart(lastDay || (year ? year + '-12-31' : H.calendarKey(new Date())));
  // Keep a timesheet together even at a page boundary. Adjacent pages
  // share the same cut so a shifted week is neither lost nor duplicated.
  const after = H.addDays(latest, filtered.periods.get(latest) === latest ? 14 : 7);
  function boundary(offset) {
    const week = H.addDays(after, -84 * offset);
    return filtered.periods.get(week) || week;
  }
  const first = boundary(historyOffset + 1);
  const limit = boundary(historyOffset);
  document.getElementById('newer-days').disabled = historyOffset === 0;
  document.getElementById('older-days').disabled = !firstDay || first <= firstDay;
  let choice;
  const date = localDate(first);
  let row = 0;
  for (; H.calendarKey(date) < limit; date.setDate(date.getDate() + 1)) {
    const key = H.calendarKey(date);
    if (year && !key.startsWith(year)) continue;
    if (!row || date.getDay() === 0) row++;
    const minutes = days.get(key)?.minutes || 0;
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.day = key;
    button.dataset.row = row;
    button.style.gridColumnStart = date.getDay() + 1;
    button.className = `day-cell level-${!minutes ? 0 : minutes < 120 ? 1 : minutes < 240 ? 2 : minutes < 480 ? 3 : 4}`;
    const dateLabel = date.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
    button.title = dateLabel;
    button.setAttribute('aria-label', `${dateLabel}: ${hoursLabel(minutes)}`);
    button.setAttribute('aria-pressed', 'false');
    const label = document.createElement('span');
    label.className = 'date';
    label.textContent = String(date.getDate());
    const amount = document.createElement('span');
    amount.className = 'value';
    amount.textContent = minutes ? hoursLabel(minutes) : '';
    button.append(label, amount);
    button.addEventListener('click', () => selectDay(button));
    button.addEventListener('keydown', weekKey);
    grid.append(button);
    if (key === selectedDay || (choice?.dataset.day !== selectedDay && minutes)) choice = button;
  }
  selectDay(choice || grid.lastElementChild);
  if (focus) activeDay.focus();
  updateMonthHeading();
}

function applyFilters() {
  filtered = H.filterHistory(saved, jobScope.value, yearScope.value);
  const { allTime, total, first, last, days, busiest, weeks, year } = filtered;
  document.getElementById('saved-total').textContent = hoursLabel(allTime);
  document.getElementById('saved-bounds').textContent = first ? formatDateRange(first, last) : 'No saved shifts';
  document.getElementById('work-days').textContent = days.size || '—';
  document.getElementById('history-summary').textContent = [
    year && `${year}: ${hoursLabel(total)}`,
    busiest && `Busiest week of ${busiest}: ${hoursLabel(weeks.get(busiest))}`,
  ].filter(Boolean).join(' · ');
  exportButton.disabled = exportWeeksButton.disabled = !days.size;
  historyOffset = 0;
  selectedDay = '';
  renderHistoryGrid();
}

// Existing comparisons stay accessible for removal in History options.
// The estimate view never asks for, displays or saves pay-stub amounts.
function renderSavedComparisons(records) {
  const el = name => document.getElementById('payday-' + name);
  const snapshots = JobXComparisons.read(records);
  const list = el('list');
  list.replaceChildren();
  el('saved').hidden = snapshots?.length === 0;
  if (el('saved').hidden) return;
  el('count').textContent = snapshots === null ? 'Saved comparisons unreadable' :
    'Saved comparisons (' + snapshots.length + ')';
  el('clear').onclick = () => remove();
  if (!snapshots) return;
  const money = cents => formatCurrency(cents / 100);
  for (const row of [...snapshots].sort((a, b) => b.start.localeCompare(a.start))) {
    const section = document.createElement('section');
    const del = document.createElement('button');
    del.type = 'button';
    del.classList.add('clear');
    del.textContent = 'Delete';
    const dates = row.start + ' – ' + row.end;
    del.setAttribute('aria-label', 'Delete ' + dates + ' comparison, gross ' + money(row.gross));
    del.addEventListener('click', () => remove(row));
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

  async function remove(row) {
    const prompt = row ? 'Delete the saved comparison for ' + row.start + ', gross ' + money(row.gross) + '?' :
      'Delete all saved comparisons in this browser profile? History won’t change.';
    if (!window.confirm(prompt)) return;
    const feedback = el('feedback');
    feedback.textContent = '';
    try {
      const change = row ? { action: 'delete', row } : { action: 'clear', expected: snapshots };
      await write({ type: 'EDIT_PAYDAY_COMPARISONS', confirmed: true, ...change });
      renderSavedComparisons(await storage.get(JobXComparisons.KEY));
    } catch {
      feedback.textContent = 'Could not confirm deletion. Reopen the popup to check saved comparisons.';
    }
  }
}

async function renderHistory() {
  const revision = ++historyRevision;
  const all = await storage.get(null);
  if (revision !== historyRevision) return;
  renderSavedComparisons(all);
  const config = all[H.SETTINGS] || {};
  toggle.checked = config.enabled === true;
  automaticToggle.checked = toggle.checked && config.automatic === true;
  automaticToggle.disabled = !toggle.checked;
  if (goalMinutes === undefined) {
    goalMinutes = H.validGoalMinutes(all[H.WEEKLY_GOAL]) ? all[H.WEEKLY_GOAL] : null;
    goalInput.value = goalMinutes ? String(goalMinutes / 60) : '';
    goalInput.disabled = goalButton.disabled = false;
  }
  saved = H.summarize(all, config.epoch);
  document.getElementById('history-data').hidden = !saved.days.size;
  document.getElementById('history-stats').hidden = !saved.days.size;
  const empty = document.getElementById('history-empty');
  empty.hidden = !!saved.days.size;
  empty.textContent = toggle.checked ? 'Open the extension on a timesheet to save your first shifts.' :
    'Turn on saving, then open the extension on each timesheet you want to keep.';
  plannedWeek = undefined;
  const previous = jobScope.value;
  jobScope.hidden = saved.jobs.size < 2;
  jobScope.replaceChildren(new Option('All jobs', ''));
  for (const key of [...saved.jobs.keys()].sort((a, b) => jobLabel(a).localeCompare(jobLabel(b)))) {
    jobScope.add(new Option(jobLabel(key), key));
  }
  jobScope.value = !jobScope.hidden && saved.jobs.has(previous) ? previous : '';
  const year = yearScope.value;
  const years = new Set([...saved.days.keys()].map(key => key.slice(0, 4)));
  yearScope.hidden = years.size < 2;
  yearScope.replaceChildren(new Option('All years', ''));
  for (const value of [...years].sort().reverse()) yearScope.add(new Option(value, value));
  yearScope.value = !yearScope.hidden && years.has(year) ? year : '';
  clearButton.disabled = backupButton.disabled = !saved.days.size;
  const coverage = document.getElementById('coverage');
  coverage.textContent =
    `${saved.sheetCount} of ${H.MAX_OBSERVATIONS} sheets saved locally across all jobs.`;
  const retention = document.getElementById('retention-warning');
  retention.textContent = saved.trimmed ?
    'Older sheets have been dropped at the limit. Back up now to keep the sheets still saved.' :
    'History is full. Saving a new sheet drops the least recently saved one. Back up history first.';
  retention.hidden = !saved.trimmed && saved.sheetCount < H.MAX_OBSERVATIONS;
  applyFilters();
  return config;
}

async function captureHistory(observation, config) {
  if (!config?.enabled || !observation) return;
  try {
    const captured = await write({ type: 'CAPTURE_HISTORY', generation: config.generation, observation });
    if (captured) await renderHistory();
    else if (observation.shifts.length || !observation.complete) {
      historyStatus(`History not saved. Requires a complete identified sheet with 1–${H.MAX_SHIFTS} shifts and active capture.`);
    }
  } catch (error) {
    historyStatus(`History could not be saved: ${error.message}`, true);
  }
}

async function configureHistory(action) {
  resetRestore();
  automaticToggle.disabled = toggle.disabled = clearButton.disabled = restoreFile.disabled = true;
  try {
    await write({ type: 'CONFIGURE_HISTORY', action });
    const messages = {
      clear: 'Saved history cleared.',
      enable: 'Capture on. Open the popup on each timesheet to save it.',
      disable: 'Capture paused. Saved hours retained.',
      'enable-automatic': 'Automatic capture on. Takes effect the next time you open or reload a timesheet.',
      'disable-automatic': 'Automatic capture off. Open the popup on each timesheet to save it.',
    };
    historyStatus(messages[action]);
  } catch (error) {
    historyStatus(`History setting could not be saved: ${error.message}`, true);
  } finally {
    try { await renderHistory(); }
    catch (error) { historyStatus(`Could not load history: ${error.message}`, true); }
    toggle.disabled = restoreFile.disabled = false;
    automaticToggle.disabled = !toggle.checked;
  }
}

function downloadFile(file, name) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(file);
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

function exportHistory() {
  const file = new Blob([H.toCSV(filtered)], { type: 'text/csv;charset=utf-8' });
  downloadFile(file, `jobx-saved-${filtered.year || 'all-years'}.csv`);
}

function exportHistoryWeeks() {
  if (!filtered?.days.size) return;
  const file = new Blob([H.toWeeklyCSV(filtered)], { type: 'text/csv;charset=utf-8' });
  downloadFile(file, `jobx-saved-weeks-${filtered.year || 'all-years'}.csv`);
}

async function backupHistory() {
  backupButton.disabled = true;
  try {
    const text = H.backupJSON(await storage.get(null));
    downloadFile(new Blob([text], { type: 'application/json' }), 'jobx-history.json');
  } catch {
    historyStatus('Could not back up saved history. Check local storage and backup limits.', true);
  } finally {
    backupButton.disabled = !saved.days.size;
  }
}

function resetRestore(message = '', error = false) {
  selection = null;
  restoreFile.value = '';
  restoreConfirm.hidden = restoreConfirm.disabled = restoreCancel.hidden = true;
  restoreStatus.classList.toggle('error', error);
  restoreStatus.textContent = message;
}

async function previewFile() {
  const file = restoreFile.files[0];
  if (!file) return resetRestore();
  if (!file.size || file.size > H.MAX_BACKUP_BYTES) {
    resetRestore('Choose a nonempty JobX JSON backup up to 4 MiB.', true);
    return;
  }
  // Each selection owns its read, including when the same file is reselected.
  const current = {};
  selection = current;
  restoreConfirm.hidden = restoreConfirm.disabled = true;
  restoreCancel.hidden = false;
  restoreStatus.classList.remove('error');
  restoreStatus.textContent = 'Reading backup…';
  try {
    const bytes = await file.arrayBuffer();
    if (selection !== current) return;
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    const records = await storage.get(null);
    if (selection !== current) return;
    const preview = H.previewRestore(records, text);
    const { sheets, jobs, shifts, days, first, last, adding, conflicts, overLimit } = preview;
    restoreStatus.textContent =
      `File: ${first} – ${last}. Sheets: ${sheets} · Jobs: ${jobs} · Distinct shifts: ${shifts} · Days: ${days}. ` +
      `Sheets to add: ${adding} · Local matches kept: ${conflicts} · Skipped at limit: ${overLimit}. ` +
      'Local shifts win overlaps. Capture settings stay unchanged.';
    if (adding) {
      current.text = text;
      current.revision = preview.revision;
      restoreConfirm.hidden = restoreConfirm.disabled = false;
    }
  } catch {
    if (selection === current) resetRestore('Cannot preview this file. Choose a valid JobX history v1 backup.', true);
  }
}

async function confirmRestore() {
  if (!selection?.text) return;
  const { text, revision } = selection;
  resetRestore('Restoring…');
  automaticToggle.disabled = toggle.disabled = clearButton.disabled = restoreFile.disabled = backupButton.disabled = true;
  try {
    const count = await write({ type: 'RESTORE_HISTORY', confirmed: true, text, revision });
    resetRestore(`Restore complete. Sheets added: ${count}.`);
    try { await renderHistory(); }
    catch { historyStatus('History restored, but could not refresh. Reopen the popup.', true); }
  } catch {
    resetRestore('Restore failed. History may have changed or storage may be full. Preview the backup again.', true);
  } finally {
    toggle.disabled = restoreFile.disabled = false;
    automaticToggle.disabled = !toggle.checked;
    clearButton.disabled = backupButton.disabled = !saved.days.size;
  }
}

function initHistory() {
  grid.addEventListener('scroll', updateMonthHeading);
  document.getElementById('payday-tab').addEventListener('click', () => showView('payday'));
  document.getElementById('period-tab').addEventListener('click', () => showView('period'));
  document.getElementById('history-tab').addEventListener('click', () => showView('history'));
  document.getElementById('older-days').addEventListener('click', () => { historyOffset++; selectedDay = ''; renderHistoryGrid(); });
  document.getElementById('newer-days').addEventListener('click', () => { historyOffset--; selectedDay = ''; renderHistoryGrid(); });
  previousWeek.addEventListener('click', () => moveWeek(selectedDay, -1));
  nextWeek.addEventListener('click', () => moveWeek(selectedDay, 1));
  jobScope.addEventListener('change', applyFilters);
  yearScope.addEventListener('change', applyFilters);
  toggle.addEventListener('change', () => configureHistory(toggle.checked ? 'enable' : 'disable'));
  automaticToggle.addEventListener('change', () => configureHistory(automaticToggle.checked ? 'enable-automatic' : 'disable-automatic'));
  clearButton.addEventListener('click', () => {
    if (confirm('Clear all saved history across jobs and years? Pay-period data, wages and Payday comparisons are unaffected.')) configureHistory('clear');
  });
  planner.addEventListener('toggle', openPlan);
  targetInput.addEventListener('input', renderPlan);
  extraInput.addEventListener('input', renderPlan);
  document.getElementById('goal-form').addEventListener('submit', saveWeeklyGoal);
  exportButton.addEventListener('click', exportHistory);
  exportWeeksButton.addEventListener('click', exportHistoryWeeks);
  backupButton.addEventListener('click', backupHistory);
  restoreFile.addEventListener('click', () => resetRestore());
  restoreFile.addEventListener('change', previewFile);
  restoreFile.addEventListener('cancel', () => resetRestore());
  restoreCancel.addEventListener('click', () => resetRestore('Restore canceled.'));
  restoreConfirm.addEventListener('click', confirmRestore);
  document.getElementById('history-options').addEventListener('toggle', event => {
    if (!event.target.open && selection) resetRestore();
  });
}

function formatHours(h) {
  if (h <= 0) return '0h';
  const minutes = Math.round(h * 60);
  const whole = Math.floor(minutes / 60);
  const mins = minutes % 60;
  if (mins === 0) return `${whole}h`;
  if (whole === 0) return `${mins}m`;
  return `${whole}h ${mins}m`;
}

function formatCurrency(v) {
  if (!Number.isFinite(v)) return '';
  return `$${v.toFixed(2)}`;
}

function normalizeJobTitle(title) {
  return String(title || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

// Price the visible shifts independently for each subtotal. A rate for one
// job (or week) doesn't mean every hour has a known value.
function earnings(days, totalHours) {
  let pricedMinutes = 0;
  let centMinutes = 0;
  for (const day of days) {
    for (const { hours, hourlyWage } of day.segments) {
      if (!Number.isFinite(hourlyWage) || hourlyWage < 0) continue;
      const minutes = Math.round(hours * 60);
      pricedMinutes += minutes;
      centMinutes += Math.round(hourlyWage * 100) * minutes;
    }
  }
  const totalMinutes = Math.round(totalHours * 60);
  const missing = pricedMinutes < totalMinutes;
  if (!pricedMinutes) {
    return { missing, amount: missing ? 'Rate missing' : '—', coverage: '', label: missing ? ' · rate missing' : '' };
  }
  const amount = formatCurrency(Math.round(centMinutes / 60) / 100);
  const coverage = missing ? ` for ${formatHours(pricedMinutes / 60)} of ${formatHours(totalHours)}` : '';
  return { missing, amount, coverage, label: ` · est ${amount}${coverage}` };
}

function render(days) {
  if (!days.length) {
    setStatus('No entries found on this page.', true);
    return;
  }
  const maxHours = Math.max(8, ...days.map((d) => d.hours));
  const total = days.reduce((s, d) => s + d.hours, 0);
  const workedDays = days.filter((d) => d.hours > 0).length;
  const today = H.calendarKey(new Date());

  const period = earnings(days, total);
  document.getElementById('total-hours').textContent = formatHours(total);
  document.getElementById('worked-days').textContent = String(workedDays);
  document.getElementById('daily-average').textContent = formatHours(total / Math.max(workedDays, 1));
  const pay = document.getElementById('pay-total');
  pay.textContent = period.amount;
  pay.classList.toggle('unpriced', period.missing && !period.coverage);
  document.getElementById('pay-coverage').textContent = period.coverage.trim();
  summaryEl.hidden = false;

  chartEl.innerHTML = '';
  for (let i = 0; i < days.length; i++) {
    const d = days[i];
    const totalPct = Math.max(0, Math.min(100, (d.hours / maxHours) * 100));
    const el = document.createElement('div');
    el.className = 'day' + (d.key === today ? ' today' : '');
    el.title = `${d.date}: ${formatHours(d.hours)}`;

    let segmentsHtml = '';
    if (d.segments && d.segments.length > 0) {
      for (const seg of d.segments) {
        const segPct = d.hours > 0 ? (seg.hours / d.hours) * totalPct : 0;
        segmentsHtml += `<div class="bar-seg" style="height:${segPct}%;background:${seg.color}"></div>`;
      }
    } else if (d.hours > 0) {
      segmentsHtml = `<div class="bar-seg" style="height:${totalPct}%;background:var(--bar)"></div>`;
    }

    el.innerHTML = `
      <div class="hours ${d.hours === 0 ? 'zero' : ''}">${formatHours(d.hours)}</div>
      <div class="bar-wrap">
        ${segmentsHtml}
      </div>
      <div class="weekday">${d.weekday} ${Number(d.key.slice(-2))}</div>
    `;
    chartEl.appendChild(el);

    // Insert weekly subtotal after every 7 days
    if ((i + 1) % 7 === 0) {
      const weekDays = days.slice(i - 6, i + 1);
      const weekTotal = weekDays.reduce((s, wd) => s + wd.hours, 0);
      const weekWorked = weekDays.filter(wd => wd.hours > 0).length;
      const weekEl = document.createElement('div');
      weekEl.className = 'week-total';
      weekEl.innerHTML = `<span class="week-range">${esc(weekDays[0].label)} – ${esc(d.label)}</span>` +
        `<span class="week-total-hours">${formatHours(weekTotal)}</span>` +
        (weekWorked > 0 ? ` · ${weekWorked} day${weekWorked === 1 ? '' : 's'}` : '') +
        earnings(weekDays, weekTotal).label;
      chartEl.appendChild(weekEl);
    }
  }
  return period;
}

function setStatus(msg, isError) {
  statusEl.textContent = msg;
  statusEl.classList.toggle('error', !!isError);
}

function esc(str) {
  const el = document.createElement('span');
  el.textContent = str || '';
  return el.innerHTML.replace(/"/g, '&quot;');
}

const JOB_COLORS = [
  '#16836b', '#8974d8', '#db782d', '#3576bc',
  '#db2777', '#ca8a04', '#0891b2', '#dc2626',
];

function mergeTimesheets(currentResp, timesheets, wagesByJob, currentTsId) {
  const days = currentResp.window.days.map(d => ({ ...d, hours: currentTsId ? 0 : d.hours, segments: [] }));
  const jobSummaries = [];
  const jobOrder = Object.keys(timesheets).filter(id => id !== currentTsId);
  if (currentTsId) jobOrder.unshift(currentTsId);

  // Sum unrounded hours within the visible fortnight, current sheet first.
  for (const tsId of jobOrder) {
    const isCurrent = tsId === currentTsId;
    const sheet = isCurrent ? currentResp : timesheets[tsId];
    if (!sheet?.byDay) continue;
    const jobTitle = sheet.jobTitle || 'Unknown Job';
    const key = normalizeJobTitle(jobTitle);
    const hourlyWage = Object.hasOwn(wagesByJob, key) ? wagesByJob[key].hourlyWage : undefined;
    const color = JOB_COLORS[jobSummaries.length % JOB_COLORS.length];
    let totalHours = 0;
    for (const day of days) {
      const hours = sheet.byDay[day.key];
      if (!(hours > 0)) continue;
      day.segments.push({ tsId, hours, color, hourlyWage });
      day.hours += hours;
      totalHours += hours;
    }
    if (isCurrent || totalHours) jobSummaries.push({ tsId, jobTitle, totalHours, isCurrent, color, hourlyWage });
  }
  return { days, jobSummaries };
}

function renderLegend(jobSummaries) {
  const legendEl = document.getElementById('legend');
  if (!legendEl) return;
  if (jobSummaries.length === 0) {
    legendEl.style.display = 'none';
    return;
  }
  legendEl.style.display = '';
  legendEl.innerHTML = jobSummaries.map(j =>
    `<span class="legend-item${j.isCurrent ? ' current' : ''}"><span class="legend-dot" style="background:${j.color}"></span>${esc(j.jobTitle)} <span class="legend-hours">${formatHours(j.totalHours)}</span>${Number.isFinite(j.hourlyWage) && j.hourlyWage >= 0 ? ` <span class="legend-hours">@ ${formatCurrency(j.hourlyWage)}/h</span>` : ' · rate missing'}</span>`
  ).join('');
}

async function renderManagement(timesheets, currentResp) {
  const currentTsId = currentResp?.tsId;
  const mgmtEl = document.getElementById('management');
  const listEl = document.getElementById('timesheet-list');
  if (!mgmtEl || !listEl) return;

  if (!timesheets) {
    const stored = await chrome.storage.local.get('timesheets');
    timesheets = stored.timesheets || {};
  }

  const entries = Object.values(timesheets);
  if (entries.length === 0) {
    mgmtEl.style.display = 'none';
    return;
  }

  mgmtEl.style.display = '';
  listEl.innerHTML = entries.map(ts => `
    <div class="ts-item${ts.tsId === currentTsId ? ' ts-current' : ''}" data-tsid="${esc(ts.tsId)}">
      <div class="ts-info">
        <span class="ts-title">${esc(ts.jobTitle || 'Unknown Job')}</span>
        <span class="ts-period">${esc(ts.payPeriod || '')}</span>
      </div>
      ${ts.tsId === currentTsId
        ? '<span class="ts-badge">current</span>'
        : `<button class="ts-remove" data-tsid="${esc(ts.tsId)}" title="Remove">\u2715</button>`}
    </div>
  `).join('');

  listEl.querySelectorAll('.ts-remove').forEach(btn => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const tsId = btn.dataset.tsid;
      btn.disabled = true;
      try {
        await write({ type: 'REMOVE_TIMESHEET', tsId });
        if (currentResp) await showPeriod(currentResp);
        else await renderManagement();
      } catch (error) {
        btn.disabled = false;
        setStatus(`Could not remove timesheet: ${error.message}`, true);
      }
    });
  });
}

async function showPeriod(resp) {
  const { timesheets = {}, wagesByJob = {} } = await storage.get(['timesheets', 'wagesByJob']);
  const { days, jobSummaries } = mergeTimesheets(resp, timesheets, wagesByJob, resp.tsId);
  const period = render(days);
  renderLegend(jobSummaries);
  document.getElementById('job-title').textContent = !jobSummaries.length && resp.jobTitle && resp.jobTitle !== 'Unknown Job' ? resp.jobTitle : '';
  await renderManagement(timesheets, resp);
  if (resp.cacheError) {
    setStatus(`Pay period could not be saved: ${resp.cacheError}`, true);
  } else if (resp.entries.length) {
    setStatus(period?.missing ? 'Open the extension on your dashboard to load missing rates.' : '');
  }
}

async function main() {
  let config;
  try { config = await renderHistory(); }
  catch (error) { historyStatus(`Could not load history: ${error.message}`, true); }
  toggle.disabled = false;
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const url = tab && tab.url ? tab.url.toLowerCase() : '';

  if (!tab || !tab.url) {
    setStatus('Open a JobX timesheet to see your hours.');
    await renderManagement();
    return;
  }

  if (url.includes('jobx_userdashboard.aspx')) {
    try {
      const resp = await chrome.tabs.sendMessage(tab.id, { type: 'GET_WAGE_DATA' });
      if (!resp || !resp.ok) {
        setStatus(resp && resp.error ? `Error: ${resp.error}` : 'No response from page.', true);
        return;
      }
      summaryEl.hidden = true;
      chartEl.innerHTML = '';
      const jobTitleEl = document.getElementById('job-title');
      if (jobTitleEl) {
        jobTitleEl.textContent = 'Wage Sync';
        jobTitleEl.style.display = 'block';
      }
      const unavailable = resp.unavailable ? ` · ${resp.unavailable} missing or conflicting` : '';
      setStatus(`Rates synced: ${resp.count}${unavailable}. Open a timesheet to see earnings.`, false);
      await renderManagement();
      return;
    } catch (err) {
      setStatus(`Could not read dashboard: ${err.message}. Try reloading the page.`, true);
      return;
    }
  }

  if (!url.includes('tsx_stumanagetimesheet.aspx')) {
    setStatus('Open a JobX timesheet to see your hours.');
    await renderManagement();
    return;
  }

  try {
    const resp = await chrome.tabs.sendMessage(tab.id, { type: 'GET_TIMESHEET_DATA' });
    if (!resp || !resp.ok) {
      setStatus(resp && resp.error ? `Error: ${resp.error}` : 'No response from page.', true);
      return;
    }

    await Promise.all([showPeriod(resp), captureHistory(resp.observation, config)]);
  } catch (err) {
    setStatus(`Could not read page: ${err.message}. Try reloading the timesheet page.`, true);
  }
}

initHistory();
main().catch(err => setStatus(`Could not load local data: ${err.message}`, true));

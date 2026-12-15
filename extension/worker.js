importScripts('history.js');
importScripts('comparisons.js');

const storage = chrome.storage.local;

function isPastWeek(sheet, start) {
  const keys = Object.keys(sheet?.byDay || {});
  return keys.length > 0 && keys.every(key => key < start);
}

// Define an own property even for a title or timesheet ID named "__proto__".
function put(dictionary, key, value) {
  Object.defineProperty(dictionary, key, { value, enumerable: true, writable: true, configurable: true });
}

async function updateTimesheets(message) {
  const { tsId, jobTitle, payPeriod, entries, byDay, submitted } = message;
  const { timesheets = {} } = await storage.get('timesheets');
  const existing = Object.hasOwn(timesheets, tsId) ? timesheets[tsId] : null;
  if (message.type === 'REMOVE_TIMESHEET') {
    if (!existing) return;
    delete timesheets[tsId];
    await storage.set({ timesheets });
    return;
  }

  const now = new Date();
  const lastUpdated = now.toISOString();
  now.setDate(now.getDate() - now.getDay());
  const start = JobXHistory.calendarKey(now);
  // Keep week one only for sheets with the same confirmed current
  // fortnight. Apply the same rule when reopening a blank submitted sheet.
  now.setDate(now.getDate() - 7);
  const previousSunday = JobXHistory.calendarKey(now);
  const expired = sheet => {
    const samePeriod = message.confirmedStart === previousSunday && sheet?.payPeriod === payPeriod;
    return isPastWeek(sheet, samePeriod ? previousSunday : start);
  };
  if (!entries.length) {
    if (!submitted || !expired(existing)) return existing;
    delete timesheets[tsId];
    await storage.set({ timesheets });
    return null;
  }
  for (const id of Object.keys(timesheets)) {
    if (id !== tsId && expired(timesheets[id])) delete timesheets[id];
  }
  put(timesheets, tsId, { tsId, jobTitle, payPeriod, lastUpdated, entries, byDay });
  await storage.set({ timesheets });
}

async function saveWages(wages) {
  const { wagesByJob = {} } = await storage.get('wagesByJob');
  const lastUpdated = new Date().toISOString();
  const observed = new Map();
  for (const { jobTitle, hourlyWage } of wages) {
    const key = jobTitle.trim().toLowerCase().replace(/\s+/g, ' ');
    if (!key) continue;
    const rate = Number.isFinite(hourlyWage) && hourlyWage >= 0 ? hourlyWage : null;
    const prior = observed.get(key);
    // A title can identify multiple hires. A blank rate or disagreement
    // anywhere in this refresh must not inherit a wage or guess a winner.
    const agreed = !prior || prior.hourlyWage === rate ? rate : null;
    observed.set(key, { jobTitle, hourlyWage: agreed, lastUpdated });
  }
  let unavailable = 0;
  for (const [key, wage] of observed) {
    if (wage.hourlyWage === null) unavailable++;
    put(wagesByJob, key, wage);
  }
  await storage.set({ wagesByJob });
  return { count: observed.size - unavailable, unavailable };
}

function timesheetSender(sender) {
  if (!sender.tab || sender.frameId !== 0 || (sender.documentLifecycle && sender.documentLifecycle !== 'active')) return null;
  try {
    const url = new URL(sender.url);
    if (url.protocol !== 'https:' || url.port ||
        !/^(?:[a-z0-9-]+\.)*studentemployment\.ngwebsolutions\.com$/.test(url.hostname) ||
        url.pathname.split('/').pop().toLowerCase() !== 'tsx_stumanagetimesheet.aspx') return null;
    const ids = [...url.searchParams].filter(([key]) => key.toLowerCase() === 'tsid');
    const tsId = ids.length === 1 && ids[0][1];
    return tsId ? { host: url.hostname, tsId } : null;
  } catch { return null; }
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  let operation;
  switch (message.type) {
    case 'SAVE_TIMESHEET':
    case 'REMOVE_TIMESHEET':
      operation = JobXHistory.enqueueWrite(() => updateTimesheets(message));
      break;
    case 'SAVE_WAGES':
      operation = JobXHistory.enqueueWrite(() => saveWages(message.wages));
      break;
    case 'CAPTURE_HISTORY':
      if (sender.url !== chrome.runtime.getURL('popup.html')) {
        respond({ ok: false, error: 'Open the popup to save this sheet manually.' });
        return;
      }
      operation = JobXHistory.capture(storage, message.observation, message.generation, { recoverable: true });
      break;
    case 'GET_AUTOMATIC_CAPTURE': {
      const page = timesheetSender(sender);
      operation = page ? storage.get(JobXHistory.SETTINGS).then(values => {
        const config = values[JobXHistory.SETTINGS];
        return config?.enabled === true && config.automatic === true ? config.generation : null;
      }) : Promise.resolve(null);
      break;
    }
    case 'CAPTURE_VISITED_TIMESHEET': {
      const page = timesheetSender(sender);
      const observation = message.observation;
      operation = page && observation?.host === page.host && observation.tsId === page.tsId ?
        JobXHistory.capture(storage, observation, message.generation, { automatic: true, recoverable: true }) :
        Promise.resolve(false);
      break;
    }
    case 'RESTORE_HISTORY':
      if (sender.url !== chrome.runtime.getURL('popup.html') || message.confirmed !== true) {
        respond({ ok: false, error: 'Confirm restore in the popup.' });
        return;
      }
      operation = JobXHistory.restore(storage, message.text, message.revision);
      break;
    case 'EDIT_PAYDAY_COMPARISONS':
      if (sender.url !== chrome.runtime.getURL('popup.html') || message.confirmed !== true) {
        respond({ ok: false, error: 'Confirm deletion in History options.' });
        return;
      }
      operation = JobXComparisons.edit(storage, message);
      break;
    case 'SAVE_WEEKLY_GOAL':
      if (sender.url !== chrome.runtime.getURL('popup.html')) {
        respond({ ok: false, error: 'Set the weekly goal in the popup.' });
        return;
      }
      operation = JobXHistory.saveWeeklyGoal(storage, message.hours);
      break;
    case 'CONFIGURE_HISTORY':
      if (sender.url !== chrome.runtime.getURL('popup.html')) {
        respond({ ok: false, error: 'Change history settings in the popup.' });
        return;
      }
      operation = JobXHistory.configure(storage, message.action);
      break;
    default:
      return;
  }
  operation.then(value => respond({ ok: true, value }), error => respond({ ok: false, error: error.message }));
  return true;
});

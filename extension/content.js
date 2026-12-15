(() => {
  const DATE_RE = /(Sunday|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday),\s+(January|February|March|April|May|June|July|August|September|October|November|December)\s+(\d{1,2}),\s+(\d{4})/;
  const MONTHS = {
    January: 0, February: 1, March: 2, April: 3, May: 4, June: 5,
    July: 6, August: 7, September: 8, October: 9, November: 10, December: 11,
  };

  function parseDate(text) {
    const m = text.match(DATE_RE);
    if (!m) return null;
    const [, , monthName, day, year] = m;
    const date = new Date(Number(year), MONTHS[monthName], Number(day));
    const valid = date.getFullYear() === Number(year) && date.getMonth() === MONTHS[monthName] && date.getDate() === Number(day);
    return { date, valid };
  }

  function parseDuration(text) {
    // Look for patterns like "1 hr 33 mins", "45 mins", "2 hrs"
    const m = text.match(/(\d+)\s*hrs?(?:\s+(\d+)\s*mins?)?|(\d+)\s*mins?/i);
    if (!m) return 0;
    if (m[1]) {
      const hrs = Number(m[1]);
      const mins = m[2] ? Number(m[2]) : 0;
      return hrs + mins / 60;
    }
    if (m[3]) {
      return Number(m[3]) / 60;
    }
    return 0;
  }

  function extractEntries() {
    const entries = [];
    const shifts = [];
    let complete = true;
    const occurrences = new Map();
    document.querySelectorAll('tr').forEach((row) => {
      const text = row.innerText || row.textContent || '';
      if (!/\bEdit\b/.test(text) || !/\bDelete\b/.test(text)) return;
      const line = text.replace(/\s+/g, ' ');
      const parsed = parseDate(text);
      const hours = parseDuration(text.split(/Edit\s+Delete/i)[0].slice(-40));
      // Preserve the original visible parser, including its loose start time
      // and Date rollover behavior. History never gates pay-period entries.
      if (!parsed || hours <= 0 || !/(AM|PM)\s*\d{1,2}:\d{2}\s*(AM|PM)/i.test(line)) {
        complete = false;
        return;
      }
      const dateKey = toKey(parsed.date);
      entries.push({ dateKey, hours });

      const range = line.match(/\b(0?[1-9]|1[0-2]):([0-5]\d)\s*([AP]M)\s*(0?[1-9]|1[0-2]):([0-5]\d)\s*([AP]M)\b/i);
      if (!parsed.valid || !range || !Number.isFinite(hours) || hours > 24) {
        complete = false;
        return;
      }
      const start = `${Number(range[1])}:${range[2]}${range[3].toLowerCase()}`;
      const end = `${Number(range[4])}:${range[5]}${range[6].toLowerCase()}`;
      const base = `${dateKey}|${start}|${end}`;
      const count = (occurrences.get(base) || 0) + 1;
      occurrences.set(base, count);
      shifts.push({ id: `${base}|${count}`, dateKey, minutes: Math.round(hours * 60) });
    });
    return { entries, shifts, complete };
  }

  function toKey(date) {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  function aggregate(entries) {
    const byDay = {};
    for (const e of entries) {
      byDay[e.dateKey] = (byDay[e.dateKey] || 0) + e.hours;
    }
    return byDay;
  }

  // The first shift may be in week two. Only trust a heading if both
  // endpoints match a Sunday–Saturday fortnight containing that shift.
  function confirmedPeriodStart(sunday, label) {
    const range = label.match(/^([A-Za-z]+)\s+(\d{1,2})(?:,\s*(\d{4}))?\s*[-–—]\s*([A-Za-z]+)\s+(\d{1,2})(?:,\s*(\d{4}))?$/);
    if (!range) return null;
    const matches = (date, month, day, year) => date.getMonth() === MONTHS[month] &&
      date.getDate() === Number(day) && (!year || date.getFullYear() === Number(year));
    for (const offset of [0, -7]) {
      const start = new Date(sunday);
      start.setDate(start.getDate() + offset);
      const end = new Date(start);
      end.setDate(end.getDate() + 13);
      if (matches(start, range[1], range[2], range[3]) && matches(end, range[4], range[5], range[6])) return start;
    }
    return null;
  }

  function buildTwoWeekWindow(byDay, payPeriod) {
    const keys = Object.keys(byDay).sort();
    // Blank submitted sheets have no shifts. Check their heading against
    // today for cache expiry, but don't manufacture chart or history data.
    const sunday = keys.length ? new Date(`${keys[0]}T00:00:00`) : new Date();
    sunday.setDate(sunday.getDate() - sunday.getDay());
    const confirmed = confirmedPeriodStart(sunday, payPeriod);
    const confirmedStart = confirmed && toKey(confirmed);
    if (!keys.length) return { days: [], startKey: null, confirmedStart };
    const start = confirmed || sunday;
    const days = [];
    for (let i = 0; i < 14; i++) {
      const cur = new Date(start);
      cur.setDate(start.getDate() + i);
      const key = toKey(cur);
      days.push({
        key,
        date: key,
        weekday: cur.toLocaleDateString(undefined, { weekday: 'short' }),
        label: cur.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }),
        hours: Math.round((byDay[key] || 0) * 100) / 100,
      });
    }
    return { days, startKey: toKey(start), confirmedStart };
  }

  function isSubmittedOrLocked() {
    return /\b(sent|submitted|approved|locked|pending approval)\b/i.test(document.body.innerText || '');
  }

  function getTsId() {
    const params = new URLSearchParams(window.location.search);
    for (const [key, value] of params) {
      if (key.toLowerCase() === 'tsid') return value;
    }
    return null;
  }

  function hireField(name) {
    const labels = document.querySelectorAll('label');
    for (const label of labels) {
      if (label.textContent.trim() === name) {
        const parent = label.parentElement;
        if (parent) {
          const span = parent.querySelector('span');
          if (span) return span.textContent.trim();
        }
      }
    }
    return '';
  }

  function getPayPeriod() {
    const h3 = document.querySelector('#pp-tab h3');
    return h3 ? h3.textContent.trim() : '';
  }

  function parseWage(text) {
    // Read a single dollar amount. Stripping arbitrary characters would
    // turn negative wages or text such as "0 or more" into a valid rate.
    const amount = String(text || '').trim().match(
      /^\$?\s*(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?(?:\s*(?:\/\s*(?:hr|hour)|per\s+(?:hr|hour)|hourly))?$/i,
    );
    if (!amount) return null;
    const cents = Number(amount[1].replaceAll(',', '')) * 100 + Number((amount[2] || '').padEnd(2, '0'));
    return Number.isSafeInteger(cents) ? cents / 100 : null;
  }

  function extractDashboardWages() {
    const table = document.querySelector('#currHireTable');
    if (!table) return [];
    const rows = table.querySelectorAll('tbody tr');
    const wages = [];

    rows.forEach((row) => {
      const titleEl = row.querySelector('th[data-title="Job Title"] a, th[data-title="Job Title"], th[scope="row"] a, th[scope="row"]');
      const wageEl = row.querySelector('td[data-title="Wage"]');
      const jobTitle = titleEl ? titleEl.textContent.trim() : '';
      const hourlyWage = parseWage(wageEl ? wageEl.textContent : '');
      if (!jobTitle) return;
      wages.push({ jobTitle, hourlyWage });
    });

    return wages;
  }

  async function write(message) {
    const result = await chrome.runtime.sendMessage(message);
    if (!result?.ok) throw new Error(result?.error || 'Local storage unavailable');
    return result.value;
  }

  async function captureVisitedTimesheet() {
    // This content script already runs on JobX. Do not inspect the table
    // without a current opt-in, or open or scan any other page.
    if (window.location.pathname?.split('/').pop().toLowerCase() !== 'tsx_stumanagetimesheet.aspx') return;
    const tsId = getTsId();
    if (!tsId) return;
    try {
      const generation = await write({ type: 'GET_AUTOMATIC_CAPTURE' });
      if (!generation) return;
      const payPeriod = getPayPeriod();
      if (!payPeriod || getTsId() !== tsId) return;
      const jobTitle = hireField('Hire Title');
      if (!jobTitle) return;
      const { entries, shifts, complete } = extractEntries();
      if (!complete || !shifts.length) return;
      const { confirmedStart } = buildTwoWeekWindow(aggregate(entries), payPeriod);
      await write({
        type: 'CAPTURE_VISITED_TIMESHEET', generation,
        observation: { tsId, host: window.location.hostname, jobTitle, hireId: hireField('Hire ID'), shifts, complete, confirmedStart },
      });
    } catch {
      // No interruption on JobX; manual capture still reports storage errors.
    }
  }

  function visibleVisit() {
    if (document.visibilityState !== 'visible') return;
    document.removeEventListener('visibilitychange', visibleVisit);
    void captureVisitedTimesheet();
  }
  if (window.location.pathname?.split('/').pop().toLowerCase() === 'tsx_stumanagetimesheet.aspx') {
    document.addEventListener('visibilitychange', visibleVisit);
    visibleVisit();
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg && msg.type === 'GET_TIMESHEET_DATA') {
      try {
        const { entries, shifts, complete } = extractEntries();
        const byDay = aggregate(entries);
        const tsId = getTsId();
        const jobTitle = hireField('Hire Title') || 'Unknown Job';
        const payPeriod = getPayPeriod();
        const win = buildTwoWeekWindow(byDay, payPeriod);
        const observation = { tsId, host: window.location.hostname, jobTitle, hireId: hireField('Hire ID'), shifts, complete,
          confirmedStart: win.confirmedStart };
        let response = { ok: true, entries, byDay, window: win, tsId, jobTitle, payPeriod, observation };
        const save = tsId ? write({
          type: 'SAVE_TIMESHEET', tsId, jobTitle, payPeriod, entries, byDay,
          confirmedStart: win.confirmedStart, submitted: !entries.length && isSubmittedOrLocked(),
        }) : Promise.resolve();
        save
          .then((stored) => {
            if (stored && entries.length === 0 && stored.byDay) {
              response = {
                ...response,
                entries: stored.entries || [],
                byDay: stored.byDay,
                window: buildTwoWeekWindow(stored.byDay, stored.payPeriod || payPeriod),
                jobTitle: stored.jobTitle || jobTitle,
                payPeriod: stored.payPeriod || payPeriod,
              };
            }
          })
          .catch(error => { response.cacheError = error.message; })
          .finally(() => sendResponse(response));
      } catch (err) {
        sendResponse({ ok: false, error: String(err && err.message || err) });
      }
      return true;
    }

    if (msg && msg.type === 'GET_WAGE_DATA') {
      try {
        const wages = extractDashboardWages();
        const save = wages.length ? write({ type: 'SAVE_WAGES', wages }) : Promise.resolve({ count: 0, unavailable: 0 });
        save.then(result => sendResponse({ ok: true, wages, ...result }),
          error => sendResponse({ ok: false, error: error.message }));
      } catch (err) {
        sendResponse({ ok: false, error: String(err && err.message || err) });
      }
      return true;
    }
  });
})();

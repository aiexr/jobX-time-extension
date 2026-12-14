// Only aggregate snapshots explicitly saved in Payday. No job identifiers or shift records.
const JobXComparisons = (() => {
  const KEY = 'paydayComparisonsV1';
  const LIMIT = 104;
  const fields = ['start', 'end', 'gross', 'estimate', 'minutes', 'oneJob', 'overlaps', 'trimmed'];

  function valid(row) {
    if (!row || typeof row !== 'object' || Array.isArray(row) ||
        Object.keys(row).length !== fields.length || !fields.every(key => Object.hasOwn(row, key))) return false;
    const { start, end, gross, estimate, minutes, oneJob, overlaps, trimmed } = row;
    return JobXHistory.localDay(start) && JobXHistory.localDay(end) &&
      new Date(start + 'T00:00Z').getUTCDay() === 0 && Date.parse(end) - Date.parse(start) === 13 * 86400000 &&
      Number.isSafeInteger(minutes) && minutes > 0 && minutes <= 1440 * JobXHistory.MAX_OBSERVATIONS * JobXHistory.MAX_SHIFTS &&
      Number.isSafeInteger(gross) && gross >= 0 && gross < 1e12 &&
      Number.isSafeInteger(estimate) && estimate >= 0 && estimate <= Math.round(minutes * 99999999 / 60) &&
      [oneJob, overlaps, trimmed].every(value => typeof value === 'boolean');
  }

  const same = (a, b) => fields.every(key => a[key] === b[key]);
  // null means unreadable, not empty. Never replace malformed storage on save.
  function read(records) {
    const rows = records[KEY];
    if (rows === undefined) return [];
    return Array.isArray(rows) && rows.length <= LIMIT && rows.every(valid) ? rows : null;
  }

  function edit(storage, message) {
    return JobXHistory.enqueueWrite(async () => {
      const rows = read(await storage.get(KEY));
      if (message.action === 'clear') {
        // Don't clear another popup's newly saved comparisons.
        if (rows === null ? message.expected !== null :
          !Array.isArray(message.expected) || rows.length !== message.expected.length ||
          !rows.every((row, i) => valid(message.expected[i]) && same(row, message.expected[i]))) {
          throw new Error('Comparisons changed.');
        }
        await storage.remove(KEY);
        return;
      }
      if (!rows || !valid(message.row)) throw new Error('Invalid comparison.');
      const index = rows.findIndex(item => same(item, message.row));
      if (message.action === 'save') {
        if (index !== -1) return;
        if (rows.length >= LIMIT) throw new Error('Comparison limit reached.');
        rows.unshift(message.row);
      } else if (message.action === 'delete') {
        if (index === -1) return;
        rows.splice(index, 1);
      } else throw new Error('Unknown action.');
      if (rows.length) await storage.set({ [KEY]: rows });
      else await storage.remove(KEY);
    });
  }

  return { KEY, LIMIT, same, read, edit };
})();

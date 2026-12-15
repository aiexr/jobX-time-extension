// Offline acceptance of the exact locally available JobX extension. This uses
// an existing Playwright Core installation and installed browser, never an install.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
// Resolve once so the printed SHA always identifies the archived extension.
const pin = process.env.JOBX_FIXTURE_COMMIT ??
  execFileSync('git', ['rev-parse', '--verify', 'HEAD^{commit}'], { cwd: root, encoding: 'utf8' }).trim();
assert.match(pin, /^[0-9a-f]{40}$/, 'JOBX_FIXTURE_COMMIT must be a full lowercase commit SHA');
assert.equal(execFileSync('git', ['cat-file', '-t', pin], { cwd: root, encoding: 'utf8' }).trim(), 'commit');
const origin = 'jobx-fixture.studentemployment.ngwebsolutions.com';
const sheet = `https://${origin}/tsx_stuManageTimesheet.aspx?tsID=fixture-local`;
const dashboard = 'https://' + origin + '/jobx_userDashboard.aspx?fixture=';
const rates = new Map([
  [dashboard + 'known', [['Synthetic Desk', '$16.50']]],
  [dashboard + 'blank', [['Synthetic Desk', '']]],
  [dashboard + 'zero', [['Synthetic Desk', '$0.00']]],
  [dashboard + 'conflict', [['SYNTHETIC DESK', '$20.00'], ['Synthetic  Desk', '$28.00']]],
]);
const key = `history:observation:${origin}|fixture-local`;
const newKey = `history:observation:${origin}|fixture-new`;
const modulePath = process.env.PLAYWRIGHT_CORE_PATH;
const executablePath = process.env.CHROMIUM_EXECUTABLE;
if (!modulePath || !isAbsolute(modulePath) || !executablePath || !isAbsolute(executablePath)) {
  throw new Error('Set PLAYWRIGHT_CORE_PATH to the absolute installed Playwright Core entry file and CHROMIUM_EXECUTABLE to the installed browser executable.');
}
const pw = await import(pathToFileURL(modulePath).href);
const { chromium } = pw.default ?? pw;
const html = await readFile(new URL('./fixtures/browser-timesheet.html', import.meta.url), 'utf8');
const work = await mkdtemp(join(tmpdir(), 'jobx-browser-fixture-'));
let browser;
try {
  const tar = execFileSync('git', ['archive', pin, 'extension'], { cwd: root });
  execFileSync('tar', ['-xf', '-'], { cwd: work, input: tar });
  const extension = await realpath(join(work, 'extension'));
  browser = await chromium.launchPersistentContext(join(work, 'profile'), {
    executablePath,
    headless: process.env.JOBX_FIXTURE_HEADFUL !== '1',
    timeout: 12000,
    ignoreDefaultArgs: ['--disable-extensions'],
    args: [
      '--enable-unsafe-extension-debugging',
      '--disable-background-networking', '--disable-component-update', '--disable-sync',
      '--disable-default-apps', '--no-first-run',
      '--host-resolver-rules=MAP * ~NOTFOUND',
      '--proxy-server=http://127.0.0.1:9',
    ],
    serviceWorkers: 'allow',
  });
  browser.setDefaultTimeout(5000);
  let fixtureHits = 0;
  const unexpected = [];
  // The fixture has the existing manifest's URL shape, but is fulfilled from
  // disk before any network request. All other HTTP(S) traffic is aborted;
  // browser-wide DNS and proxy settings also fail closed for engine requests.
  await browser.route(url => ['http:', 'https:'].includes(url.protocol), async route => {
    const req = route.request();
    if (req.url() === sheet && req.method() === 'GET') {
      fixtureHits++;
      await route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: html });
    } else if (rates.has(req.url()) && req.method() === 'GET') {
      const rows = rates.get(req.url()).map(([title, wage]) =>
        '<tr><th scope="row">' + title + '</th><td data-title="Wage">' + wage + '</td></tr>').join('');
      const body = '<!doctype html><title>Synthetic wages</title><table id="currHireTable"><tbody>' + rows + '</tbody></table>';
      await route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body });
    } else {
      unexpected.push(req.url());
      await route.abort('blockedbyclient');
    }
  });
  const page = browser.pages()[0] ?? await browser.newPage();
  const cdp = await browser.browser().newBrowserCDPSession();
  const findWorkerTargets = async () => {
    const { targetInfos } = await cdp.send('Target.getTargets', { filter: [{ type: 'service_worker' }] });
    return targetInfos.filter(target => /^chrome-extension:\/\/[a-z]{32}\/worker\.js$/.test(target.url));
  };
  const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
  // Await each asynchronous storage sample before testing the result.
  const poll = async (sample, matches, description) => {
    const deadline = Date.now() + 7000;
    while (Date.now() < deadline) {
      const value = await sample();
      if (matches(value)) return value;
      await pause(100);
    }
    throw new Error(`Timed out waiting for ${description}.`);
  };
  const manifest = JSON.parse(await readFile(join(extension, 'manifest.json'), 'utf8'));
  // Load only the archived directory in this throwaway profile. The MV3 worker
  // can be dormant, so identify the extension before checking worker targets.
  const { id: extensionId } = await cdp.send('Extensions.loadUnpacked', { path: extension });
  assert.match(extensionId, /^[a-z]{32}$/);
  const { extensions } = await cdp.send('Extensions.getExtensions');
  const listed = extensions.find(item => item.id === extensionId);
  assert.ok(listed, 'The loaded extension ID is missing from the disposable profile.');
  assert.equal(listed.enabled, true, 'The fixture extension is disabled in the disposable profile.');
  assert.equal(listed.name, manifest.name);
  assert.equal(listed.path, extension);

  const popup = await browser.newPage();
  const popupUrl = `chrome-extension://${extensionId}/popup.html`;
  const workerUrl = `chrome-extension://${extensionId}/worker.js`;
  // Like the address bar, use a browser-initiated typed navigation. Do not
  // loosen web_accessible_resources or grant Chrome any additional permissions.
  const popupCdp = await browser.newCDPSession(popup);
  await popupCdp.send('Page.enable');
  const navigation = await popupCdp.send('Page.navigate', { url: popupUrl, transitionType: 'typed' });
  if (navigation.errorText) {
    throw new Error(`Unpacked popup navigation rejected: ${navigation.errorText} (extension enabled=${listed.enabled}). Check that this Chromium build allows unpacked extensions.`);
  }
  await popup.waitForURL(popupUrl, { waitUntil: 'domcontentloaded' });
  assert.deepEqual(await popup.evaluate(() => {
    const manifest = chrome.runtime.getManifest();
    return { name: manifest.name, version: manifest.version, worker: manifest.background.service_worker };
  }), { name: manifest.name, version: manifest.version, worker: 'worker.js' });
  // GET_AUTOMATIC_CAPTURE is read-only and responds with null from the popup.
  // A response from the real onMessage listener proves the MV3 worker executed.
  const wake = await popup.evaluate(() => chrome.runtime.sendMessage({ type: 'GET_AUTOMATIC_CAPTURE' }));
  assert.deepEqual(wake, { ok: true, value: null });
  let target;
  for (let attempt = 0; !target && attempt < 20; attempt++) {
    target = (await findWorkerTargets()).find(worker => worker.url === workerUrl);
    if (!target) await pause(100);
  }
  assert.ok(target, 'Browser-level target discovery did not report the awakened JobX worker.');
  // Opening the popup as a page may synchronize the legacy pay-period view.
  // The acceptance assertions concern optional, long-term history only.
  await popup.locator('#history-tab').click();
  const capture = popup.locator('#capture-toggle');
  const automatic = popup.locator('#automatic-capture');
  await capture.waitFor({ state: 'visible' });
  await popup.waitForFunction(() => !document.getElementById('capture-toggle').disabled);
  assert.equal(await popup.locator('#history-data').isVisible(), false);
  assert.equal(await popup.locator('#history-empty').isVisible(), true);
  assert.equal(await popup.locator('#clear-history').isVisible(), false);
  await popup.locator('#history-options > summary').click();
  assert.equal(await popup.locator('#clear-history').isVisible(), true);
  assert.equal(await capture.isChecked(), false);
  assert.equal(await automatic.isChecked(), false);
  assert.equal(await automatic.isDisabled(), true);
  await page.bringToFront();
  await page.goto(sheet);
  const storage = () => popup.evaluate(() => chrome.storage.local.get(null));
  const snapshots = records => Object.keys(records).filter(k => k.startsWith('history:observation:'));
  assert.deepEqual(snapshots(await storage()), []);
  assert.ok(fixtureHits >= 1);

  await popup.bringToFront();
  await capture.check();
  await poll(storage, records => records.historySettings?.enabled === true, 'manual capture to enable');
  await page.bringToFront();
  await page.reload();
  // Confirm the exact real MV3 content script is reachable without saving:
  // the fixture has no wage table, so this request is read-only.
  const content = await poll(() => popup.evaluate(async url => {
    const tabs = await chrome.tabs.query({});
    const tab = tabs.find(t => t.url === url);
    if (!tab) return null;
    try { return await chrome.tabs.sendMessage(tab.id, { type: 'GET_WAGE_DATA' }); }
    catch { return null; } // document_idle script may not yet be listening
  }, sheet), Boolean, 'the synthetic content script to respond');
  assert.deepEqual(content, { ok: true, wages: [], count: 0, unavailable: 0 });
  assert.deepEqual(snapshots(await storage()), []);
  assert.equal(await automatic.isChecked(), false);

  await popup.bringToFront();
  await automatic.check();
  await poll(storage, records => records.historySettings?.automatic === true, 'automatic capture to enable');
  await page.bringToFront();
  await page.reload();
  let observed;
  try {
    observed = await poll(storage, records => records[key]?.shifts?.length === 1, 'automatic capture of one fixture shift');
  } catch (error) {
    // Inspect synthetic fixture shape after a failure, not an actual JobX record.
    const diagnostics = await page.evaluate(() => ({
      visibility: document.visibilityState,
      tableRows: document.querySelectorAll('tr').length,
      rowHasTimeAndDuration: /9:00 AM\s+10:00 AM\s+1 hr/.test(document.querySelector('tr')?.innerText ?? ''),
    }));
    const all = await storage();
    throw new Error(`${error.message} Fixture state: ${JSON.stringify(diagnostics)}, automatic=${all.historySettings?.automatic}, observations=${snapshots(all).length}.`);
  }
  assert.equal(observed[key].shifts[0].minutes, 60);
  assert.equal(observed[key].confirmedStart, '2025-03-09');
  assert.deepEqual(snapshots(observed), [key]);

  await popup.bringToFront();
  await capture.uncheck();
  const before = await poll(storage, records => records.historySettings?.enabled === false, 'capture to pause');
  const backup = (tsId, minutes, day) => ({
    host: origin, tsId, hireId: '', jobTitle: 'Synthetic Desk',
    shifts: [{ id: `${day}|9:00am|10:00am|1`, dateKey: day, minutes }],
  });
  const file = {
    name: 'synthetic-jobx-history.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ format: 'jobx-history', version: 1,
      snapshots: [backup('fixture-local', 15, '2025-03-09'), backup('fixture-new', 120, '2025-03-10')] })),
  };
  const restore = popup.locator('#restore-file');
  const confirmRestore = popup.locator('#restore-confirm');
  const status = '#restore-status';
  const expectStatus = text => popup.waitForFunction(({ selector, text }) =>
    document.querySelector(selector).textContent.includes(text), { selector: status, text });
  const finishRestore = async count => {
    await confirmRestore.click();
    await expectStatus(`Sheets added: ${count}.`);
    // The success message precedes the asynchronous History refresh.
    await popup.waitForFunction(() => !document.querySelector('#restore-file').disabled);
  };
  await restore.setInputFiles(file);
  await expectStatus('Sheets to add: 1 · Local matches kept: 1');
  assert.equal(await confirmRestore.isEnabled(), true);
  assert.deepEqual(await storage(), before);
  await popup.locator('#restore-cancel').click();
  assert.equal(await confirmRestore.isDisabled(), true);
  assert.deepEqual(await storage(), before);

  await restore.setInputFiles(file);
  await expectStatus('Local matches kept: 1');
  await finishRestore(1);
  assert.equal(await popup.locator('#history-empty').isVisible(), false);
  assert.equal(await popup.locator('#history-data').isVisible(), true);
  assert.equal(await popup.locator('#saved-total').textContent(), '3h');
  const selectedRange = popup.locator('#heatmap .in-range');
  assert.equal(await selectedRange.count(), 14);
  assert.equal(await selectedRange.first().getAttribute('data-day'), '2025-03-09');
  assert.equal(await selectedRange.last().getAttribute('data-day'), '2025-03-22');
  await selectedRange.last().click();
  assert.equal(await popup.locator('#selected-hours').textContent(), '3h');
  assert.match(await popup.locator('#day-detail').textContent(), /No saved hours/);
  await selectedRange.last().press('ArrowUp');
  assert.equal(await popup.locator('#heatmap :focus').getAttribute('data-day'), '2025-03-15');
  assert.equal(await selectedRange.count(), 14);
  assert.equal(await popup.locator('#heatmap').evaluate(grid => {
    const outline = getComputedStyle(grid, '::before');
    const cells = grid.querySelectorAll('.in-range');
    const visible = cell => cell.offsetTop >= grid.scrollTop &&
      cell.offsetTop + cell.offsetHeight <= grid.scrollTop + grid.clientHeight;
    return visible(cells[0]) && visible(cells[13]) && parseFloat(outline.borderWidth) > 0 &&
      Number(outline.gridRowEnd) - Number(outline.gridRowStart) === 2;
  }), true);
  assert.equal(await capture.isChecked(), false);
  assert.equal(await automatic.isChecked(), false);
  assert.equal(await automatic.isDisabled(), true);
  const after = await storage();
  assert.deepEqual(after[key], before[key]);
  assert.equal(after[newKey].shifts[0].minutes, 120);
  assert.deepEqual(after.historySettings, before.historySettings);
  assert.equal(after.historySettings.automatic, false);
  await restore.setInputFiles(file);
  await expectStatus('Sheets to add: 0 · Local matches kept: 2');
  assert.equal(await confirmRestore.isDisabled(), true);
  assert.deepEqual(await storage(), after);
  await popup.locator('#restore-cancel').click();

  // Give the other week a cached job with a rate. The fixture's own
  // hour has no wage, so it must not be offered as an estimated $0.
  // Reopen a blank draft using cached shifts. Resaving a nonempty
  // historical fixture would expire the other job against today's date.
  await page.locator('tbody').evaluate(body => body.replaceChildren());
  await popup.evaluate(() => chrome.storage.local.set({
    wagesByJob: { tutor: { jobTitle: 'Tutor', hourlyWage: 18 } },
    timesheets: {
      'fixture-local': {
        tsId: 'fixture-local', jobTitle: 'Synthetic Desk',
        entries: [{ dateKey: '2025-03-09', hours: 1 }], byDay: { '2025-03-09': 1 },
      },
      tutor: { tsId: 'tutor', jobTitle: 'Tutor', byDay: { '2025-03-16': 2 } },
    },
  }));
  await page.bringToFront();
  await popup.reload();
  await popup.locator('#summary').waitFor({ state: 'visible' });
  assert.equal(await popup.locator('#total-hours').textContent(), '3h');
  assert.equal(await popup.locator('#pay-total').textContent(), '$36.00');
  assert.equal(await popup.locator('#pay-coverage').textContent(), 'for 2h of 3h');
  assert.equal(await popup.locator('.week-range').count(), 2);
  const weeks = await popup.locator('.week-total').allTextContents();
  assert.match(weeks[0], /rate missing/);
  assert.doesNotMatch(weeks[0], /\$/);
  assert.match(weeks[1], /est \$36\.00$/);
  assert.match(await popup.locator('#legend').textContent(), /Synthetic Desk .*rate missing/);
  assert.deepEqual((await storage())[key], before[key]);
  for (const [mode, expectedWage, estimate, pricedHours] of [
    ['known', 16.5, '$52.50', ''],
    ['blank', null, '$36.00', 'for 2h of 3h'],
    ['zero', 0, '$36.00', ''],
    ['conflict', null, '$36.00', 'for 2h of 3h'],
  ]) {
    await page.goto(dashboard + mode);
    await page.bringToFront();
    await popup.reload();
    await popup.waitForFunction(() => document.querySelector('#status').textContent.startsWith('Rates synced:'));
    assert.match(await popup.locator('#status').textContent(),
      expectedWage === null ? /Rates synced: 0 .*1 missing or conflicting/ : /Rates synced: 1\./);
    const records = await storage();
    assert.equal(records.wagesByJob['synthetic desk'].hourlyWage, expectedWage);
    assert.equal(records.wagesByJob.tutor.hourlyWage, 18, 'absent job must keep its rate');
    assert.deepEqual(records[key], before[key]);
    assert.deepEqual(records[newKey], after[newKey]);
    assert.deepEqual(records.historySettings, before.historySettings);

    await page.goto(sheet);
    await page.locator('tbody').evaluate(body => body.replaceChildren());
    await page.bringToFront();
    await popup.reload();
    await popup.locator('#summary').waitFor({ state: 'visible' });
    assert.equal(await popup.locator('#pay-total').textContent(), estimate);
    assert.equal(await popup.locator('#pay-coverage').textContent(), pricedHours);
    const firstWeek = await popup.locator('.week-total').first().textContent();
    if (expectedWage === null) assert.match(firstWeek, /rate missing$/);
    if (mode === 'zero') assert.match(firstWeek, /est \$0\.00$/);
  }
  // Payday reads the two retained history sheets, not the rolling chart.
  // The dashboard conflict above leaves the three saved hours unpriced.
  await popup.bringToFront();
  const baseline = await storage();
  await popup.setViewportSize({ width: 520, height: 600 });
  await popup.locator('#payday-tab').click();
  const period = popup.locator('#payday-period');
  await popup.waitForFunction(() => document.querySelector('#payday-period').value === '2025-03-09');
  assert.equal(await popup.locator('[placeholder], a[href*="ko-fi.com"], #payday-confirm, #payday-gross, #payday-save, #payday-result, #check-stub').count(), 0);
  const estimate = popup.locator('#payday-estimate');
  const hourly = popup.locator('#payday-rows input');
  assert.equal(await hourly.inputValue(), '');
  assert.equal(await popup.locator('#payday-rows li:visible').count(), 2);
  assert.equal(await estimate.textContent(), '3h without a rate');
  await hourly.fill('17.51');
  assert.equal(await estimate.textContent(), 'Estimated gross $52.53 · 3h');
  assert.equal(await popup.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await hourly.fill('17.5');
  assert.equal(await estimate.textContent(), 'Estimated gross $52.50 · 3h');
  const [download] = await Promise.all([
    popup.waitForEvent('download'), popup.locator('#payday-export').click(),
  ]);
  const csv = await readFile(await download.path(), 'utf8');
  assert.match(csv, /"Synthetic Desk".*"17.50"/);
  assert.doesNotMatch(csv, /52\.50|fixture-local|fixture-new/);
  assert.deepEqual(await storage(), baseline);
  await period.selectOption('');
  assert.equal(await estimate.textContent(), '');
  await period.selectOption('2025-03-09');
  assert.equal(await hourly.inputValue(), '');
  await hourly.fill('17.51');
  await popup.evaluate(() => chrome.storage.local.set({ wagesByJob: {} }));
  await popup.locator('#payday-check').waitFor({ state: 'hidden' });
  assert.equal(await estimate.textContent(), '');
  // Restore an older copy with different minutes, a moved shift and a
  // separate employer at the same hour. Only the moved shift is omitted.
  // Include a separate New Year period to check both boundaries.
  await popup.locator('#history-tab').click();
  const options = popup.locator('#history-options');
  if (!await options.evaluate(node => node.open)) await options.locator(':scope > summary').click();
  const moved = backup('fixture-moved', 60, '2025-03-09');
  moved.shifts[0].id = '2025-03-09|9:15am|10:15am|1';
  await restore.setInputFiles({ ...file, buffer: Buffer.from(JSON.stringify({
    format: 'jobx-history', version: 1, snapshots: [
      backup('fixture-copy', 45, '2025-03-09'), moved,
      { ...backup('fixture-other', 60, '2025-03-09'), jobTitle: 'Tutor' },
      backup('fixture-start', 60, '2026-12-20'),
      backup('fixture-end', 60, '2027-01-02'),
      backup('fixture-next', 30, '2027-01-03'),
    ],
  })) });
  await expectStatus('Sheets to add: 6');
  await finishRestore(6);
  const overlapBaseline = await storage();
  await popup.locator('#payday-tab').click();
  await period.selectOption('2025-03-09');
  const selected = name => popup.getByRole('checkbox', { name });
  const movedRow = selected(/Sheet fixture-moved/);
  const reviewed = popup.locator('#payday-reviewed');
  const exportButton = popup.locator('#payday-export');
  assert.equal(await selected(/2025-03-09 .*Sheet fixture-local/).isChecked(), true);
  assert.equal(await selected(/45m .*Sheet fixture-copy/).isChecked(), false);
  assert.equal(await selected(/Tutor .*Sheet fixture-other/).isChecked(), true);
  assert.equal(await movedRow.isChecked(), true);
  assert.equal(await exportButton.isDisabled(), true);
  await movedRow.uncheck();
  for (const input of await popup.locator('#payday-rows input[type=text]').all()) await input.fill('15');
  assert.equal(await exportButton.isDisabled(), true);
  await reviewed.check();
  assert.equal(await estimate.textContent(), 'Estimated gross $60.00 · 4h');
  const [selectedFile] = await Promise.all([popup.waitForEvent('download'), exportButton.click()]);
  const selectedCSV = await readFile(await selectedFile.path(), 'utf8');
  assert.equal(selectedCSV.trim().split('\r\n').length, 4);
  assert.match(selectedCSV, /"Tutor"/);
  assert.doesNotMatch(selectedCSV, /60\.00|fixture-|9:15am|"45"/);
  await movedRow.check();
  assert.equal(await reviewed.isChecked(), false);
  assert.match(await estimate.textContent(), /^Review/);
  assert.equal(await exportButton.isDisabled(), true);
  assert.deepEqual(await storage(), overlapBaseline);

  // Only the two boundary shifts belong to this two-week period.
  await period.selectOption('2026-12-20');
  assert.match(await period.locator('option:checked').textContent(), /2026.*2027/);
  assert.equal(await popup.locator('#payday-estimate').textContent(), '2h without a rate');
  await popup.locator('#history-tab').click();
  const heading = popup.locator('#history-month');
  await popup.waitForFunction(() => document.querySelector('#history-month').textContent.includes('2027'));
  const latestDay = popup.locator('#heatmap .active');
  assert.equal(await latestDay.getAttribute('data-day'), '2027-01-03');
  assert.equal(await latestDay.locator('.date').textContent(), '3');
  assert.match(await latestDay.getAttribute('aria-label'), /2027/);
  await popup.locator('#heatmap').evaluate(grid => { grid.scrollTop = 0; });
  await popup.waitForFunction(() => !document.querySelector('#history-month').textContent.includes('2027'));
  assert.match(await heading.textContent(), /2026/);
  assert.deepEqual(await storage(), overlapBaseline);
  assert.deepEqual(unexpected, []);
  console.log(`PASS ${pin}: unpacked MV3 worker and content script, automatic opt-in, conflict and repeat restore, partial pay estimates, dashboard refresh, selected timesheet ranges, Payday estimates, overlap review and calendar boundaries, local fixtures only.`);
} finally {
  try { if (browser) await browser.close(); }
  finally { await rm(work, { recursive: true, force: true }); }
}

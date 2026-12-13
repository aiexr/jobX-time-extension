// Offline acceptance of the exact locally available JobX extension. This uses
// an existing Playwright Core installation and installed browser, never an install.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const pin = '2abddabec7b7857386f55983b9dad4e48c9c2324';
const root = fileURLToPath(new URL('..', import.meta.url));
const origin = 'jobx-fixture.studentemployment.ngwebsolutions.com';
const sheet = `https://${origin}/tsx_stuManageTimesheet.aspx?tsID=fixture-local`;
const key = `history:observation:${origin}|fixture-local`;
const newKey = `history:observation:${origin}|fixture-new`;
const modulePath = process.env.PLAYWRIGHT_CORE_PATH;
const executablePath = process.env.CHROMIUM_EXECUTABLE;
if (!modulePath || !isAbsolute(modulePath) || !executablePath || !isAbsolute(executablePath)) {
  throw new Error('Set PLAYWRIGHT_CORE_PATH to the absolute installed Playwright Core entry file and CHROMIUM_EXECUTABLE to the installed browser executable.');
}
const pw = await import(pathToFileURL(modulePath).href);
const { chromium } = pw.default ?? pw;
const uiLoad = process.env.JOBX_FIXTURE_UI_LOAD === '1';
const html = await readFile(new URL('./fixtures/browser-timesheet.html', import.meta.url), 'utf8');
const work = await mkdtemp(join(tmpdir(), 'jobx-browser-fixture-'));
let browser;
try {
  const tar = execFileSync('git', ['archive', pin, 'extension'], { cwd: root });
  execFileSync('tar', ['-xf', '-'], { cwd: work, input: tar });
  const extension = await realpath(join(work, 'extension'));
  browser = await chromium.launchPersistentContext(join(work, 'profile'), {
    executablePath,
    headless: !uiLoad && process.env.JOBX_FIXTURE_HEADFUL !== '1',
    timeout: 12000,
    ignoreDefaultArgs: ['--disable-extensions'],
    args: [
      '--enable-unsafe-extension-debugging',
      ...(process.env.JOBX_FIXTURE_CLI_LOAD === '1'
        ? [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`] : []),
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
    } else {
      if (req.isNavigationRequest()) unexpected.push(req.url());
      await route.abort('blockedbyclient');
    }
  });
  const page = browser.pages()[0] ?? await browser.newPage();
  if (uiLoad) await page.goto(sheet);
  const cdp = await browser.browser().newBrowserCDPSession();
  const findWorkerTargets = async () => {
    const { targetInfos } = await cdp.send('Target.getTargets', { filter: [{ type: 'service_worker' }] });
    return targetInfos.filter(target => /^chrome-extension:\/\/[a-z]{32}\/worker\.js$/.test(target.url));
  };
  const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
  // Playwright's installed waitForFunction checks the immediate return value;
  // an async predicate returns a truthy Promise even when resolved false.
  const poll = async (sample, matches, description) => {
    const deadline = Date.now() + 7000;
    while (Date.now() < deadline) {
      const value = await sample();
      if (matches(value)) return value;
      await pause(100);
    }
    throw new Error(`Timed out waiting for ${description}.`);
  };
  const manifestName = 'JobX Timesheet Hours';
  const isFixture = item => item.name === manifestName && item.path === extension && item.enabled === true;
  let extensionId;
  // Inspect the installed extension ID independently of worker wake. Wait for
  // registration and discovery only after we deliberately send a popup message.
  if (uiLoad) {
    const extensionsPage = await browser.newPage();
    await extensionsPage.goto('chrome://extensions/');
    process.stdout.write(`In the temporary browser only, turn on Developer mode and Load unpacked: ${extension}\n`);
    const expires = Date.now() + 180000;
    while (!extensionId && Date.now() < expires) {
      const result = await cdp.send('Extensions.getExtensions').catch(() => null);
      extensionId = result?.extensions.find(isFixture)?.id;
      if (!extensionId) {
        const [target] = await findWorkerTargets();
        if (target) extensionId = new URL(target.url).hostname;
      }
      if (!extensionId) await pause(300);
    }
    if (!extensionId) throw new Error('The disposable profile did not report the unpacked JobX fixture.');
  } else {
    const result = await cdp.send('Extensions.getExtensions').catch(() => null);
    const installed = result?.extensions.find(isFixture);
    extensionId = installed?.id ?? (await cdp.send('Extensions.loadUnpacked', { path: extension })).id;
  }
  assert.match(extensionId, /^[a-z]{32}$/);
  const inspected = await cdp.send('Extensions.getExtensions').catch(() => null);
  const listed = inspected?.extensions.find(item => item.id === extensionId);
  if (inspected && !listed) throw new Error('Chrome returned an extension ID but does not list it in the disposable profile.');
  if (listed && !isFixture(listed)) throw new Error(`Chrome lists the extension but its disposable-profile identity or enabled state differs (enabled=${listed.enabled}).`);

  const popup = await browser.newPage();
  const popupUrl = `chrome-extension://${extensionId}/popup.html`;
  const workerUrl = `chrome-extension://${extensionId}/worker.js`;
  // Like the address bar, use a browser-initiated typed navigation. Do not
  // loosen web_accessible_resources or grant Chrome any additional permissions.
  const popupCdp = await browser.newCDPSession(popup);
  await popupCdp.send('Page.enable');
  const navigation = await popupCdp.send('Page.navigate', { url: popupUrl, transitionType: 'typed' });
  if (navigation.errorText) {
    throw new Error(`Unpacked popup navigation rejected: ${navigation.errorText} (extension enabled=${listed?.enabled ?? 'unverified'}). Use JOBX_FIXTURE_UI_LOAD=1 in the disposable profile or Chromium for Testing if branded policy blocks CDP loading.`);
  }
  await popup.waitForURL(popupUrl, { waitUntil: 'domcontentloaded' });
  assert.deepEqual(await popup.evaluate(() => {
    const manifest = chrome.runtime.getManifest();
    return { name: manifest.name, version: manifest.version, worker: manifest.background.service_worker };
  }), { name: manifestName, version: '0.2.1', worker: 'worker.js' });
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
  await popup.locator('#history-options summary').click();
  assert.equal(await capture.isChecked(), false);
  assert.equal(await automatic.isChecked(), false);
  assert.equal(await automatic.isDisabled(), true);
  if (!uiLoad) {
    await page.bringToFront();
    await page.goto(sheet);
  }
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
  assert.deepEqual(content, { ok: true, wages: [], count: 0 });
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
  const status = '#restore-status';
  const expectStatus = text => popup.waitForFunction(({ selector, text }) =>
    document.querySelector(selector).textContent.includes(text), { selector: status, text });
  await restore.setInputFiles(file);
  await expectStatus('Sheets to add: 1 · Local matches kept: 1');
  assert.deepEqual(await storage(), before);
  await popup.locator('#restore-cancel').click();
  assert.deepEqual(await storage(), before);

  await restore.setInputFiles(file);
  await expectStatus('Local matches kept: 1');
  await popup.locator('#restore-confirm').click();
  await expectStatus('Sheets added: 1');
  const after = await storage();
  assert.deepEqual(after[key], before[key]);
  assert.equal(after[newKey].shifts[0].minutes, 120);
  assert.deepEqual(after.historySettings, before.historySettings);
  assert.equal(after.historySettings.automatic, false);
  assert.deepEqual(unexpected, []);
  console.log(`PASS ${pin}: unpacked MV3 worker and content script, automatic opt-in, conflict preview/cancel/restore, no external requests.`);
} finally {
  try { if (browser) await browser.close(); }
  finally { await rm(work, { recursive: true, force: true }); }
}

# Tests

From the repository root with Node.js 20 or later:

```sh
node --test tests/history.test.js tests/legacy.test.js
```

These tests use invented shifts and in-memory storage. They don't open a browser or connect to JobX.

## Test the unpacked extension in Chromium

This optional check opens the popup in a temporary browser profile. It loads an invented timesheet from disk and blocks other HTTP(S) requests. You don't need a JobX account or a local server.

Use Node.js 22 or later, Git, tar, an existing Playwright Core installation and a Chromium build that supports the DevTools `Extensions.loadUnpacked` and `Extensions.getExtensions` commands. Run from the repository root:

```sh
PLAYWRIGHT_CORE_PATH=/absolute/path/to/playwright-core/index.js \
CHROMIUM_EXECUTABLE=/absolute/path/to/chromium \
node tests/browser-release-acceptance.mjs
```

The script tests the **committed** `extension/` at HEAD, not uncommitted edits. To test another trusted local commit, set `JOBX_FIXTURE_COMMIT` to its full 40-character SHA. The success line prints the SHA tested.

Set `JOBX_FIXTURE_HEADFUL=1` to watch the check in the disposable profile. The browser must still allow unpacked extensions.

The check verifies that the service worker and content script respond, automatic saving needs a separate opt-in, and previewing or canceling a restore leaves local data untouched. Confirming the restore adds a missing sheet without replacing a matching local sheet or re-enabling capture. Selecting the same backup again leaves confirmation disabled.

The synthetic dashboard exercises known, blank, zero and conflicting rates. Payday checks cover overlap review, CSV privacy, two-week periods based on saved shifts and a period spanning New Year.

## Manual checks

- Check both weekly totals with multiple jobs and shifts. Compare earnings before and after opening the dashboard popup. Remove a sheet while another popup is open and check that unrelated jobs remain. Test blank and expired locked sheets.
- Start with only cached hours. Save a sheet twice, edit it and reopen it. Check totals and date ranges across overlapping sheets, jobs and years. Blank or incomplete sheets shouldn't replace saved hours.
- Check week and month totals around New Year. Test keyboard focus, narrow windows and reduced motion. Inspect filtered CSVs for dates beyond the visible weeks, quoted fields and escaped formula prefixes. Empty filters should disable export.
- Verify that visiting a sheet without the popup saves nothing until automatic saving is on. Pause saving and reopen an edited sheet. Cancel, then confirm clearing history. Check that wages and the chart remain and storage errors stay visible.

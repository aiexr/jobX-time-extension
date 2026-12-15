# Test the unpacked extension in Chromium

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

The synthetic dashboard exercises known, blank, zero and conflicting rates. Payday checks cover overlap review, CSV privacy, manual dates outside the student calendar and a published work period spanning New Year.

# JobX Timesheet Hours

A local Chrome/Edge extension. **Pay period** opens by default. It groups shifts by day in a Sunday-start, 14-day chart, combines saved jobs in that window, and shows weekly subtotals. Estimated earnings use only jobs with a wage read from the dashboard. **History** is optional and separate from the rolling pay-period cache.

## Load unpacked

1. On the browser’s extensions page, enable Developer mode and load the `extension` directory unpacked. If updating an existing copy, reload the extension and refresh any already-open timesheet or dashboard tabs.
2. Open the popup on the JobX dashboard to save displayed wages. Open it on each timesheet to update the chart. A blank sheet can show its cached entries. A submitted or locked blank sheet whose last saved entry predates this week drops out of the rolling cache.
3. To record history, choose **History → Save observed timesheets**. Then **open the popup on each timesheet** you want to save. Visiting a page alone does not record it. Previously cached hours and blank-page fallbacks are not imported. To skip opening the popup, separately opt in under **History → History options → Save timesheets when visited**.

## Saved history

- **All saved hours** and the first/last shift dates cover the selected job across all retained years. They are not lifetime JobX totals or proof of continuous coverage. A dash means no saved hours, not a day off.
- Filter by job and year for totals, work-day count, busiest week, and the daily heatmap. Scroll within a 12-week window; **Earlier** and **Later** page through windows starting from the most recent saved day. Windows stop at the selected year’s boundary. Choose a day for the job breakdown and its Sunday-start week and calendar month totals. Use the **Week** buttons or press ↑/↓ on a day to move one week. A week crossing the year boundary counts only days in the filter.
- **Weekly goal** is off by default. In **History options**, enter 0.05–168 hours in steps of 0.05 (3 minutes) and choose **Save goal**. Leave it blank and save to turn it off. The selected day’s Sunday–Saturday week shows observed hours across **all saved jobs**, even across New Year, regardless of filters. Unsaved shifts are unknown. The goal stays local, is not exported or backed up, and survives **Clear history**.
- **Export CSV** writes a local file with one row per saved day and job, including campus, hire ID when available, and minutes. It includes the entire job/year filter, not just the displayed weeks. Text is quoted and spreadsheet formula prefixes are escaped. Treat exported files as personal data; clearing history does not delete them.
- **History options → Export weekly totals (CSV)** writes a date, observed day count and total minutes per Sunday-start week across the current job/year filter, regardless of the displayed page. Multiple saved jobs on the same day count as one observed day. A week overlapping New Year reports only dates within the selected year, even when its Sunday is in the prior year. No job names, IDs, wages or goals are included.
- Automatic capture is **off by default**. If enabled, it saves a complete identified timesheet once when you open or reload that page and it becomes visible. It does not click through old sheets, make network requests, or monitor edits. Reload the page or open the popup after editing. Turning automatic capture off preserves existing history and leaves manual capture available. Pausing all capture also turns automatic capture off.
- Pause capture to keep existing hours without recording edits. **Clear history** clears all jobs and years after confirmation, without changing capture on/off, wages, or the pay-period cache.

A complete nonempty observation replaces the prior snapshot for that campus and timesheet ID. Empty, incomplete, unidentified or oversized sheets do not replace it. Removing every row from a sheet therefore does not erase the previous snapshot. History matches overlapping rows by campus, normalized hire title, hire ID when displayed, local date, clock range and repeated-row number. The newest observation wins for a matching shift. Without a hire ID, same-title positions on one campus cannot be distinguished. Changing a clock range on one of several overlapping sheets can leave the other sheet’s old range until it too is refreshed.

Coverage is limited to the **160 most recently saved distinct sheets**, **150 shifts per sheet**. History shows the number of sheets retained across all jobs, warns when full, and indicates if this installation has dropped sheets at the limit since the last clear. Back up before saving a new sheet when full. That backup preserves only the sheets it contains. No older summary is included in totals after a sheet falls out, and no save date or gap proves you did not work. No extra permissions, external services, network requests or dependencies are needed. Extension storage stays in the local browser profile.

## Local JSON backup and restore

Open **History → History options**. Click **Back up history (JSON)** to download `jobx-history.json`. Unlike CSV, it includes all retained observed sheets across jobs and years, regardless of filters. It does not include wages, the rolling pay-period cache or preferences.

**Keep this unencrypted file private.** It contains campus names, timesheet and hire IDs, job titles, dates, clock ranges and minutes. Nothing is uploaded. Clearing History does not delete downloaded files.

Choose a local backup to preview its sheet, job, distinct shift and work-day counts, first and last shift dates, and how many sheets would be added or skipped. Only **Confirm restore** writes anything. Cancel or choose another file to discard the preview. If saved history changes, preview again. Restoring works with capture off and never turns it on.

- Local sheets win by campus and timesheet ID. The newest missing sheets in the backup fill the remaining slots up to 160; no local sheet is evicted. For overlapping shifts on different sheets, local observations take priority, then backup order (newest first). Repeating a restore does not double-count hours.
- Use an unmodified JobX history v1 UTF-8 JSON backup, at most 4 MiB, with 1–160 distinct sheets and 1–150 shifts per sheet. Invalid, partial, oversized or unsupported files are rejected as a whole. CSV is not a backup.

## Synthetic tests

From the repository root with Node 20 or newer:

```text
node --test tests/history.test.js tests/legacy.test.js
```

Run both files as one gate. They cover the original pay-period parser, manual history, backup and export, weekly goal and navigation, and automatic capture opt-in and page restrictions. The fixtures use invented rows, local dates, independent storage snapshots, and in-memory message and popup events. They do not connect to JobX or exercise real browser rendering.

## Optional offline Chromium acceptance

The browser check needs Node 22+, an existing Playwright Core install and a
Chromium executable that supports loading unpacked extensions. No package install,
JobX account, or fixture server is needed:

```sh
PLAYWRIGHT_CORE_PATH=/absolute/path/to/playwright-core/index.js \
CHROMIUM_EXECUTABLE=/absolute/path/to/chromium \
node tests/browser-release-acceptance.mjs
```

The script archives only the pinned release extension into a new disposable
browser profile, blocks external networking, and intercepts one invented
timesheet page locally. It checks the actual MV3 worker and content script,
separate capture opt-in, and preview/cancel/confirm with local history conflicts.
Use `JOBX_FIXTURE_HEADFUL=1` if testing a browser that cannot run extensions
headlessly. If the branded browser rejects both startup loading and the CDP
Extensions domain, use `JOBX_FIXTURE_UI_LOAD=1`. This opens the temporary
profile's Manage Extensions tab for Developer mode → Load unpacked. Use the
exact temporary folder printed by the script. Never use your normal profile.
For an unbranded Chromium build that accepts startup extension switches, set
`JOBX_FIXTURE_CLI_LOAD=1` to try those instead of relying on CDP installation.
The script never uses an existing browser profile.

## Manual review checklist

- Load unpacked and refresh test tabs. Check the default 14 days, two jobs on the same day, multiple shifts, both weekly totals, and estimates before/after dashboard wage sync. Open two popups close together and remove one saved sheet; unrelated jobs should remain. Check submitted blank fallback and stale locked expiry.
- Start with only a pay-period cache. History should be empty. Enable, reopen a sheet twice, then edit a shift and reopen. Check replacement, overlapping sheets, distinct jobs, and the first/last actual shift dates. Confirm a blank or partially recognizable sheet cannot overwrite a saved one.
- Filter across two years, including a week spanning New Year. Compare work days, busiest week, week/month totals and per-job details. Scroll, page earlier/later, and use Tab and Enter or Space on both filled and empty days. Focus should stay on the activated date. Review at narrow width and with reduced motion.
- Export a filtered CSV, including a job with punctuation or a formula-like title. Inspect as plain text for quoting, one row per day/job, and inclusion of matching dates outside the current window. Check that an empty filter disables export.
- With manual capture on but automatic capture still off, open a new sheet without the popup and confirm no history is saved. Enable automatic capture and open a complete sheet without the popup; verify it appears once. Confirm an incomplete or blank page does not replace it and disabling automatic capture preserves it.
- Pause, reopen an edited sheet and confirm no change. Cancel, then confirm clear; check that wages and the pay-period chart remain. Check that a storage error remains visible even when the pay-period parse succeeds.

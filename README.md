# JobX Timesheet Hours

This Chrome and Edge extension combines hours from multiple JobX timesheets in one two-week chart. It saves data in your browser profile and doesn't upload your timesheets.

## Get started

1. Open `chrome://extensions` or `edge://extensions`, turn on **Developer mode**, and choose **Load unpacked**. Select the [extension](extension/) folder. After updates, reload the extension and refresh open JobX tabs.
2. Open the extension on your JobX dashboard to save the hourly rates shown there. If a rate is missing, the chart shows how many hours each estimate covers. A week with no known rates shows “rate missing” instead of $0. A blank rate or conflicting rates for the same job title count as missing.
3. Open the extension on each timesheet. **Pay period** shows 14 days starting on Sunday, with a subtotal for each week.

A blank timesheet can still show cached hours. If the sheet is submitted or locked and all its saved shifts predate this week, the extension drops it from the pay-period cache.

## Save history

History is separate from the pay-period chart. It starts empty and doesn't import cached hours or look up old timesheets.

- **Manual:** Turn on **History → Save observed timesheets**. Open the popup on each sheet you want to keep.
- **Automatic:** Also turn on **History options → Save timesheets when visited**. This is off by default. It saves once when a timesheet becomes visible after you open or reload it. It doesn't monitor edits. After editing, reload the page or open the popup.
- **Pause:** Turn off automatic saving to keep saving manually. Turning off **Save observed timesheets** stops both and keeps your history.
- **Clear history** removes every saved job and year after confirmation. It leaves your settings, wages, pay-period chart, Payday comparisons and downloaded files alone.

### Read the chart

Filter by job and year. **Earlier** and **Later** move 12 weeks at a time. Select a day to see hours by job, week and month. Use **Week** or ↑/↓ to move one week.

A dash means no saved hours, not necessarily a day off. **All saved hours** and the first and last shift dates cover every saved year for the selected job. Other chart totals count only dates in the filter, even in a week that crosses New Year.

Set a **Weekly goal** in **History options** (0.05–168 hours in 3-minute steps). Progress counts all saved jobs for the full Sunday–Saturday week, regardless of filters. Save a blank goal to turn it off. The goal stays local and isn't exported or backed up.

Select a day and open **Plan this week** to try a target and additional hours without changing your goal or shifts. For example, with 6 hours saved, a target of 10 and another 2.5 hours, you'd have 1h 30m left. Estimates count all jobs, including those hidden by filters. Check for missing or overlapping shifts. Changing weeks or leaving History clears your inputs.

### What counts toward your totals

History keeps the **160 most recently saved timesheets**, each with up to **150 shifts**. Back up before adding a new sheet when full. The oldest saved sheet then drops out of your totals. History shows how many sheets you have and whether any have dropped out since you last cleared it.

A complete sheet replaces the saved copy for that campus and timesheet ID. Blank, incomplete, unidentified or oversized sheets leave the previous copy intact, even if you deleted every row.

When sheets overlap, the extension keeps the newest copy of each shift. It compares campus, job title, hire ID when available, date, clock times and the order of repeated rows. Without a hire ID it can't tell same-title jobs on one campus apart. If you change a shift's times, save each affected sheet again to avoid counting both versions.

## Check a pay stub

Open **Payday** and choose the two weeks printed on your stub. You’ll see possible Sunday starts because History saves shift dates, not pay periods. Pick one job or keep all jobs. Payday uses saved History, not the rolling chart or History filters.

If you use Dartmouth’s student payroll, turn on **Use Dartmouth student calendar (2026–27)**. The same picker will show only published work periods containing saved shifts. Select one to see its **published paycheck date** separately. For example, work from December 20, 2026 through January 2, 2027 has a scheduled paycheck date of January 8, 2027. Bank timing may vary. Uncheck the box to return to your manual dates. Switching modes clears unsaved comparison inputs.

The extension includes the [2026 student calendar](https://www.dartmouth.edu/finance/documents/employee_services_tab_documents/student2026.pdf) and [2027 student calendar](https://www.dartmouth.edu/finance/documents/employee_services_tab_documents/2student2027.pdf) from [Dartmouth Payroll](https://www.dartmouth.edu/finance/employee-services/payroll/index.php), checked December 14, 2026. They cover work from December 21, 2025 through December 18, 2027. Use manual dates outside that range or for other payrolls. The calendars work offline and don’t update automatically.

Expand a job to see the date, times and source sheet for each shift. If times overlap, review the highlighted rows. Matching copies start with just the newest checked. Different jobs, repeated rows and shifts with different times start checked separately. Uncheck any duplicates, then confirm your selection. This changes only the current estimate and CSV, not History.

Check the hourly rates against what applied then. Dashboard rates can change, and a missing or ambiguous rate needs your input. Enter the gross amount, not take-home pay, and confirm the shifts and rates cover the same work. The difference appears only when every shift has a rate.

This is a straight hours × rate estimate. The total rounds once to the nearest cent, so rounded job estimates can differ by a cent when added. A difference doesn’t identify which shift caused it.

Changing dates, jobs or tabs clears your inputs, as does a history or rate refresh. **Export shifts and rates (CSV)** downloads dates, jobs, clock times, minutes and rates (including your edits), but not your gross amount or IDs. Keep this file private.

To keep a comparison, choose **Save comparison** and confirm. This saves just the dates, gross, estimate, minutes, and whether you filtered to one job, reviewed overlaps or had trimmed history. Anyone using this browser profile can see these amounts. Nothing is saved automatically by Payday.

Open **Saved comparisons** to review or delete snapshots. They stay as you saved them, even when you change shifts or clear History. **Clear all comparisons** removes them without changing your hours. Comparisons aren’t in backups or CSVs. If you reach 104, delete one to make room.

## Review a saved pay period

In **History → Review saved pay periods**, choose a Payday snapshot. Compare the gross you entered with the estimate saved at the time, then compare the selected hours with the shifts History has now. Grid filters and current rates don't affect the review. A one-job snapshot has no job ID, so choose the job yourself. The original shift list and overlap choices can't be recovered from totals.

For a Dartmouth student comparison, choose **Check Dartmouth student calendar (2026–27)** to look up the scheduled paycheck date. Both work dates must match a published period. The lookup leaves the saved comparison unchanged.

Select a date to see the local shifts and source sheets. History counts overnight shifts on their start date and excludes older matching copies. Look for changed times, missing sheets and overlaps if totals differ. Equal totals don't prove the same shifts were used.

Optionally enter **Stub hours** (7.50 or 7:30) and **Breaks to exclude** (whole minutes across the selected shifts). History stores clock times and shift durations, with no separate break field. A gap may reflect a break, a clock change or a correction. The check subtracts the breaks you enter only from summed clock spans, never from saved durations. Changing the selection, closing the review or refreshing the records clears these inputs. Neither input is saved or exported.

## Export or restore

**Keep downloaded files private.** The JSON backup is unencrypted and includes campus, timesheet and hire IDs, job titles, dates, clock times and minutes.

- **Export CSV** saves one row per day and job, including campus, available hire IDs and minutes.
- **History options → Export weekly totals (CSV)** saves each week's Sunday date, distinct days worked and total minutes. It omits names, IDs, wages and goals.

Both CSVs cover the full job and year selection, even dates outside the visible 12 weeks. Only dates inside the selected year count toward a partial week. You can't restore from CSV.

In **History options**, choose **Back up history (JSON)**. The file, `jobx-history.json`, includes all retained sheets regardless of filters, but no wages, pay-period cache or preferences.

Choose the file to preview what would be added or skipped. If history changes, preview again. Only **Confirm restore** writes changes. Existing sheets and shifts take priority. The newest missing sheets fill the available slots without replacing local sheets or counting matching shifts twice. Restoring doesn't turn on saving.

Use an unmodified JobX v1 UTF-8 JSON backup up to 4 MiB, with 1–160 distinct sheets and 1–150 shifts per sheet. The extension rejects invalid files in full.

## Tests

From the repository root with Node.js 20 or later:

```sh
node --test tests/history.test.js tests/legacy.test.js
```

These tests use invented shifts and in-memory storage. They don't open a browser or connect to JobX.

To test the committed extension in a disposable browser profile, run the [offline Chromium check](tests/README.md).

<details>
<summary>Manual checks</summary>

- Check both weekly totals with multiple jobs and shifts. Compare earnings before and after opening the dashboard popup. Remove a sheet while another popup is open and check that unrelated jobs remain. Test blank and expired locked sheets.
- Start with only cached hours. Save a sheet twice, edit it and reopen it. Check totals and date ranges across overlapping sheets, jobs and years. Blank or incomplete sheets shouldn't replace saved hours.
- Check week and month totals around New Year. Test keyboard focus, narrow windows and reduced motion. Inspect filtered CSVs for dates beyond the visible weeks, quoted fields and escaped formula prefixes. Empty filters should disable export.
- Verify that visiting a sheet without the popup saves nothing until automatic saving is on. Pause saving and reopen an edited sheet. Cancel, then confirm clearing history. Check that wages and the chart remain and storage errors stay visible.

</details>

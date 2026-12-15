# JobX Timesheet Hours

A Chrome and Edge extension that combines your JobX timesheets into one two-week chart. Your data stays in your browser.

<img src="docs/screenshots/pay-period.png" width="440" alt="Pay period chart showing 20 hours as a library assistant and 15 hours as a peer tutor">

<details>
<summary>History and Payday screenshots</summary>

<img src="docs/screenshots/history.png" width="420" align="top" alt="History with November 8–21 selected and 35 hours across both weeks">
<img src="docs/screenshots/payday.png" width="420" align="top" alt="Payday estimating $605 for 35 hours across two jobs">

</details>

## Installation

[Install from the Chrome Web Store](https://chromewebstore.google.com/detail/jobx-timesheet-hours/bihddccjfhaddcbeokhjhmaceahjieml) or load the version shown above from GitHub.

1. [Download the ZIP](https://github.com/aiexr/jobX-time-extension/archive/refs/heads/main.zip) and unzip it.
2. Open `chrome://extensions` or `edge://extensions` and turn on **Developer mode**.
3. Click **Load unpacked** and select the `extension` folder.

## Usage

1. Open a JobX timesheet on `*.studentemployment.ngwebsolutions.com` and click the extension icon.
2. Repeat for each job. **Pay period** combines your hours and shows weekly totals.
3. For estimated earnings, click the extension icon on your JobX dashboard to load your hourly rates.

To keep past shifts, turn on **Save timesheets** in **History**, then open the extension on each timesheet you want to save.

Click a day in **History** to see the full timesheet total. If the dates are unclear, History shows just that week. **Payday** estimates earnings by job for the selected two weeks.

[Testing instructions](tests/README.md)

# JobX Timesheet Hours

A Chrome and Edge extension that combines your JobX timesheets into one two-week chart. Your data stays in your browser.

<img src="docs/screenshots/pay-period.png" width="440" alt="Pay period chart showing 20 hours as a library assistant and 15 hours as a peer tutor">

<details>
<summary>History and Payday screenshots</summary>

<img src="docs/screenshots/history.png" width="420" align="top" alt="History calendar with hours by day and a breakdown for November 18">
<img src="docs/screenshots/payday.png" width="420" align="top" alt="Payday comparing 35 hours of saved shifts with the gross pay on a sample pay stub">

</details>

## Installation

[Install from the Chrome Web Store](https://chromewebstore.google.com/detail/jobx-timesheet-hours/bihddccjfhaddcbeokhjhmaceahjieml) or follow these steps to try the dev version.

1. [Download the dev branch](https://github.com/aiexr/jobX-time-extension/archive/refs/heads/dev.zip) and unzip it.
2. Open `chrome://extensions` or `edge://extensions` and turn on **Developer mode**.
3. Click **Load unpacked** and select the `extension` folder.

## Usage

1. Open a JobX timesheet and click the extension icon.
2. Repeat for each job. **Pay period** combines your hours and shows weekly totals.
3. For estimated earnings, click the extension icon on your JobX dashboard to load your hourly rates.

To keep past shifts, turn on **Save observed timesheets** in **History**, then open the extension on each timesheet you want to save.

In **Payday**, choose the dates on your pay stub to compare your estimated earnings with your gross pay.

[Testing instructions](tests/README.md)

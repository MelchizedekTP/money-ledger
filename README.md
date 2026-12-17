# Money Ledger — GitHub Pages + Google Sheets

The same Money Ledger (people, accounts, transactions, transfers, budgets, reports, cash counts, CSV import/export), now as a website on GitHub Pages that stores everything in **your own Google Sheet**. There is no server and nothing runs on your PC. Each person signs in with Google, and the sheet's own sharing settings decide who can do what:

| Shared as | Can do |
|---|---|
| Editor | Everything: add, edit and delete transactions, accounts, people, categories, budgets, cash counts, import |
| Viewer | Look only (the site says "view-only" and hides the edit buttons) |
| Not shared | Nothing ("no access" message) |

## 1. Create the Google Sheet
1. Go to https://sheets.new and name it, e.g. **Family ledger**. Leave it empty. The site creates its own tabs.
2. Copy the sheet ID from the URL: `https://docs.google.com/spreadsheets/d/`**`THIS_PART`**`/edit`

## 2. Google Cloud setup (one time, about 10 minutes)
**Already did this for the portfolio site?** You can reuse that project and OAuth client. Just add this site's address under **Authorized redirect URIs** (step 4 below) and skip the rest.

1. Go to https://console.cloud.google.com and create a project (e.g. "money-ledger").
2. **APIs & Services → Library**: enable **Google Sheets API**.
3. **APIs & Services → OAuth consent screen** (Google Auth Platform):
   - User type **External**.
   - Add the scope `.../auth/spreadsheets`.
   - While the app is in **Testing**, add every family member's Gmail under **Test users**.
4. **Credentials → Create credentials → OAuth client ID → Web application**
   - **Authorized redirect URIs (required):** the exact page address with the trailing `/`, e.g. `https://<your-github-username>.github.io/<repo>/`. Add `http://localhost:8000/` too if you want to try it on your PC first.
   - Copy the **Client ID**.

## 3. Configure and publish
1. Open `js/config.js` and fill in both values:
   ```js
   CLIENT_ID: '1234-abc.apps.googleusercontent.com',
   SHEET_ID:  '1AbC...xyz',
   ```
   Both are safe to make public. Access is enforced by Google sign-in plus the sheet's sharing.
2. Create a GitHub repo and upload everything in this folder (keep the folder structure). Then go to **Settings → Pages → Deploy from a branch → main / (root)**.
3. Open `https://<username>.github.io/<repo>/`. On a phone, use **Add to Home screen** so it opens like an app.

To try it on your PC first: run `python -m http.server 8000` in this folder and open http://localhost:8000/.

## 4. Move your existing data in
1. In the **old** Money Ledger, click **Save & close**. This writes everything into `finance_app/data/finance.db`.
2. Open the new site and sign in. On a brand-new sheet it shows **Set up the ledger sheet**.
3. Under **Moving from the old app?**, pick `finance.db` and click **Import finance.db**.

The file is read **in your browser** and written straight into your sheet. It isn't uploaded anywhere else. Everything comes across with the same ids: people, accounts (including archived ones), categories and sub-categories, every transaction with its time, budgets (shared and per-person) and cash counts with their notes and coins. Any version of the old database works, including the very first one.

You can run the import again later from **Data & backup** (for example if you kept using the old app for a few days). It replaces everything in the sheet. Your `finance.db` is never changed, so keep it as a backup.

**Never upload `finance.db` to GitHub.** The included `.gitignore` blocks `*.db` files, but check before you commit.

## 5. Share the sheet
In Google Sheets, click **Share** and add each family member as **Editor** (can add and change) or **Viewer** (look only). Add the same Gmail addresses as Test users in Google Cloud (step 2.3).

## What's different from the old app
- **Sign-in is Google.** The old usernames, passwords, admin/member roles, approvals and change requests are gone. **Everyone the sheet is shared with can see every person's money.** The "Viewing" menu still shows one person at a time, but it isn't a privacy wall. Use Viewer sharing for people who should only look.
- **No PC needs to be on.** Phone access, Tailscale and Save & close aren't needed any more.
- **Backups:** Google keeps every version of the sheet (**File → Version history**). **Data & backup** in the site explains this and has a one-click CSV export.
- Accounts that were "waiting for approval" in the old app become normal accounts.

## The sheet
One tab per table, except transactions, which get **one tab per month** (named like `2026-12`, created automatically when you add the first transaction of a month). Row 1 holds the column names, and each row below it is one record:

| Tab | Holds |
|---|---|
| `people` | id, name, relation, colour |
| `accounts` | id, person_id, name, type, opening_balance, institution, last4, colour, notes, include_in_total, is_archived, … |
| `categories` | id, name, type (expense/income), parent_id, colour |
| `2026-12`, `2026-11`, … | the transactions of that month: id, date, time, amount, type, account_id, to_account_id, category_id, description, payment_method, tags, created_by (Google email), …, notes (the “Details / remarks” text) |
| `budgets` | id, category_id, person_id (blank = shared), month, amount_limit |
| `cash_counts`, `cash_count_items` | each count, and the notes and coins in it |

- Amounts are in **rupees** (e.g. `1234.5`). Dates are text like `2026-12-09`, so the sheet's locale can't change them.
- You can fix things directly in the sheet. Keep row 1 and the `id` column as they are, and click **Refresh** in the site afterwards. You can also add your own columns to the right; the site leaves them alone.
- Each save is a single all-or-nothing update. Before saving, the site checks the sheet for rows other people added or deleted, so two people can use it at the same time without overwriting each other. It also picks up their changes when you come back to the tab, or when you click **Refresh**.

- **Upgrading from the single `transactions` tab:** the first time the new version opens your sheet, it moves every transaction into its month tab in one all-or-nothing step and renames the old tab to `transactions (old <date>)` as a backup. Delete it once you've checked. Editing a transaction's date into another month moves its row to that month's tab. Don't rename month tabs.

## Refunds
Expecting money back (an office expense, an advance, a wrong payment)? On the expense, fill in **Refund tag**, e.g. `delhi-trip`. When the money arrives, add it as **Income** with the same tag (pick it from the suggestions). The **Refunds** page lists every tag with what was spent, what came back and what is still pending. A refund closes by itself once the refunds cover the expenses; use **Close anyway** for a partial refund you've given up on (**Reopen** undoes it). Under the hood this is just the tag `refund:<label>` in the `tags` column, so it also works if you type that tag by hand or in a CSV.

Each transaction has a short **Title** (the old `description`) and an optional **Details / remarks** text. The `notes` column is added to your month tabs automatically on the next save.

## Notes
- In **Testing** mode Google asks people to sign in again about every 7 days. Publishing the consent screen avoids that.
- Sign-in is a full-page redirect to Google and back, the same in Chrome, Brave, Safari and in-app browsers. A sign-in lasts an hour. After that the site asks you to sign in again with one tap, and takes you back to the page you were on.
- The site needs an internet connection.

## Files
```
index.html            page shell
js/config.js          your CLIENT_ID and SHEET_ID
js/core.js            all the money rules, reports and CSV handling (same results as the old app)
js/sheets.js          Google sign-in and reading/writing the sheet
js/app.js             the pages
js/importdb.js        reads the old finance.db in the browser
js/charts.js, vendor/ Chart.js and sql.js (bundled, no CDN)
css/style.css         the old app's look, plus a few additions
```

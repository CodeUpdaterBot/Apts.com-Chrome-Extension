# Apts.com Balances

A Chrome (Manifest V3) extension that summarises **outstanding rent balances**
across every lease on the Apartments.com property-manager **Payments** page.

Click the toolbar icon while you're on *Payments → Current & Upcoming* and you
get one tile per lease that still owes money — balance, months behind, monthly
rent, unit, tenants, lease period, due day and any in-progress payment — sorted
largest balance first. The `⤓` button exports the same rows as CSV and `📧`
shares them.

## Why this was rewritten

Apartments.com replaced the old Payments SPA (`payments.apartments.com/leases/#!/…`)
with a new Tailwind/Vue application at
`payments.apartments.com/rent-collections/current-and-upcoming`.

**Every** selector the old extractor used is gone from the new DOM:

| old selector | occurrences on the new page |
| --- | --- |
| `h2.card__title` | 0 |
| `div.colored-left-border` | 0 |
| `span.text-semibold` | 0 |
| `[data-bind="…"]` | 0 |
| `ol.list-container` | 0 |
| `div.card-body` | 0 |
| `span[data-bind*="summaryRentRequest()…"]` | 0 |
| `[data-bind*="displayAmount"]` | 0 |

The single line that produced the *"No outstanding balances found."* symptom:

```js
if (span.textContent.trim() !== "Payment is due.") return;   // note the period
```

The new page renders `Payment is due` **without a trailing period**, so that
test rejected all 29 leases and the popup reported nothing owing.

The extension was therefore retargeted onto the new page's stable test hooks
(`data-testid` / `data-lease-id`) rather than its cosmetic classes.

## New page hooks it relies on

| hook | meaning |
| --- | --- |
| `section[data-lease-id]` | one per lease (the anchor for everything else) |
| `[data-testid="ledger-balance-helper"]` | `Payment is due` / `No payment is due` |
| `[data-testid="recent-payment-status"]` | `Completed` / `In Progress` |
| `[data-testid="recent-payment-amount"]` | `($300.00)` |
| `h2` inside the property `<li>` | the property address |
| `section > a` (direct child) | lease header: unit, tenants, lease period |
| `span.border-r` inside the header | the unit, when the lease has one |
| `[data-testid="results-count"]` | `Showing 29 results` |

Two traps the page sets, both handled in `popup.js`:

1. **hrefs are absolute** (`https://payments.apartments.com/lease/4083185`), so
   a naive `a[href^="/lease/"]` fallback silently matches nothing.
2. **A whole-house lease renders one name span and no unit divider.** The old
   build defaulted the unit to `"Unknown Unit"`, inventing a unit that the page
   never showed. The unit is now the empty string and the tile simply omits it.

## Install / update

1. `chrome://extensions` → enable **Developer mode**.
2. Either **Load unpacked** and pick this folder, or — if the extension is
   already loaded from an older copy — **Remove** it and load this folder.
3. Reload the tab and click the toolbar icon.

> Note: if Chrome is still pointed at the old `Documents\apts.com\apts-chrome-extension`
> folder, it keeps running the broken code. Point it at **this** folder.

## CSV contract

The first seven columns are byte-identical to the pre-redesign build, so
anything already parsing this file keeps working; two new columns are appended
at the end (safe for positional parsers):

```
Property,Unit,Tenants,Total Balance,Months Behind,Monthly Rent,In-Progress Payment,Lease Period,Due Day
```

CRLF line endings, cells quoted only when they contain a comma or a quote.

## Tests

No build step, no dependencies, and **no browser** — the harnesses run the real
`extractDueBalances()` over a saved copy of the live page using `jsdom`.

```bash
export PATH="/c/Program Files/nodejs:$PATH"
export NODE_PATH="C:/Users/PC/AppData/Local/hermes/hermes-agent/node_modules"
cd "C:/Users/PC/Hermes-Control/tools"

node apts-extract-test.js   # the scraper: every field, every owing lease
node apts-popup-test.js     # the popup: tiles, CSV, share, theme, all 4 message branches
```

Expected on the reference capture (`Rele-20261209.2`, 29 leases):

```
leases seen : 29      owing : 8      items : 8
8 leases owing, $69,874.00 total
RESULT: ALL CHECKS PASSED
```

To re-capture the reference page: open the Payments page in Chrome, save it
with **Ctrl+S (Webpage, Complete)**, and drop the `.html` next to the harness
(or change `PAGE` in the harness).

## Files

| file | role |
| --- | --- |
| `manifest.json` | MV3 manifest (`scripting` + `activeTab`, host `*.apartments.com`) |
| `popup.html` | popup markup |
| `popup.js` | popup wiring **and** the two functions injected into the page |
| `style.css` | light/dark theme, tiles, buttons |
| `popup.OLD-2026-05-30.js` | the pre-redesign extractor, kept for reference/diffing — **not** loaded |
| `Install_Guide.txt` | original install notes |

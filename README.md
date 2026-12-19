# BOQGuard

**Catch BOQ errors before they become construction losses.**

BOQGuard is a construction cost quality-assurance tool. Paste a bill of quantities and it audits the numbers in seconds: line arithmetic, section-aware duplicates, total reconciliation, contextual missing-item prompts and rate outliers against reference rates you enter. It also lists lump-sum lines separately for review, provides a client-safe plain-language summary, and runs the audit in your browser without storing or sharing the BOQ.

It is a zero-dependency Node server plus a single-page, mobile-first web app. There are no accounts, no payments, no database and no PDF parsing.

> Nexus, a coding assistant, helped build BOQGuard. The audit checks themselves are deterministic, rules-based code. No AI or LLM is used at audit time.

---

## Who it is for

- Quantity surveyors checking a BOQ before it goes into a tender, valuation or handover pack.
- Engineers and project managers reviewing a contractor's or consultant's bill.
- Small contractors and estimators who need a fast second pair of eyes before pricing or submitting.
- Anyone who receives a BOQ as a spreadsheet or text and wants the arithmetic and internal consistency checked before trusting it.

## The problem

BOQ errors are quiet. A mistyped amount, a rate entered against the wrong line, a duplicated item, a grand total that does not agree with the lines, or a missing DPM / nails / binding wire item can sit unnoticed until they become a variation, a loss or an argument.

Checking these things by hand is slow and easy to skip when a deadline is close. BOQGuard does the repeatable checks immediately and shows exactly what to review, with the original line numbers and the amount at risk for each finding.

It does **not** price the work, invent market rates, certify the BOQ or replace professional judgement.

---

## How to run

Requirements: Node.js 18 or newer. There are no dependencies to install.

```bash
node server.js
```

Then open <http://127.0.0.1:3000>.

- With `PORT` unset, the server binds `127.0.0.1:3000`.
- With `PORT` set, the server binds `0.0.0.0` on that port (for example `PORT=8080 node server.js`, or set `PORT` in your hosting environment).
- `PORT=0` binds `0.0.0.0` on an ephemeral port and prints the actual port.
- The server reads no `.env` file and loads no dotenv package.

Run the test suite:

```bash
node --test
```

The process exits with code `0` when every test passes and non-zero if any fail. On Windows PowerShell, use `node server.js` and `node --test` directly if `npm.ps1` is blocked by execution policy.

### Pages and endpoints

| Route | Purpose |
| --- | --- |
| `GET /` | The single-page app |
| `GET /api/health` | Health check: `{ "ok": true, "status": "ok", "service": "BOQGuard", "version": "1.0.0" }` |
| `POST /api/audit` | Runs the same deterministic audit engine over JSON |

The web page runs the audit engine in the browser, so a BOQ pasted into the page is not uploaded, stored or shared by BOQGuard. The `/api/audit` endpoint exists for scripts and integrations; if you call it, the pasted BOQ is sent to that server in the request body.

---

## What it checks

Checks run in this order.

### 1. Line arithmetic

For every valid line item, BOQGuard compares `quantity × rate` (rounded half-up to 2 decimal places) with the stated amount (also rounded half-up to 2 decimal places).

When they differ, it shows:

- original input line number
- item, quantity, unit and rate
- calculated amount and stated amount
- difference (`stated − calculated`) and whether the line is understated or overstated
- **amount at risk**, labelled as arithmetic

### 2. Reconciliation

Three figures are kept separate and are never silently merged:

| Figure | Meaning |
| --- | --- |
| **(a) Original stated grand total** | The amount on the `GRAND TOTAL` row, if one was provided. If there is no grand-total row, it is shown as **Not provided** and no figure is invented. |
| **(b) Sum of stated line amounts** | The sum of the stated amounts on all valid line items. |
| **(c) Corrected total using corrected line amounts** | The sum of `quantity × rate` across all valid line items. Duplicates are still included. |

A fourth figure, **(d) provisional corrected total excluding confirmed accidental duplicates**, appears **only** when the user ticks the confirmation checkbox for at least one duplicate. It equals (c) minus the corrected values of the confirmed duplicate lines. Unticking the last confirmation removes the fourth figure again.

Every adjustment is explained on one line: each arithmetic correction, the net arithmetic adjustment, the grand-total comparison and each confirmed duplicate exclusion. Duplicates are never removed from the BOQ automatically.

### 3. Duplicates (section-aware)

Duplicate findings are prompts for review. They show both line numbers and are never auto-removed. Confidence levels are:

- **Exact duplicate** — same item, quantity, unit and rate (after case, spacing and punctuation normalisation).
- **Possible duplicate** — similar description and matching quantity and rate.
- **Requires review** — similar description only; quantity and/or rate differ.

**Sections:** section header rows (for example `SUBSTRUCTURE,,,,`, `SUPERSTRUCTURE,,,,`, or recognised single-field headers such as `Substructure`) are tracked per line. Every line item and lump sum records its section. Duplicates are compared **only within the same section**. If the exact same item, quantity, unit and rate appears in two different sections, it is marked **Requires review** with a cross-section note rather than an exact duplicate. Similar descriptions in different sections are not treated as duplicates. Repeated headers with the same normalised name reuse the same section, so repeated `Substructure` headers are one section.

Similarity is deterministic: normalised token overlap (with common filler words ignored) plus a character-bigram fallback. It is a heuristic to prompt a human check, not a semantic judgement.

Each duplicate has its own checkbox: **Confirm as accidental duplicate**. Confirming only affects the provisional corrected total; the corrected total (c), the line items and the exported data remain intact. Duplicate amount at risk is the corrected value of the later line (`quantity × rate`), which is what the provisional total would exclude.

### Lump-sum lines (reviewed separately)

Lump-sum lines are listed separately as **Lump sums reviewed** and are **not** flagged for missing quantity, missing rate or arithmetic mismatch. Their stated amounts are still included in the sum of stated line amounts (b) and the corrected total (c).

Recognised lump-sum lines include:

- `Item/LS` or unit `LS` / `Lump Sum`
- `Provisional Sum` / `Provisional Sums`
- `Prime Cost` / `Prime Cost Sum` / `PC Sum` / `P C Sum`
- `Contingency` / `Contingencies`
- `Allowance` / `Allowances`
- `Client supplied` / `Client-supplied` / `Client supply` / `Free issue` / `Free issued items`
- `Carting away` / `Cart away` / `Carting off`
- `Lump Sum` / `Lump-sum`

A lump-sum row with a missing or invalid amount is rejected with its line number and reason. A plural heading such as `Provisional Sums,,,,` is treated as a section header. Lump sums are not duplicate-checked, but their descriptions still count as evidence for the missing-items checklist (for example `DPM (lump sum)` counts as a DPM item).

### 4. Missing-items checklist (contextual only)

The checklist looks for simple contexts in the item descriptions:

| When this is present | BOQGuard prompts you to check |
| --- | --- |
| Concrete / slab context, or cement + sand + aggregate, or BRC mesh | Reinforcement, formwork, BRC mesh |
| Ground-floor slab wording (e.g. ground-floor slab, oversite, slab on grade, raft foundation), or BRC mesh without an upper-floor/suspended qualifier | Damp-proof membrane (DPM) |
| Reinforcement (rebar, BRC mesh, welded mesh, etc.) | Binding wire |
| Timber formwork (formwork/shuttering with timber, wood, plywood or planks) | Nails |

Every prompt uses this wording:

> **Potentially overlooked - check if required by drawings/specifications.**

Each prompt can be marked:

- Reviewed
- Required but absent
- Not applicable

The checklist never adds a quantity, rate or amount. It is a prompt to check the drawings and specifications, **not proof that an item is required**.

### 5. Rate outliers (user reference rates only)

Rate benchmarking uses **only** the reference rates the user enters in the optional reference-rate panel, compared with the editable percentage threshold (default `10%`).

- A line is an outlier only when its BOQ rate is **more than** the threshold above or below the reference rate entered for that item and unit.
- No reference rate means **Not benchmarked**. BOQGuard does not supply, estimate or fetch market rates.
- BOQ rates are never changed. The amount at risk for a rate finding is `|BOQ rate − your reference rate| × BOQ quantity`, labelled as rate.
- Invalid reference-rate text is reported as invalid and is not benchmarked; it is never silently replaced.
- A zero reference rate is allowed: a zero BOQ rate is within threshold, while a non-zero BOQ rate is flagged with variance `n/a (reference is zero)`.

### Client-safe summary view

The results include a separate **Client summary** view (and **Copy client summary** action) written in plain language for sharing with a client. It avoids technical jargon and covers:

- **Arithmetic** — how many checked lines were verified and how many errors were found, with each error shown in plain terms
- **Duplicates** — whether any lines looked like duplicates and what to check
- **Missing items checked** — prompts to check against drawings/specifications, with no invented amounts
- **Totals** — stated grand total, sum of line amounts as written and corrected line-by-line total; the provisional total appears only when a duplicate is confirmed
- lump-sum lines reviewed separately, rate check in plain terms, and a confidentiality note

The same plain-language summary is available as `buildClientSummary(audit)` / `buildClientSummaryModel(audit)` in the engine and is copied by the page's **Copy client summary** button. It is an automated checking summary, not a professional certification.

### Audit dashboard and amounts at risk

The results start with a dashboard showing:

- line items analysed
- arithmetic errors
- duplicates (exact / possible / requires review)
- grand-total discrepancy
- checklist warnings
- rate outliers
- overall status

Amounts at risk are shown **per finding and by category**: arithmetic, duplicate, grand total and rate. They can overlap (for example, a duplicated line may also have an arithmetic error) and are **never summed into one “loss” figure**. Each finding card carries its own category label and amount.

Overall status is:

- **No issues detected** when there are no findings, prompts, invalid references or rejected lines in the valid input;
- **Review required** when anything is flagged;
- **Review required — incomplete input** when at least one input line was rejected.

Checklist review marks are recorded in the report but do not clear detected findings.

---

## Input formats and parser rules

Paste one line item per line with five fields:

```text
item, quantity, unit, rate, amount
```

Example CSV:

```csv
item,quantity,unit,rate,amount
Cement 50kg bags,240,bags,9500,2052000
Sharp sand,18,m3,22000,396000
GRAND TOTAL,,,,4336800
```

Supported formats:

- **CSV** (comma-separated)
- **TSV** (tab-separated)
- **Pipe-separated** (`|`)

Parser behaviour:

- Delimiter is auto-detected from unquoted separators across the non-empty lines.
- A header row is optional. Header synonyms such as `Description`, `Qty`, `UOM`, `Unit rate` and `Total` are recognised. Repeated header rows are skipped.
- Section header rows are recognised and tracked per line. A row whose first column is a recognised section name and whose other columns are empty (for example `SUBSTRUCTURE,,,,` or `SUPERSTRUCTURE,,,,`) starts a section. Single-field section labels use the same recognition. Common headings include `Substructure`, `Superstructure`, `Section A:`, `Bill 1`, `Ground Floor`, `Excavation`, `Piling`, `Waterproofing`, `Electrical` and similar; repeated section names reuse the same section. A malformed item row whose trailing fields are all empty (for example `Cement 50kg bags,,,,`) is rejected with its line number and an empty-field reason instead of being silently treated as a section header.
- Lump-sum rows (see **Lump-sum lines** above) are parsed separately with their stated amount and section, and listed as **Lump sums reviewed**. Missing quantity/rate on these rows is not an error, and quantity × rate arithmetic is not checked for them.
- Quoted fields may contain the delimiter, including commas in descriptions: `"Cement, OPC 42.5R (50kg)",10,bags,9500,95000`. Doubled quotes inside a quoted field become a literal quote.
- Currency symbols and codes (for example `₦`, `$`, `€`, `£`, `NGN`, `USD`) and thousands separators are accepted in rate, amount, total and reference-rate fields. Standard `1,234,567.89` and `1.234.567,89` grouping is handled.
- In CSV lines, unquoted thousands separators in the rate, amount and total columns are tolerated when the column split is clear (for example `Cement 50kg bags,240,bags,₦9,500.00,₦2,052,000.00` or `GRAND TOTAL,,,,4,336,800.00`). Quoting those fields is still the safer habit.
- Decimal quantities and rates are accepted.
- Empty lines are ignored but still count toward physical line numbers.
- Optional `SUBTOTAL` / `SUB-TOTAL` rows are ignored for line checks. The last `GRAND TOTAL` / `TOTAL` row is used as the stated grand total. Multiple grand-total rows and ignored subtotal rows are noted in the reconciliation notes.
- Lump-sum stated amounts are included in the sum of stated line amounts (b) and the corrected total (c), and are listed separately in the results, report, plain-text report and annotated CSV (`record_type` = `lump_sum`).
- A malformed line is rejected with its **original input line number** and a reason; the remaining valid lines are still checked. Examples of rejection reasons: wrong column count, empty field, invalid number, negative quantity/rate/amount, unterminated quote, or a total row or lump-sum row with a missing/invalid amount.
- If no valid line items remain, the audit returns a clear error with any rejected lines and does not show a fake result.
- An empty or whitespace-only paste shows a clear error.

Line numbers in findings, rejected-line messages, the report and the annotated CSV are **physical line numbers in the pasted input** (the header, blank lines and total rows count).

### Limits

- Maximum input: **100,000 characters** and **2,000 physical lines** per audit.
- API request body limit: **160 KB** (JSON wrapper around the input limit).
- Item descriptions: up to 500 characters. Units: up to 40 characters.
- Money is rounded half-up to 2 decimal places. Rates, amounts, totals and reference rates are treated as money. Quantity precision is preserved for `quantity × rate`; trailing zeros are trimmed for display.

The page shows a live character counter and flags over-limit input before sending it to the audit engine.

---

## Using the page

1. Optionally enter a BOQ name and change the currency symbol. **NGN (`₦`) is the default.**
2. Paste the BOQ, or press **Load sample** to load the labelled sample with planted errors.
3. Optionally open **Reference rate check** and enter reference rates only for the items you can benchmark. Set the threshold percentage if needed.
4. Press **Audit BOQ**.
5. Review the dashboard and sections: Line arithmetic, Reconciliation, Duplicates, Lump sums reviewed, Missing-items checklist, Rate outliers and Client summary.
6. Tick **Confirm as accidental duplicate** only for duplicates you have checked. The provisional corrected total appears only when at least one duplicate is confirmed.
7. Mark checklist prompts as Reviewed, Required but absent or Not applicable.
8. Use the client-safe summary:
   - **Client summary** shows arithmetic verified/errors, duplicates, missing items checked and totals in plain language, with no technical jargon.
   - **Copy client summary** copies the plain-text client-safe summary.
9. Use the report actions:
   - **Print / Save PDF** — prints the report paper only.
   - **Copy report (plain text)** — copies a plain-text version of the report.
   - **Download annotated CSV** — downloads the original records plus annotations, totals, rejected lines and confirmation state.

The page shows a confidentiality note: **your BOQ is audited in your browser — it is not stored or shared by BOQGuard.**

The page updates the audit when you edit the input, reference rates, threshold, duplicate confirmations or checklist marks. Editing the BOQ text resets duplicate confirmations and checklist marks, so a provisional exclusion or review mark never carries over to changed lines.

### Sample BOQ (labelled sample with planted errors)

```csv
item,quantity,unit,rate,amount
Cement 50kg bags,240,bags,9500,2052000
Sharp sand,18,m3,22000,396000
Granite 3/4 inch,26,m3,28000,772800
BRC mesh,12,sheets,45000,540000
Binding wire,8,rolls,6500,52000
Formwork timber,60,planks,3800,228000
Sharp sand,18,m3,22000,396000
GRAND TOTAL,,,,4336800
```

The sample is illustrative and intentionally contains errors. BOQGuard finds:

| Check | Result |
| --- | --- |
| Line 2 — Cement 50kg bags | 240 × ₦9,500.00 = ₦2,280,000.00; stated ₦2,052,000.00; **understated by ₦228,000.00** |
| Line 4 — Granite 3/4 inch | 26 × ₦28,000.00 = ₦728,000.00; stated ₦772,800.00; **overstated by ₦44,800.00** |
| Duplicate | **Exact duplicate**: line 3 and line 8, Sharp sand (18 m3 × ₦22,000.00) |
| Grand total | Stated ₦4,336,800.00 vs sum of stated line amounts ₦4,436,800.00 → **₦100,000.00 understated** |
| Reconciliation | (a) ₦4,336,800.00 · (b) ₦4,436,800.00 · (c) ₦4,620,000.00 |
| After confirming the duplicate | Provisional (d) ₦4,224,000.00 (only then is the fourth figure shown) |
| Checklist | **Damp-proof membrane (DPM)** and **Nails (for timber formwork)** |
| Rate outliers | 0 when no reference rates are entered; all 7 lines are **Not benchmarked** |

---

## API

### `GET /api/health`

```json
{
  "ok": true,
  "status": "ok",
  "service": "BOQGuard",
  "version": "1.0.0"
}
```

### `POST /api/audit`

Request body (JSON):

```json
{
  "boq": "item,quantity,unit,rate,amount\nCement 50kg bags,240,bags,9500,2052000",
  "boqName": "Substructure BOQ",
  "currencySymbol": "₦",
  "thresholdPercent": 10,
  "referenceRates": [
    { "item": "Cement 50kg bags", "unit": "bags", "rate": 8000 }
  ],
  "confirmedDuplicates": ["dup-L3-L8"],
  "checklistStatuses": { "dpm": "required-absent", "nails": "not-applicable" }
}
```

- `boq` is required and must be a string. `input` or `text` are accepted as aliases.
- `referenceRates` may be an array of `{ item, unit, rate }` rows or an object keyed by `makeReferenceKey(item, unit)` (`"<normalised item>||<normalised unit>"`). An object key without `||` is matched by item alone. Blank/missing values mean no reference rate.
- `confirmedDuplicates` is an array of duplicate finding ids, e.g. `dup-L3-L8`.
- `checklistStatuses` accepts `unreviewed`, `reviewed`, `required-absent` and `not-applicable`.
- Successful audits return `200` with `ok: true` and the full result (`lines`, `sections`, `lumpSums`, `arithmeticFindings`, `duplicateFindings`, `totalFinding`, `reconciliation`, `checklist`, `rateAnalysis`, `dashboard`, `rejectedLines`, `meta`). Each line includes its `section`, `sectionKey` and `sectionIndex`; `lumpSums` lists the lump-sum lines reviewed; `duplicateFindings` includes `crossSection`, `sectionA` and `sectionB`.
- Empty/invalid audits return `400` with `ok: false` and `error`; over-limit input or request bodies return `413`.
- Partial audits (some lines rejected, some valid) return `200` with `ok: true`, `rejectedLines` populated and overall status `Review required — incomplete input`.

The browser page does not call this endpoint; it loads the same engine from `/engine.js` and runs it locally.

---

## Report

The report section is a print-friendly document containing:

- BOQ name and audit date/time
- Summary and overall status, sections detected and lump sums reviewed
- Findings: line arithmetic, duplicates (with section information), grand-total discrepancy, missing-items checklist, rate outliers, and lump sums reviewed
- Reconciliation: (a), (b), (c), and (d) only when confirmed duplicates exist, with one-line adjustments and notes
- Rejected input lines, if any
- Assumptions and limitations, including the confidentiality note that the BOQ is audited in the browser and not stored or shared by BOQGuard
- A clear statement that the report is an automated rules-based check and **not a professional certification**

The **Client summary** view and **Copy client summary** action provide a separate plain-language, client-safe summary with arithmetic verified/errors, duplicates, missing items checked, totals and the confidentiality note. The **Copy report (plain text)** action produces the full report in plain text. The **Download annotated CSV** action adds columns for calculated amount, difference, arithmetic status, duplicate role/confidence/linked line/confirmation, rate benchmark status, reference rate, variance, rate amount at risk and notes; it includes section names, lump-sum rows marked `lump_sum_reviewed`, and cross-section duplicate notes. Text cells that begin with spreadsheet formula characters are prefixed with an apostrophe to reduce CSV formula-injection risk.

The report never implies professional certification, valuation or approval.

---

## Tests

```bash
node --test
```

The `node:test` suite covers:

- line arithmetic error, correct lines and overstated lines
- grand-total discrepancy and missing grand total
- three reconciliation figures and one-line adjustments
- exact, possible and requires-review duplicates with both line numbers
- section headers tracked per line, repeated section headers, duplicates only within the same section, and exact cross-section matches marked requires review
- malformed rows with all trailing fields empty rejected instead of becoming section headers; common title-case section headings recognised
- lump-sum lines (Item/LS, Provisional Sum, Prime Cost/PC Sum, contingency, allowance, client-supplied, carting away and unit LS) listed separately, skipping missing quantity/rate/arithmetic checks while staying in totals
- client-safe summary plain language, required sections, provisional-total visibility and confidentiality note
- provisional duplicate exclusion only after explicit confirmation
- checklist triggers for concrete/slab, ground-floor slab/DPM, reinforcement/binding wire and timber formwork/nails, plus review marks
- rate outliers against user reference rates, editable threshold boundaries, below-reference outliers, zero reference rates and invalid references
- not-benchmarked behaviour with no or partial reference coverage
- quoted CSV descriptions containing commas and escaped quotes
- TSV and pipe-separated input
- currency symbols, thousands separators (quoted and unquoted CSV, plus two-column totals) and decimal quantities/rates
- malformed lines rejected with original line numbers and reasons while valid lines are still checked
- empty/blank/header-only input and input-size limits
- subtotal/grand-total row handling
- sample BOQ finds all planted issues and expected figures
- plain-text report content and provisional figure visibility
- annotated CSV annotations, confirmations, rejected lines and formula-injection protection
- health endpoint, audit API, static assets, security headers, oversized requests, wrong methods and path traversal refusal
- server binding configuration (`0.0.0.0` when `PORT` is set, `127.0.0.1:3000` otherwise)
- load test (`test/load.test.js`): 100 sequential and 50 concurrent `/api/audit` requests with zero failures and reported min/avg/median/p95/max/total response times

The final test run's pass/fail counts and exit code are recorded in `NEXUS_LOG.md` and in the delivery note for this task.

---

## Assumptions and honest limits

- **Deterministic and rules-based.** BOQGuard does not use AI or LLMs at audit time. Nexus helped build the project; the checks are ordinary deterministic code.
- **Sample data is illustrative.** The loaded sample is fabricated to demonstrate the checks and includes planted errors. It is not market data or a real BOQ.
- **No users, revenue or production history yet.** BOQGuard is a new, self-contained tool. There are no accounts, payments, subscriptions, analytics or customer data.
- **No PDF parsing.** Input must be pasted text in CSV, TSV or pipe-separated form. Scanned PDFs, Excel files, images and native spreadsheet formulas are not read.
- **No market rates.** Rate checks compare only against reference rates the user enters. BOQGuard does not know current market prices and never changes a BOQ rate.
- **Checklist is a prompt, not proof.** Contextual prompts are based on item wording and simple ingredient/mesh heuristics. They can miss a required item or flag something that is not required. They add no quantity, rate or amount and do not replace checking the drawings and specifications.
- **Duplicate detection is heuristic.** Normalised token and character similarity is deterministic but can miss a duplicate phrased very differently or flag related items for review. Section tracking narrows comparisons to the same section, with exact cross-section matches flagged for review. Nothing is removed automatically.
- **Lump-sum detection is label/unit-based.** Rows matching the listed lump-sum labels or a lump-sum unit (`LS`, `Lump Sum`) are reviewed separately and not arithmetic-checked. A measured item whose description happens to contain one of those words may be treated as a lump sum; check the listed lump sums reviewed.
- **Arithmetic scope.** The check is `quantity × rate` versus the stated amount, at 2 decimal places, half-up. It does not check rate build-ups, unit consistency, tax, retention, preliminaries, measured-work rules or contract-specific rounding.
- **Totals are only as good as the rows supplied.** Subtotal rows are ignored, the last grand-total row is used as the stated total, and no missing total is invented.
- **Not a replacement for a quantity surveyor or engineer.** BOQGuard is a checking aid. It does not provide a professional certification, valuation, opinion or approval, and findings must be verified against the source documents.
- **Line numbers are physical input lines.** Header, blank, subtotal and grand-total rows count toward line numbers.
- **Currency symbol is a display/parse convenience.** The default is NGN (`₦`) and the symbol is editable. No foreign-exchange conversion is performed.
- **Limits.** 100,000 characters, 2,000 lines, 160 KB API bodies, 500-character item descriptions and 40-character units. The browser reference-rate editor shows up to 150 unique items; larger sets can be passed to `/api/audit`.

---

## Privacy and security notes

- No third-party scripts, fonts, trackers or CDNs are loaded. The Content Security Policy only allows same-origin assets.
- The page runs the audit in the browser; the BOQ text is not uploaded, stored or shared by BOQGuard. A visible confidentiality note says: **your BOQ is audited in your browser — it is not stored or shared by BOQGuard.**
- All user-supplied text is escaped before being inserted into result HTML, attributes or the report.
- Security headers include CSP, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer` and a restrictive permissions policy.
- The static file map is an explicit allowlist, so path traversal attempts are refused.
- No `.env` file, secret, key or password is read by the application or its tests.

---

## Project structure

```text
boqguard/
├── server.js              # Zero-dependency Node HTTP server, static allowlist, /api/health, /api/audit
├── lib/
│   └── engine.js          # Shared deterministic audit engine (Node + browser), parser, reports, CSV
├── public/
│   ├── index.html         # Single-page app shell
│   ├── styles.css         # Mobile-first styles and print stylesheet
│   ├── app.js             # UI state, rendering, escaping, copy/download/print actions
│   └── favicon.svg
├── test/
│   ├── engine.test.js     # Parser, checks, reconciliation, reports, CSV
│   ├── server.test.js     # HTTP API, static serving, security and binding config
│   └── load.test.js       # 100 sequential + 50 concurrent audit load test with timings
├── package.json           # No dependencies; start/test scripts
├── README.md
└── NEXUS_LOG.md           # Task log
```

## Credits

Nexus, a coding assistant, helped build BOQGuard. The audit checks are deterministic, rules-based code; no AI or LLM is involved when an audit runs.

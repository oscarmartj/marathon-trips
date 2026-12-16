# Audit C: screen-level design of the Tabiso Run admin panel

Scope: read-only review of source in `/home/claude/wt-19.audit` (main). Nothing was run, so field and button counts below are read from the code (a page with more rooms or hotels shows more). Paths are relative to `apps/web/src` unless stated. Copy keys are in `apps/web/messages/en-AU.admin.json` (3,824 strings; the biggest groups are catalogue 899, pricing 454, crm 389, gatewaySetup 258).

## 0. Summary

The owner's "too complex" is mostly **structural, not wording**. The copy is better than expected: it is plain Australian English, with little raw jargon. What makes it hard to use is the shape of the screens:

1. A flat sidebar of **31 links** with no grouping, with no "start here".
2. Heavy pages made of **10 to 13 stacked cards**, each with its own form and its own Save button. The package editor has about a dozen Save buttons.
3. **No shared admin kit.** The admin has a few helpers (`Section`, `EntityForm`, `ActionButton`, `Status`) but 40+ files hand-roll their own tables and forms. The public-site kit from phase 17 (`components/ui/`) is not used and its CSS (`ui.css`) is not even loaded in the admin layout.
4. **Destructive actions have no confirmation**, and look like plain text. A working `ConfirmDialog` exists but only the race-media screen uses it.
5. Statuses are plain text, not badges. Tables are mostly bare: no search, sort or pagination on most.
6. Several finishing gaps: the Settings page still says "This admin page is a placeholder", and global search finds records it cannot open.

Findings are ranked in section 1. The jargon table is section 2, the kit proposal is section 3 and progressive disclosure is section 4. Section 5 has per-screen notes.

---

## 1. Findings, ranked

### HIGH

**H1. Destructive actions run on one click, with no confirmation, and look like body text.**
- `components/admin/catalogue/kit.tsx` `ActionButton` (about line 220): `danger` renders `className="link-button"` and calls the API immediately, with no dialog.
- `app/globals.css`: `.link-button` is declared twice. The later declaration (the one under "Shared panel tables") sets `text-decoration: none`, `padding: 0 var(--space-1)` and `color: ink`. A danger button therefore looks like a word in a sentence, with no underline, border or colour.
- Used with `danger` for: delete package (`package-detail.tsx` ~372), remove a room or entry option (~233, ~279), unlink hotel (~321), delete stock pool (`edition-detail.tsx` ~150), delete hotel, remove distance (`race-detail.tsx` ~137), delete supplier, contract, allotment, contact, cost (`suppliers/supplier-detail.tsx`), delete content item and report, archive custom field and key date.
- A confirm dialog already exists (`components/admin/catalogue/race-media/confirm-dialog.tsx`: native `<dialog>`, focus trap, Escape, focus return) and is only used by race media. Also, `.btn--danger` is visually almost the same as `.btn--plain` (only a 3px border), so even where it is used it does not read as dangerous.
- Why it hurts: one mis-click on a list of Remove links deletes a room or package. A solo non-developer operator is exactly who gets bitten.
- Fix: move `ConfirmDialog` to a shared `admin/ui/` folder. Make `ActionButton danger` open it with a sentence naming the thing ("Remove the Double room from this package?"). Give the danger variant a real look: solid `--color-danger` background with white text, which is a pair already in brand tests (`['danger','surface']` is listed, and a white-on-danger pair should be added to `contrastPairs`). Never render a destructive action as `link-button`.

**H2. The package editor is one very long page with about a dozen forms and Save buttons, and the "do this next" is unclear.**
- `components/admin/catalogue/package-detail.tsx`. Cards in order: Setup steps (nav card), "Copy this package" (a 6-field form, placed *before* Step 1), Step 1 Details (11 fields plus custom fields, then a second form of participation checkboxes), Step 2 entries, Step 3 hotels and rooms, Step 4 extras, Step 5 prices, Step 6 deposit, Step 7 publish, Instant booking, Delete. That is **11 cards**.
- Each room has its own price form (`InlinePrices`, up to 4 occupancies x 2 prices = 8 inputs, plus "In force" and "In the draft" hints under every input, plus its own Save button). With 3 rooms that is about 25 price inputs and 3 more Save buttons on top of the form buttons. A rough count for a typical package is 45+ visible inputs and 12+ buttons competing.
- No single primary action. The most important action (open for sale) is buried in Step 7 at the bottom, and its `btn` looks like the other 12 buttons (`SaleStatusStep`, `package-setup.tsx` ~95). It is `aria-disabled` with the reason shown only in a list above it.
- The checklist (`SetupChecklist`) is a good idea and the right pattern, but it is a bare ordered list inside a card, not sticky, and does not say "Next: add a room" or show "3 of 7 done".
- Fix: (a) make the checklist a sticky summary sidebar with a progress count and one "Next step" button; (b) one step visible at a time, or collapse completed steps (`<details open>` only for the first todo step); (c) move "Copy this package" and "Delete" into an "Other actions" area at the bottom; (d) one price table per package (rooms as rows, occupancies as columns) with a single Save, instead of one form per room; (e) show "Open for sale" as the page's single primary button, in the header, with the missing list beside it.

**H3. The Settings page still shows "This admin page is a placeholder", and it does not match its own intro.**
- `app/admin/(panel)/settings/page.tsx` is the only page that omits `placeholder={false}`, so `AdminPage` (`components/admin-page.tsx`) renders `admin.placeholder` = "This admin page is a placeholder. Its content arrives in a later task."
- `admin.settings.intro` = "Brand, payment methods and site settings." but the page holds only two cards (Custom fields, Languages). Payment methods and brand are not there.
- Why it hurts: it reads as "unfinished", and tells the operator that the product is not trustworthy. The intro sends them looking for settings that are elsewhere.
- Fix: remove the placeholder (delete the `placeholder` prop and notice altogether once every page passes false). Make the intro match: "Custom fields and website languages." Add links to where Payment gateways and Staff live, or move those under a Settings group in the nav (see H4).

**H4. The sidebar is 31 ungrouped links, in an order that follows the build phases, not the owner's day.**
- `lib/routes.ts` `adminRoutes` with `nav: true` (31 admin items); `components/admin-page.tsx` renders them with `NavLinks`.
- Order is: Dashboard, Races, Packages, Pricing rules, Cancellation policies, Hotels, Suppliers, Supplier payments, Content, Bookings, Quotes, Templates, Complaints, Key dates, Trip lists, Reports, Waiting list, Automations, Tasks, Customers, Settings, Feature flags, Integrations, API documentation, Payment gateways, Reconciliation, Customer money, Trip results, Staff, Your sessions, Roles.
- Bookings (the daily job) is the 10th link. Developer pages ("Feature flags", "Integrations", "API documentation") sit in the same list as "Bookings". On a phone (the grid is single-column below 48rem, `.admin` in `globals.css`) the 31 links are stacked above the page content, so content starts after about 31 touch targets of 44px.
- The sidebar is not sticky, so on a long page it scrolls out of view.
- Fix: group under 5 headings (Today, Catalogue, Money, People, Settings), and collapse the developer-ish ones under "Advanced" (see section 4, item 1). Add a "Menu" disclosure on small screens. Make the sidebar `position: sticky; top: 0; max-height: 100vh; overflow: auto`.

**H5. Global search finds records that it cannot open.**
- `components/admin/global-search.tsx`: `RECORD_PATHS` has one entry, `{ Task: '/admin/tasks' }`. Every other result (customer, booking, race and so on) renders as plain, non-clickable text (`: h.title`).
- Why it hurts: the search box is the most natural "I do not know where it lives" tool for a non-developer, and it is on every page.
- Fix: add paths for Customer, Booking, Quote, Race, Package, Complaint, Supplier (the detail routes already exist: `/admin/customers/[id]`, `/admin/bookings/[id]`, and so on). Show the type as a small label ("Customer") next to the title.

### MEDIUM

**M1. The shared table component is used by one page; the rest are hand-rolled with inconsistent features.**
- `components/admin/table/data-table.tsx` (291 lines, with search, filters, saved views, CSV, bulk actions, sort, pagination, tags, notes, empty state) is imported only by `table/tasks-table.tsx`. 41 other files contain their own `<table>`.
- Examples of the inconsistency: Bookings (`crm/inbox.tsx`) has tabs, search (min 2 characters) and cursor paging with only "Previous / Next" and no page indicator, and no `table-wrap`, so it overflows on narrow screens. Customers (`crm/customers.tsx`) has search and the same cursor paging. Races and Packages have their own pager (`admin.catalogue.common.pageOf`). Gateways, Pricing, Customer money and Reconciliation have no search, sort or paging.
- The DataTable itself is heavy for a solo operator: four collapsed `<details>` (Filters, Views, CSV, New) above the table, plus bulk bar, and a slide-in record panel. It is the opposite of simple, so "just use DataTable everywhere" would make things worse.
- Fix: build a light `DataTable` (search box, one status filter, sortable headers, 25-row pages, empty state with a next action) and keep the full one as "Advanced table". Roll out to Bookings, Customers, Quotes, Races, Packages, Complaints, Suppliers.

**M2. Status is plain text almost everywhere; only a few places use the `.badge`.**
- Bookings table: `statusLabel('booking', b.status)` as bare text (`crm/inbox.tsx`). Same for customer bookings, quotes, complaints (`complaint-detail.tsx` ~146), integrations keys (`integrations-panel.tsx` ~162), staff (`staff-panel.tsx` ~85), gateways status and mode, pools "Confirmed by supplier" Yes/No, sale status.
- `.badge` exists (`globals.css`: 2px border, 0.85rem) but there is only one variant, `.badge--warn`, which differs from the base only by border colour, so it relies on colour alone for the "warn" meaning in most places (WCAG 1.4.1; the text "Overdue" saves most uses, but `Low` and `Done`/`To do` are weak).
- Fallback behaviour shows raw enum values: `statusLabel()` (`crm/crm-kit.tsx`) returns the raw `status` for an unknown value; `label()` in `catalogue/kit.tsx` and `maybe(...)` in `table/shared.ts` fall back to the raw key. A new status added in the API would appear as `snake_case` text.
- Fix: `StatusBadge` with 4 tones (neutral, good, attention, bad), each with a text label and a small shape/icon so it is not colour-only, driven by one map `status -> tone` per entity. Use it in every table and header.

**M3. Save feedback is inconsistent, easy to miss and sometimes missing.**
- `EntityForm` (`catalogue/kit.tsx`): success shows a `.notice` paragraph below the button ("Saved."), which is the same yellow style as the placeholder notice, and it stays on screen forever (never cleared when the person edits again). With a dozen forms on one page, "Saved." may appear far from the button the person just pressed.
- `ActionButton`: success shows nothing; it silently reloads (`onDone`). After "Remove", the row simply disappears, with no message and no undo.
- `InlinePrices`: a separate pattern: a "Not saved yet." span and a `role="status"` paragraph.
- No page-level toast and no "unsaved changes" warning when leaving a form (except the price forms' internal `unsaved` flag, which only blocks publishing).
- Fix: one `Toast` region (`role="status"`, polite) at the top of `AdminPage`, fed by a small hook, auto-dismissed after about 6 seconds; keep inline text for errors only. Clear a form's message when a field changes.

**M4. Page header has no purpose line that fits the task, no primary action slot and no breadcrumb.**
- `components/admin-page.tsx` renders `<h1>{title}</h1><p>{intro}</p>`. Detail pages reuse a generic title ("Package", "Booking", "Customer", keys `admin.catalogue.packages.detailTitle`, `admin.crm.booking.title` and so on) and then an `<h2>` with the real name (`package-detail.tsx` ~190 `<h2>{enAU(pkg.name)}</h2>`). So the page says "PACKAGE" in the big heading and the actual package name second.
- The "back" and sibling links are text joined with `' | '` in a paragraph (`package-detail.tsx` ~185).
- Fix: header = breadcrumb ("Races / Berlin Marathon 2027 / Packages"), `h1` = the record name, one status badge, one-line purpose, and a right-aligned primary action.

**M5. All headings are forced to UPPERCASE.**
- `app/globals.css`: `h1, h2, h3 { text-transform: uppercase; line-height: 1.05; }`. This is the public brand style, applied to the admin too. Long, sentence-like headings read poorly in capitals ("STEP 1: DETAILS AND WHO CAN BOOK", "CUSTOMERS WOULD LOSE A WAY TO PAY", "CHECKS AGAINST THE LEDGER AND THE COST ITEMS"). Some screen readers also read capitalised text letter by letter.
- Fix: in `.admin__main`, set `text-transform: none`, smaller heading sizes (h1 1.75rem, h2 1.25rem) and a normal line-height of 1.25.

**M6. Customer money has a 12-column table; Gateways have a 7-column table with 5 link-style actions per row.**
- `customer-money-panel.tsx` line ~30: columns trip, bookings, held, paid, ownMoney, owed, notEarned, over, debt, earned, keep, fees. The labels are accountant-style ("Margin not yet earned", "Overpayments to give back", "Owed by customers", "Keep separate"). The footer says "This report is a working aid, not accounting or tax advice."
- `gateways-panel.tsx` ~186-241: columns Account, Gateway, Mode, Status, Last connection test, Webhook, Actions. Actions are up to 5 `link-button`s per row (Test connection, Activate/Pause/..., Change credentials, Set webhook secret, New webhook address) that all look like plain words.
- Also `/admin/gateways` and `/admin/gateways/connect` both have "add an account" forms (`admin.gateways.create.title` = "Add an account" and `admin.gatewaySetup.create.title` = "Add a test account"), plus a 6-column "Available gateways" catalogue table. A first-time visitor sees 5 sections and two ways in.
- Fix: customer money: one "Money you are holding" headline number per currency and a 4-column trip table (Trip, Paid by customers, Keep separate, Margin earned), with the rest under "Show all columns". Gateways: one card per account with a status badge and at most one primary button; actions in a "More" menu; move the catalogue to "Advanced".

**M7. Reconciliation shows internal IDs and an engine-style row.**
- `admin.reconciliation.row` = "{account}, {date}, run {attempt}: {status}, {count} differences, {checked} items compared"; `admin.reconciliation.difference` = "{code}: {entity} {id}" prints a raw entity ID (a UUID) next to the label.
- A list of paragraphs, not a table. "Run now for {account}" is a primary `btn` repeated per account, with no explanation of what happens (the explanation is in the intro, which is far from the button).
- Fix: table with Date, Account, Result badge ("All matched" / "3 to check"), and a "Show" disclosure. Replace the ID with a link to the payment or booking ("Payment for booking TR-1042"). Move the "daily at 4:10 am" sentence beside the button.

**M8. Booking detail stacks 11 panels, and approve/decline are lopsided.**
- `crm/inbox.tsx` `BookingDetail`: summary, actions (only while requested), status message, then Cancellation, Payment links, Transfers, Refunds, Receipts, Amendments, Notes. That is about 8 to 10 cards for one booking, each with its own forms.
- Approve is a `btn`; Decline is a `link-button` (looks like text), the Reason field is "optional" for approve and required for decline, and the "required" error appears only after clicking (`admin.crm.booking.reasonRequired`). The `step-up` authenticator prompt then appears as another card at the bottom of the Actions section (`step-up.tsx`).
- Fix: a status header with next-step buttons (Approve, Decline with a required reason in a dialog); then tabs or a "Money" and "Changes" disclosure for payment links, transfers, refunds, receipts, amendments, cancellation. Show the status as a badge in the header.

**M9. "Authenticator code" prompts appear as unexpected inline cards.**
- `components/admin/step-up.tsx`: when the API answers `step_up_required`, a card with heading "auth.stepUp.title" is rendered in the page flow at wherever the hook's `prompt` was placed, which may be below the fold; focus goes to the input via `autoFocus`, but the page may not scroll, and the person who just pressed "Run now" sees nothing change visually if the prompt is off-screen.
- Fix: render step-up in the shared `ConfirmDialog` (modal, focus trap), with the sentence "To keep your money safe, enter the 6-digit code from your authenticator app".

**M10. Money and date inputs are different on each page.**
- Money: package forms use `type="text" inputMode="decimal"` with a currency in the label (`package-setup.tsx` `InlinePricesForm`); the deposit amount is `type: 'text'` with hint `admin.catalogue.packages.depositAmountHint`; `rate-editor.tsx`, `cancellation-policies.tsx`, `routing-panel.tsx`, `supplier-payments.tsx`, `pricing/adjustment-form.tsx` use their own parsing (`parseMoney`, `dollarsToMinor`). None shows a currency symbol or prefix next to the box.
- Dates: 43 date or datetime-local inputs, all native; labels vary ("Check-in date", "Start date", "Starts"); times mix Brisbane and UTC (`formatMoment` is `Australia/Brisbane`; `formatDay` in `kit.tsx` uses `timeZone: 'UTC'`).
- Percent: deposit percent is a text box that converts to basis points in code (`percentToBps`).
- Fix: `MoneyField` (prefix "A$", right-aligned, always 2 decimals on blur) and `DateField` (format hint "e.g. 14 Mar 2027", never a time unless needed). This is display only; parsing stays in the existing helpers, and the amount to charge still comes from the API.

### LOW

**L1. Required and help text patterns.** `EntityForm` adds one "* means the field is required." note per form (`admin.catalogue.common.requiredNote`), repeated 10+ times on the package page. `aria-hidden` on the asterisk is fine, but `required` is also set on the input, so screen readers are covered. Show the note once per page, and mark optional fields as "(optional)" instead, since most fields are required.

**L2. Hints that just repeat labels or state the obvious.** `admin.catalogue.packages.depositHelp` = "Prices and totals come later. This is only the deposit the package asks for."; `admin.catalogue.packages.fields.slug` hint (see jargon table); many price hints ("In force: not set") repeated under every input.

**L3. Checkbox rows without grouping.** The participation options are checkboxes in an `EntityForm` with no `<fieldset>`/`<legend>` (the heading is a separate `<h3>`); screen reader users hear the options with no group name. Same for `show-all-hotels`.

**L4. Link-buttons are small and look like text.** `.link-button { min-height: 2rem; }` (32px) passes WCAG 2.5.8 (24px), but sort headers, tabs (`inbox.tsx` unselected tabs use `link-button`; the selected one uses `btn`), Previous/Next and Cancel are visually indistinguishable from plain words. The selected-tab cue is only the button style (plus `aria-pressed`). Use a real tab pattern or at least an underline/border for the active tab.

**L5. Disabled "Previous/Next" are `disabled` text links with no page number** (`inbox.tsx`, `customers.tsx`). Add "Showing 1 to 25".

**L6. Empty states are one plain line.** E.g. `admin.catalogue.pools.empty` = "No stock yet.", `admin.crm.inbox.empty`, `admin.reconciliation.none`. They do not say what to do next ("Add the first stock pool").

**L7. `.admin__main details` and `summary` styling is minimal.** Disclosures ("Add a room to Hotel X", "Edit {label}") look like text, with no chevron, so they are not recognised as expandable. Add an icon and a border.

**L8. Colour contrast: tokens are checked, usage is not.** Brand pairs are tested in `brand.test.ts` (ink on surface, danger on surface, onNotice on notice and so on), which is good. Gaps: the disabled `.btn` (dashed border, ink on muted) is fine; `.badge--warn` is distinguished only by border colour; success and error messages use the same `.notice`/`.form-error` visuals with text only, no icon.

**L9. Dashboard (home).** `dashboard/dashboard-panel.tsx` renders up to 5 cards (New booking requests, Payments to collect, Tasks due, Places left, Alert subscribers by race), each with a sentence summary and a table. It is the best-structured page and reasonable, but: (a) no "what to do first" ordering by urgency (order is fixed); (b) each card has a text summary instead of a big number ("Requests waiting for an answer: 3."); (c) empty sections show only the summary sentence, not "All clear"; (d) "Places left" shows the term "Pool" in the column header and `Pool kind: label` (key `admin.dashboard.stock.pool`); (e) "Alert subscribers by race" is low value for a daily start page and could be collapsed.

---

## 2. Jargon and wording to change

The copy is mostly clean. The list below is the real jargon found (searched for slug, minor units, step-up, snapshot, adapter, price version, stock pool, allotment, supporter, ledger, ID, webhook, enum values, UUIDs).

| Current string | Copy key | Proposed (Australian English) |
|---|---|---|
| "Web address (slug)" | `admin.catalogue.packages.fields.slug` | "Web address ending (for example berlin-2027-standard)" and show the full address as a preview |
| "this web address (slug) is already in use" | `admin.table.csvCodes.slug_taken`, `admin.catalogue.errors.race_slug_taken`, `...package_slug_taken` | "This web address is already used. Choose a different ending." |
| "Stock" / "Add a stock pool" / "Stock pools" | `admin.catalogue.pools.title`, `.add`, `.caption` | "Places available" / "Add places" |
| "Entries, rooms and extras are drawn from stock pools. A pool that reaches its low-stock level shows a warning. A supplier confirmation is needed, but not enough, for guaranteed entry." | `admin.catalogue.pools.help` | "Places are the race entries, rooms and extras you can sell. You get a warning when they run low." (keep the guaranteed-entry rule as its own short note, since the rule on claims must stay) |
| "Each line links a race distance to the stock pool its entries come from." | `admin.catalogue.packages.entriesHelp` | "Choose which race distances this package sells, and how many places there are for each." |
| "Low-stock level" | `admin.catalogue.pools.threshold` | "Warn me when this many are left" |
| "Confirmed by supplier" | `admin.catalogue.pools.confirmed` | "Supplier has confirmed in writing" |
| "Create new stock: {label}" | `admin.catalogue.pools.createOption` | "Add new places: {label}" |
| Dashboard column "Pool" and "Pools that are low or sold out: {count}." | `admin.dashboard.stock.pool`, `.summary` | "Item" and "Running low or sold out: {count}." |
| "Price version" (page title) | `admin.nav.priceVersion`, `admin.pricing.detail.title` | "Price list" |
| "Price versions for this package. Only one version is in force at a time." | `admin.pricing.versions.intro` | "Price lists for this package. Only one is live at a time. A new list starts as a draft: fill in the prices, check them in the preview, then publish it or schedule it." |
| "In force now" / "Prices in force" | `admin.pricing.versions.nowTitle`, `admin.catalogue.packages.setup.prices.inForce` | "Live now" / "Live prices" |
| "All price versions, scheduling and history" | `admin.catalogue.packages.setup.prices.fullPage` | "Price lists and scheduling" |
| "Preview a quote with the draft (pricing engine)" | `admin.catalogue.packages.setup.prices.previewLink` | "Preview a customer's price with this draft" |
| "Changing prices needs permission to manage price versions." | `admin.catalogue.packages.setup.prices.readOnly` | "You can see prices but not change them. Ask an owner for access." |
| "Step-up" / "Every change needs your authenticator code" | `admin.gateways.intro`, `admin.integrations.intro`, `admin.pricing.intro`; prompt `auth.stepUp.title` | "For safety, we ask for your 6-digit authenticator code before this change." |
| "recorded in the audit log" | `admin.flags.intro`, `admin.common.reason`, `admin.integrations.intro` | "recorded in the change history" |
| "Reason (optional, kept in the audit log)" | `admin.common.reason` | "Reason (optional). Saved in the change history." |
| "Supporter (not racing)" / "Supporters only" | `admin.catalogue.participation.supporter`, `admin.catalogue.audiences.supporters` | "Spectator (not racing)" / "Spectators only" (confirm with the owner which word customers see on the public site, then use that word everywhere) |
| "Occupancy supplement" / "Room occupancy" | `admin.pricing.kinds.occupancy_supplement`, `admin.pricing.form.occupancies` | "Extra charge by room size" / "People in the room" |
| "Price basis drift (in the customer's favour)" | `admin.crm.amendments.drift` | "The price changed since booking, in the customer's favour: {amount}" |
| "Checks against the ledger and the cost items"; "Ledger movements" | `admin.tripResults.results.checksHeading`, `admin.tripResults.export.datasets.ledger` | "Checks against payment records and costs"; "Payment records" |
| "{type}: {min} to {max} in minor units (unverified)" | `admin.gatewaySetup.methods.subLimitsMinor` | "{type}: from {min} to {max} cents (not yet checked)"; better, format as dollars with the same helper used elsewhere |
| "To move the adapter towards verified, a developer runs the sandbox test suite with the variables listed below and opens a reviewed pull request." | `admin.gatewaySetup.*.steps.runSandboxSuite` (6 gateways) | Move to a collapsed "For your developer" section; in the main list say "Live payments stay switched off until your developer has tested this gateway." |
| "Webhook" / "Webhook secret" / "New webhook address" / "Signed webhook events since the details last changed" | `admin.gatewaySetup.webhook.title`, `admin.gateways.action.webhookSecret`, `.webhookUrl`, `admin.gatewaySetup.signed.title` | "Payment notifications" / "Notification password" / "New notification address" / "Notifications received since you last changed the details" (keep the provider's word in brackets once, since the provider's site uses it) |
| "Verified / Experimental / Planned / Missing from the code" | `admin.gateways.adapterStatus.*` | "Tested and ready / Still being tested / Coming later / Not installed" |
| "The gateways installed in the code and your accounts with them." | `admin.gateways.intro` | "Your payment providers and accounts. All accounts are in test mode, so no real money can be taken yet." |
| "Reconciliation" (nav, title) | `admin.nav.reconciliation`, `admin.reconciliation.title` | "Payment check" (subtitle: "Compare our records with the payment provider") |
| "{account}, {date}, run {attempt}: {status}, {count} differences, {checked} items compared" | `admin.reconciliation.row` | "{date} - {account}: {status}. {count} to check ({checked} payments looked at)." |
| "{code}: {entity} {id}" (prints a UUID) | `admin.reconciliation.difference` | "{code}: {entity}" with a link, no ID |
| "Payout that does not add up" etc. | `admin.reconciliation.codes.settlement_*` | Keep the sentences; replace "Settlement" with "Payout" consistently (already done in `entities.Settlement`) |
| "Customer money" columns "Margin not yet earned", "Overpayments to give back", "Owed by customers", "Keep separate" | `admin.customerMoney.notEarned`, `.over`, `.debt`, `.keep` | "Profit not yet earned", "Refunds due to customers", "Customers still owe", "Set aside" |
| "Trip results" | `admin.nav.tripResults` | "Profit by trip" |
| "Key dates" / "Trip lists" | `admin.nav.keydates`, `admin.nav.triplists` | "Deadlines" / "Rooming and passenger lists" (confirm what these screens do; the current names do not say) |
| "Your sessions" (nav for `/admin/account`) | `admin.nav.account` | "My account and sign-ins" |
| "Feature flags" | `admin.nav.flags` | "Website switches" (Advanced) |
| "Integrations" / "API documentation" | `admin.nav.integrations`, `admin.nav.apiDocs` | "Connected tools" / "Developer guide" (Advanced) |
| "Edition ID (optional)" | `admin.suppliers.contracts.editionId` | A drop-down of editions instead of typing an ID |
| "Edition" (page title) | `admin.catalogue.editions.detailTitle` | "Race year" or "{Race} {year}" as the page title; use "year" consistently with the Year field |
| "Pending legal review" style flags, "Date status: provisional / confirmed" | `admin.catalogue.editions.dateStatus` | "Are the dates confirmed?" with Yes / Not yet |
| "Placeholder" notice | `admin.placeholder` | Delete (see H3) |
| "Loading…" with no context | `admin.common.loading` | "Loading bookings…" per page |
| "Something went wrong. Try again." | `admin.common.error` | "That did not work. Check your connection and try again. If it keeps happening, tell your developer." |
| "Someone else changed this. Reload and try again." | `admin.common.conflict` | Good. Add a "Reload" button next to it. |

Where the raw value does leak to the screen (not copy keys): `statusLabel()` (`crm/crm-kit.tsx`), `label()` (`catalogue/kit.tsx`), `maybe()` (`table/shared.ts`) show raw enum or key text when a translation is missing; `admin.gateways.accounts.webhookRejected` prints `{reason}` from the API; `admin.reconciliation.difference` prints an ID. Add a test that every enum value from `@mt/shared` has a key, instead of a silent fallback.

---

## 3. Proposed admin design kit

### What exists today (reuse)
| Existing | Where | Reuse as |
|---|---|---|
| `AdminPage` | `components/admin-page.tsx` | Becomes `PageHeader` plus shell (add `primaryAction`, `breadcrumb`, `status` slots; drop `placeholder`) |
| `Section` (card with `<h2>`, `aria-labelledby`) | `catalogue/kit.tsx` | `SectionCard` (add optional `collapsible`, `badge`, `actions`) |
| `EntityForm` + `FieldDef` | `catalogue/kit.tsx` | `Form` with `FormField` (already handles label, hint, `aria-describedby`, required); add `MoneyField`, `DateField`, `Fieldset` |
| `Status` | `auth/field.tsx` | `FormMessage` (errors) |
| `ActionButton` | `catalogue/kit.tsx` | Keep, but `danger` opens `ConfirmDialog` |
| `ConfirmDialog` | `catalogue/race-media/confirm-dialog.tsx` | Move to the kit as is (native `<dialog>`, focus trap, Escape, focus return are all already right) |
| `useStepUp` | `step-up.tsx` | Render its prompt inside `ConfirmDialog` |
| `SetupChecklist`, `MissingList` | `catalogue/package-setup.tsx` | `Checklist` (generic: items with state, link and progress) |
| `.badge` | `globals.css` | `StatusBadge` (add tones and a shape cue) |
| `DataTable` | `table/data-table.tsx` | Keep as `AdvancedTable`; build `SimpleTable` beside it |
| `.table`, `.table-wrap`, `.card`, `.panel`, `.stack`, `.actions` | `globals.css` | Keep as the CSS base |
| `Button` / `pillClass` and the public tokens | `components/ui/button.tsx`, `ui.css` | Reuse the **tokens and `Button` variants** (primary, dark, outline), not the marketing look (bands, race tiles, lime accent). Import `ui.css` or move the button rules to `globals.css` so the admin and the public site share one button. |
| Brand tokens | `packages/shared/src/brand/brand.config.ts` | Only source of colour. Add `success`/`warning` tones to `contrastPairs` so `StatusBadge` is AA-tested like the rest. |

### The ten components
1. **PageHeader**: breadcrumb, `h1` (record name), status badge, one-line purpose (from copy), and exactly one primary action on the right. Replaces `AdminPage` title/intro and the `' | '` link rows.
2. **SectionCard**: `h2`, optional one-line help, optional `<details>` behaviour with a "Done" badge. Replaces `Section` and the `.panel`/`.card` mix.
3. **FormField**: label, help text (`aria-describedby`), error text, "(optional)" marker; variants text, number, `MoneyField` (A$ prefix, display only), `DateField`, select, checkbox group in a `<fieldset>`.
4. **StatusBadge**: tone (neutral, good, attention, bad) plus label plus icon or shape; one `statusMap` per entity (booking, package sale status, gateway account, quote, complaint, key, staff).
5. **DataTable (simple)**: caption, search box, one filter, sortable headers, 25-row paging with "Showing 1 to 25 of 80", empty state with a next-step button, `table-wrap` for horizontal scroll, row link on the first column. Rows come from the API as now.
6. **Checklist / Progress**: ordered steps with state badge, link and "3 of 7 done"; sticky on desktop. Used for package setup, gateway setup, edition readiness.
7. **SummarySidebar**: sticky right column with the record's key facts and the one primary action. For package (status, readiness, "Open for sale"), booking (total, paid, due), customer.
8. **ConfirmDialog**: names the thing and the consequence; danger variant; optional required reason. Used by every delete or remove, decline, cancel booking, discard draft, publish prices, and the step-up code.
9. **Toast**: one polite live region on the page shell. Replaces per-form "Saved." paragraphs.
10. **EmptyState**: icon-free sentence plus one button ("Add your first hotel").

Rules: all strings via `t()` from `i18n-admin`; colours and fonts only through CSS custom properties from `brandCssVariables()`; no price or total calculated in components (they render what the API returns, as `InlinePrices` and `PricePreview` do today); every component is a server component unless it needs state (`ConfirmDialog`, `Toast`, `DataTable` search/sort, `Checklist` is server). Client JavaScript stays small because `<details>`, `<dialog>` and plain `<form>` do most of the work; the sticky sidebar is CSS only.

### Where it pays off most
1. Package editor (`packages/[id]`) plus `packages/[id]/prices`: Checklist, SummarySidebar, ConfirmDialog, FormField/MoneyField, Toast.
2. Booking detail and Bookings list: PageHeader with status badge, StatusBadge, simple DataTable, ConfirmDialog (decline, cancel).
3. Gateways and `gateways/connect`: SectionCard per account, StatusBadge, Checklist for setup.
4. Customer money and Reconciliation: simple DataTable with "more columns", StatusBadge.
5. Edition, Race, Suppliers detail pages: SectionCard (collapsible), ConfirmDialog for every remove.
6. Settings and Dashboard: PageHeader, EmptyState, count tiles.
7. Sidebar: grouped nav (a `NavGroup` is a small extension of `NavLinks`).

---

## 4. Progressive disclosure candidates

| # | Where | Collapse under "Advanced" | Default | Why |
|---|---|---|---|---|
| 1 | Sidebar (`lib/routes.ts`) | Feature flags, Integrations, API documentation, Roles, Automations, Templates, Key dates, Trip lists, Cancellation policies, Custom fields, Languages | Closed; Today/Catalogue/Money/People groups open | These are set once or rarely; an owner should see about 12 links, not 31. |
| 2 | Package editor Step 1 (`package-detail.tsx`) | Web address ending (slug), "Most extra nights before/after", "Confirm automatically when the deposit is paid", Includes/Excludes (keep visible), custom fields | Slug auto-generated from the name and shown as a read-only preview; extra nights default 0; auto-confirm off | Slug is a developer concept; the other fields rarely change. Keeps Step 1 to name, dates and travellers. |
| 3 | Package editor, "Copy this package" and "Delete" | Whole cards | Moved to an "Other actions" disclosure at the bottom | They appear before Step 1 today and are used once per package at most. |
| 4 | Package editor Step 5 (`PricesStep`) | "Prices in force", draft label, "Preview a quote", "All price versions, scheduling and history", the "In force / In the draft" hint under every input | Show one price table and one Save; hints only after a value differs | Versions and drafts are a system concept. Day to day the operator wants "price per person, per room size". |
| 5 | Package Step 3 (room add form) | Room type, min and max occupancy, stock choice and "capacity of the new stock" (`StockChoice`, `pool-form.tsx`) | Defaults: type Double, occupancy 1 to 2, stock "create new" with capacity asked only then | The add-room form has 5 to 6 fields and a nested stock choice for a decision most people would take the default on. |
| 6 | Edition "Stock" card (`edition-detail.tsx`) | Low-stock level, "Confirmed by supplier" with note, kind change, delete | Table with Label, Capacity, Left; "Edit" opens the rest | The pool form has 6 fields. Warnings matter, but the threshold can default to 10% of capacity. |
| 7 | Package Step 6 deposit (`DepositSection`) | The three-way mode (per person / per booking / percent) and two conditional inputs | A single choice "No deposit / A fixed amount per person / A percentage" and show only the matching input | Today all 3 fields are visible at once and two are irrelevant. |
| 8 | Package "Instant booking" (`instant-booking-section.tsx`) and "Confirm automatically…" | Whole section | Off, collapsed | Rarely used; changes how customers pay, so it deserves a deliberate "Show". |
| 9 | Race detail (`race-detail.tsx`) | Claims (accreditation) per kind with evidence notes, Story, Extras, Media (4 big sections), distances editing | Collapsed with a "Done" or "To do" badge; Status and Details open | 8 cards on one page. Claims must stay controlled (the rule says no claim without the flag), but they are an "advanced" settings area. |
| 10 | Gateways page | "Available gateways" catalogue (6 columns), "Add an account" form (duplicate of `/connect`), Warnings detail, webhook details | Only "Your accounts" cards plus one "Add a payment provider" button leading to `/connect` | Two ways to add an account today; the catalogue is developer information. |
| 11 | Gateway wizard (`connect-wizard.tsx`) | "Steps at {provider}" guide text, the sandbox-suite step, required events list, "Why this account can't take real payments yet" | One short "What you still need to do" list open; the rest under "For your developer" | 258 copy strings in `gatewaySetup`; most are provider instructions or developer notes. |
| 12 | Customer money | 8 of the 12 columns (`owed`, `notEarned`, `over`, `debt`, `ownMoney`, `fees`, `bookings`, plus `earned`) | Show Trip, Paid by customers, Set aside, Profit earned | A 12-column table cannot be read. Everything else is one click away under "Show all columns". |
| 13 | Reconciliation | Rows with 0 differences, and the entity IDs | Only runs needing attention are open; the rest collapsed under "Earlier runs" | Most days everything matches. |
| 14 | Booking detail | Cancellation, Payment links, Transfers, Refunds, Receipts, Amendments | Closed with a count or badge ("2 refunds"); Summary, Actions and Notes open | 8 to 10 cards; most bookings only need approve or decline. |
| 15 | Bookings and Customers lists | CSV, filters, saved views, bulk actions, tags (DataTable) | Hidden unless the operator turns on "More tools" | Already `<details>` in `DataTable` but still four collapsed bars above the table. |
| 16 | Pricing rules page (`/admin/pricing`) | Rule kinds, conditions, promo-code settings | A short list of templates ("Early bird discount", "Promo code") that fill the form | Rule kinds such as `occupancy_supplement` are internal terms. |

---

## 5. Notes per reviewed screen

Counts are read from the source; "buttons" means visible buttons competing on first load for a typical record.

| Screen (file) | Cards / sections | Fields (approx.) | Primary action | Buttons | Table(s) | Notes |
|---|---|---|---|---|---|---|
| Dashboard (`dashboard/dashboard-panel.tsx`) | up to 5 cards | 0 | None needed (links to bookings and tasks) | 0 | 5 small tables (2 to 4 columns). No search or sort. Empty = summary sentence only. | Best page. Badges for Overdue/Low/Sold out. Counts are sentences, not numbers. |
| Package editor (`packages/[id]`) | 11 cards | 45+ | None; "Open for sale" is the last one | 12+ Save, plus Remove links, plus Add buttons | None (lists) | See H2, M4, M10. h1 "Package" then h2 name. |
| Prices list (`packages/[id]/prices`, `pricing/versions-panel.tsx`) | 3 | 1 (name) plus a checkbox | "Add draft" | 1 plus a row action per version | 1 (5 columns: Name, Status, Starts, Ends, Actions); no search | "Price version" wording; status is text. |
| Price version (`prices/[versionId]`, `version-detail.tsx`, `rate-editor.tsx`, `publish-panel.tsx`) | about 7 (rooms, travellers, extras tables, completeness, publish, withdraw or discard) | 1 input per cell (rooms x occupancies x 2, travellers, extras) | "Save prices" and "Publish" | 3 to 5 | 3 input tables with a Status column | Discard and Withdraw are `btn` with confirmation text only in the help. |
| Edition (`editions/[id]`, `edition-detail.tsx`) | 6 (Status, Dates, Itinerary, Stock, Packages, CSV) | Dates 4; pool form 6 per pool; package add form | None | 10+ | Stock table (6 columns); packages table | "Stock" and "pool" terms. Edit and delete per pool inside `<details>`; delete has no confirmation. |
| Race (`races/[id]`, `race-detail.tsx`) | 8+ (Status, Details, Distances, Claims, Story, Extras, Media, Editions) | 30+ | None | 15+ | Distances (4 columns), Editions (3 columns) | Claims section is controlled by the accreditation rule: keep it, but collapse. |
| Races list (`races-panel.tsx`) | 2 | Search, filters, add form | "Add race" | few | 6 columns including "Slug" | Has paging and search. |
| Bookings list (`crm/inbox.tsx`) | 1 | Search 1 | Search | tabs per status (count each), Prev/Next | 5 columns, plain-text status, no `table-wrap` | See M1, M2, L4, L5. |
| Booking detail (`crm/inbox.tsx` + crm panels) | 8 to 10 | Reason, plus forms inside each panel | Approve | Approve, Decline, plus per-panel buttons | Amendments, refunds, transfers | See M8. |
| Customers list and detail (`crm/customers.tsx`) | list 2; detail 6 plus Privacy panel | Add form 5 fields; contact form 5 | None | 6+ | Customers (4 columns) | "Country" is a free-text 2-letter code (`maxLength: 2`, hint `countryHint`): use a drop-down. Erase uses a confirmation checkbox (good). |
| Customer money (`customer-money-panel.tsx`) | 1 card with 3 sub-lists | 0 | None | 0 | 12 columns | See M6. Money values are all from the API. |
| Reconciliation (`reconciliation-panel.tsx`) | 1 | 0 | "Run now for {account}" (one per account) | 1+ per account, plus Show/Hide per row | none (paragraph list) | See M7. |
| Gateways (`gateways-panel.tsx`) | 5 (Warnings, Confirm, Accounts, Add, Catalogue) | Add 2; edit credentials per adapter | Add account | 5 link-buttons per account row | Accounts 7 columns; Catalogue 6 columns | See M6, section 4 item 10. Confirmation for "Customers would lose a way to pay" is good (`admin.gateways.confirm.*`), but it is another inline card. |
| Gateway connect (`gateways/connect`, `connect-wizard.tsx`) | about 6 (account, webhook, connection test, events, methods, create) | credentials vary by provider | "Test connection" then "Activate" | 4+ | Events and methods tables | Honest, careful copy, but written for a developer. |
| Settings (`settings/page.tsx`) | 2 (links only) | 0 | None | 0 | none | See H3. |

### What is already good (keep)
- Every input has a visible label, `aria-describedby` help, and errors use `role="alert"`; success uses `role="status"` (`auth/field.tsx`, `EntityForm`).
- Visible focus ring (`:focus-visible`, 3px, brand focus colour), skip link, `<main id="main">`, landmark `nav` with a label, `aria-sort` on sortable headers, `scope` on table headers, captions on tables.
- Brand colour pairs are tested for AA; targets are 44px for `.btn` and 32px for `.link-button`.
- Stale-data handling in price forms (`reconcilePriceForm`) and the optimistic-version "Someone else changed this" message are careful.
- The package setup checklist, the dashboard cards and the gateway "customers would lose a way to pay" confirmation are the right patterns; they just need to be made consistent and reused.
- Rules are respected in the code read: copy goes through `t()`, money is displayed from API values (`formatMinor`, `formatMoney`), and the only calculation is string parsing of what the operator types.

### Suggested order of work (smallest effort for the most relief)
1. H3 (remove placeholder, fix intro) and H5 (search links): about an hour each.
2. H1 (confirm dialog on every danger action, real danger style): one shared change in `ActionButton` plus CSS.
3. H4 (grouped, collapsible, sticky nav) and M5 (sentence-case headings): CSS and `routes.ts`.
4. StatusBadge and Toast (M2, M3): small shared components, then swap in table by table.
5. Package editor restructure (H2) with Checklist and SummarySidebar; then Booking detail (M8), Gateways (M6) and Customer money.

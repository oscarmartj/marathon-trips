# Tabiso Run admin panel: usability audit B (task flows, measured end to end)

**The app ran.** Everything below was measured on the running application, not taken from reading the code. I used the production build of `main` (`next start` on :3019, API `node dist/main.js` on :4019) on a fresh PostgreSQL database (`mt_audit19b`: migrations 0001 to 0051 applied with `psql -f`, then `pnpm db:seed`). I signed in as the seeded demo owner (password + TOTP). Headless Chrome drove every step through a Playwright script at 1440x900. Each screen is saved as a full-page screenshot, so some are taller than 900 px. Next to each screenshot is a text dump of the screen's wording and its fields, marked required or optional: `/home/claude/audit-19/text/<same name>.txt`. Scripts: `/home/claude/audit-19/scripts/` (`f1.mjs` … `f7.mjs`, `lib.mjs`). Raw action log: `scripts/log.jsonl`. Exploratory runs from before the clean run: `/home/claude/audit-19/dev-runs/`.

No product code was changed. No branch, commit or push was made. Two pieces of setup stood in for things a customer would do, not the owner: a customer request and a simulator card payment, both made on the public site (`S0-*`, `S1-*` screenshots). They use the repo's own `scripts/e2e-customer.ts` sign-in helper, run with `APP_ENV=test`.

How the counts are made: a **click** is any press of a link, button, tab, checkbox or select, including sidebar navigation. **Fields** are the inputs the owner had to type or choose. **Screens** are distinct admin URLs. Each count is for the path a first-time owner takes, with the mistakes I made on purpose as a newcomer: an empty name, a missing capacity, a transfer without an ID.

---

## Per-flow summary

| Flow | Result | Distinct admin screens | Clicks | Fields typed or chosen | Screenshots |
|---|---|---|---|---|---|
| F1 New race on sale from zero | Done, but the public page lags (404 for up to about 1 min after each publish) | 5 (+2 public) | 36 | 28 (16 marked `*`, 8 more required in practice but not marked, 4 optional) | F1-01 … F1-36 |
| F2 Change a price on an open package | Done | 2 (route A); 4 if the owner takes the "Prices" link | 4 (A) / 7 (A+B) | 1 (A) / 2 | F2-01 … F2-09 |
| F3 Handle an incoming booking | Approve: done. **Recording a bank transfer: impossible from the panel.** Card payment: only after publishing a "terms" page in Content | 2 + 1 (Content) + 2 | 5 + 6 + 6 = 17 | 2 + 4 + 2 = 8 | F3-*, F3b-*, F3c-* |
| F4 Find a customer and everything about them | Done through Customers. **"Search all records" finds nothing**; search ignores names typed without the accent | 3 | 7 | 4 | F4-01 … F4-05 |
| F5 Connect/check a gateway (simulator) | Simulator: done, active in test mode. **Bank transfer account cannot be activated** (no panel screen to enter bank details) | 4 | 12 | 2 (+1 code and 1 click when the sign-in is older than about 10 min) | F5-01 … F5-11 |
| F6 Website content for a race | Story, itinerary and photo: done, on 2 screens. **Race guide: broken** (error on load, empty race list) | 4 | 23 | 13 | F6-01 … F6-11 |
| F7 Daily "what needs my attention" | Dashboard shows 4 kinds of item. Checking everything else took 13 more clicks across 11 pages. 3 of them answer "Something went wrong. Try again." | 13 | 13 | 0 | F7-01 … F7-14 |

The frame: the sidebar has **31 links in one flat list** (`apps/web/src/lib/routes.ts`, rendered by `apps/web/src/components/admin-page.tsx`). That makes every admin page at least 1,624 px tall (1.8 screens). On every page, "Search all records" and "Sign out" sit below the fold at 1440x900 (F7-01-dashboard-viewport.png).

---

## F1. Put a new race on sale from zero

**Path taken:** Dashboard → Races → *Add a race* (at the bottom of the list page) → race page: add distance, add extra → editions table "2027" → edition page: *Add a package* → package page: steps 1–7 → leave to **Hotels** to create the hotel → back to the package (typed address; there is no link back) → finish steps → package "Open for booking" → public site: 404 → back to the edition → back to the race → **Publish** race → public site: still 404 → edition → **Announce** → public site: package visible after about 65 s.

| Step | Screen | Screenshot | Fields on screen (required) | Page height |
|---|---|---|---|---|
| Races list + Add race | /admin/races | F1-01, F1-02 | 20 (6) | 4,299 px (4.8 screens) |
| Race page (distance, extra, status, editions) | /admin/races/:id | F1-03 … F1-07, F1-30 | 40–45 (11–12) | 7,980 px (8.9 screens) |
| Edition page | /admin/editions/:id | F1-08, F1-29, F1-33 | 17–27 (7–11) | 4,020 px |
| Package page (steps 1–7) | /admin/packages/:id | F1-10 … F1-26 | 30–45 (18–22) | 6,704–9,240 px (up to 10.3 screens) |
| Hotels | /admin/hotels | F1-14, F1-15 | 24–30 (16–20) (every existing hotel is an open edit form) | 1,624 px |

**Fields typed or chosen (28):**
- Race: name\*, city\*, race date, "Date confirmed", summary\*.
- Distance: name\*.
- Extra: name\*, description.
- Package: name\*, check-in\*, check-out\*, balance due date\*.
- "Who can book": 2 ticks.
- Entry stock: capacity\*.
- Hotel: name\*, address\*, city\*, stars.
- Hotel picked on the package\*.
- Room: name\*, stock capacity\*.
- Prices: entry, room for 1, room for 2, extra.
- Deposit: type and amount.

**8 of these are required to go on sale but carry no `*`:** the two "Who can book" ticks, the four prices and the two deposit fields. The `*` marks only what a single form needs to save, not what the package needs to go on sale.

**Concepts the owner must already understand (wording as on screen):**
- **Race vs edition vs package**: "Edit the dates, stock and packages of one edition."
- "Web address (slug)"; "Usual month".
- "Date status": "Date not confirmed" / "Date confirmed".
- Edition status buttons: "Announce", "Mark as active", "Mark as completed", "Call off". Nothing says which one shows the package on the website (it is "Announce").
- **Stock pool**, "Entry stock", "Create new stock: Marathon entries", "Capacity of the new stock", "Low-stock level", "Confirmed by the supplier".
- "Entry option": "Each line links a race distance to the stock pool its entries come from."
- **Participation type** under "Who can book": "Runner, race entry included", "Runner, travel only (has own entry)", "Supporter (not racing)".
- **Occupancy**: "Room type: Double", "Fewest people", "Most people", "Price per person, 1 in the room (AUD)", "Price per person, 2 in the room (AUD)".
- **Price version / draft / in force**: "They are saved in a draft of the price list; the website keeps the prices in force until you publish the draft below." Also "Prices from package setup".
- "Prices per traveller: Charged per person on top of the room price."
- "Most extra nights before / after".
- "Confirm automatically when the deposit is paid"; "Instant booking".
- Sale statuses: "Show as coming soon", "Switch to waitlist", "Mark as sold out", "Close".
- **Claims**: "Official partner", "Accredited agent", "Guaranteed entry", "Other claim", each with "Evidence" and "Save claim". This section sits between Distances and the Race story on the race page.
- Extra "Charged: per person", "Available to: Everyone", "Add to catalogue".

**Where order matters but the UI does not say so:**
- A distance must exist on the race before step 2 can add an entry. The package page does not say where distances come from.
- A hotel must exist on the Hotels page before step 3. The step says "Choose from the hotels already created. Manage hotels" (F1-10).
- The extra must exist on the race before step 4 can offer it: "Create a new extra in the race (opens in a new tab) Refresh the list".
- **Going live needs three status changes on three screens, and the package page names only one of them.** The package checklist ("Before you can open this package for booking: Set the deposit (step 6). Publish prices for this package (step 5). Choose who can book this package (step 1). Add a hotel with at least one room (step 3).", F1-10) never mentions that the **race** must be published and the **edition** announced. After opening, the package page states **"Open for booking: the package is shown on the website and travellers can book it."** (F1-26). The public race page was a 404 at that moment (F1-28-public-race-page-before-publish.png). It was still a 404 right after publishing the race (F1-32), because the edition was a draft. The package appeared only after "Announce" plus about 65 s (F1-34 vs F1-35).
- After "Announce", the edition page still says: "Current status: Announced. A draft edition is hidden from the website." (F1-33, text F1-33-edition-announced.txt). The help text never changes with the status (`apps/web/messages/en-AU.admin.json` key `statusHelp`, `edition-detail.tsx:65`).

**Leaving the screen to create something elsewhere:**
- Hotels (F1-14, F1-15): there is no link back to the package.
- The extra, if not made first: it opens a new tab, and you then press "Refresh the list".
- Race and edition status: from the package you go back up twice, then down again (F1-29, F1-30, F1-33).

**Errors met:**
- Empty distance name: only the browser's "Please fill out this field." (F1-04). Kind "Marathon" and "42195" were already filled in, so the name could default to "Marathon".
- Missing stock capacity: "Please fill out this field." (F1-12). Nothing suggests a number.
- Public site: "PAGE NOT FOUND. That page has moved or never existed." (F1-28, F1-32). Nothing in the panel warns about this.

**Missing defaults:**
- The distance name is not taken from its kind.
- No stock capacity is suggested.
- No deposit is suggested.
- The supporter price does have a good default: "Suggested: supporters usually pay nothing extra. Nothing is saved until you confirm."
- The hotel selector preselects the first hotel of any city ("Demo Harbourview Hotel (Sampletown)") when the race city has none.

**Missing or misleading confirmation:**
- "Open for booking: the package is shown on the website…" is shown while the race is a draft.
- After the hotel is added, step 3 still says "No hotel is set up in Sunshine Coast yet, so every hotel is shown." (F1-16; key `hotelsNoneInRaceCity`).
- The publish box says "You will be asked for a fresh authenticator code." (F1-23). No code was asked: the owner's sign-in code covers the session (#129).

**Other confusion:**
- The Races list page puts "Featured on the home page", "Collections" and an expanded "Add a collection" form (5 fields) **above** the race list. "Add a race" is at the very bottom, after the list (F1-01).
- The Hotels page's "Country \*" is a free text box holding "AU" with the hint "Choose from the list. The time zone list follows the country." There is no list and no time zone on that form (`apps/web/src/components/admin/catalogue/hotels-panel.tsx:25` reuses the race hint).
- On the package page a "Duplicate package" form (6 fields) sits **between** the checklist and Step 1 (F1-10).
- Room price forms get dashed-outline "Save price for Mooloolaba Beach Resort: Twin ocean view" buttons, which look secondary, next to solid "Save changes" buttons.

---

## F2. Change a price on a package that is already on sale

**Route A (package page):** sidebar Packages → package row → scroll to the room → type 850 → "Save price…" → scroll down past Step 4 to "Publish these prices" → "Publish prices now". 4 clicks, 1 field, 2 screens (F2-01 … F2-07).

**Route B (the "Prices" link at the top of the package):** "Price versions for this package. Only one version is in force at a time. A new version starts as a draft…" (F2-08). Name\* plus *Add draft*. +3 clicks, +1 field, +2 screens.

**Findings:**
- **Saving is not changing.** After "Save price" a yellow box says "Price saved in the draft." (F2-05). The public site still showed "From $1,110.00 per person", which is correct but invisible to the owner. To make the change real, the owner must find the separate "Publish these prices" box further down the page, below the extras (F2-06). Above it, the setup checklist still reads **"Step 5: Prices: Done"** and "Step 7: Publish: Done" (text F2-05). Nothing at the top says there are unpublished price changes.
- **The draft has the same name as the version in force:** "Prices in force: “Prices from package setup”." and "Prices are saved in the draft “Prices from package setup”." (F2-06).
- **Route B starts a blank price list by default.** "Start from the prices now in force (Prices from package setup)" is **unticked** by default (`apps/web/src/components/admin/pricing/versions-panel.tsx:22`, `useState(false)`). The new draft opens with "5 prices are missing from the saved version. It cannot be published until they are set." and every row "Needed to publish" (F2-09). For "change one price" this default is wrong.
- Two links on the package page are called "Prices": the page link at the top and the "Prices" step anchor in the checklist.
- Jargon: "price version", "draft", "in force", "Start at a set time", "Reason (optional, kept in the audit log)", "Preview a quote with the draft (pricing engine)", "Rules and promo codes for this package".
- The "Pricing rules" page in the sidebar shows both the "Add a rule" and "Add a promo code" forms fully expanded: **52 fields on one screen** (`/admin/pricing`). That includes condition boxes such as "At least this many days before check-in", "Room occupancy 1–4 in the room", "Priority (0 to 1000)" and "Can be combined with other rules".

---

## F3. Handle an incoming booking

**Part A, from the dashboard (F3-01 … F3-06):** 5 clicks, 2 fields, 2 screens.
- The request appears under "NEW BOOKING REQUESTS: Requests waiting for an answer: 1." Its reference is a link.
- The booking page shows: Status, Customer, Dates, Total "$1,670.00", Deposit "$400.00, with the balance due by 30 June 2027", "Places held until", "Travellers: 1 in 1 room(s)" (F3-02).
- **It does not show what was booked:** no package, room type, extras, price breakdown, traveller names or kind of traveller. Yet the page intro reads "What was asked, what was priced, and what happens next."
- "Approve request" → "Request approved. The customer has been emailed." (F3-03). This is good.
- The booking page is 4,000–4,500 px tall. Directly after the decision box comes a **Cancel** section with "Rule applied", "Days before departure", "Held now", "Policy penalty", "Kept", "Never charged" and "May be refunded". That is 7 money terms, shown even on a fresh request.
- **Recording a bank transfer.** Without a transaction ID: "Enter the bank statement transaction ID. A booking reference such as MT-ABC123 is not accepted." (F3-05). Good, it says how to fix it. With an ID: **"No account is set up to receive bank transfers yet."** (F3-06). It does not say where to set one up. Following it to Payment gateways (F5) ends in a dead end: there is **no panel screen to enter bank details or a PayID**. The API route `PUT /admin/payments/methods/:method` (`apps/api/src/modules/payments/controllers.ts:161`) has no caller in `apps/web/src`. So the "Bank transfer (manual)" account's connection test fails: "No bank transfer method is switched on with valid details". Activation then fails: "Run a connection test that passes with the current details first. The account was not activated." (F5-10). **An owner cannot record a bank transfer from the panel.**

**Part B, why the customer could not pay by card (F3b-01 … F3b-03):** 6 clicks, 4 fields, 1 screen.
- With the simulator active, the customer's checkout said: "The booking terms are not available right now, so we cannot take a payment." (`dev-runs/screens/S1-customer-checkout.png`).
- Nothing in the panel says so: not the dashboard, the booking or the gateways page.
- The fix is to create a Content → Pages page whose "Address" is **exactly `terms`**, type Legal, and publish it. The screen gives no hint of this ("Lower case letters, numbers and hyphens, such as about-us."). The page list also shows the creation date in UTC ("16 Dec 2026"), while Brisbane was already on 17 Dec.

**Part C, checking the payment after the simulator card payment (F3c-01 … F3c-04):** 6 clicks, 2 fields, 3 screens.
- Bookings search "Fernandez" (no accent) → "No bookings match." (F3c-02).
- Searching the **exact reference** "MT-CMCVKD" also gave "No bookings match." (F3c-03). The list was still on the "Requested" tab, and the booking had moved to "Confirmed" on its own. I had to press "All".
- On the booking (F3c-04), the payment shows only as "Held now $400.00", inside the **Cancel** section. Other traces are "Credit or debit card: $0.00 can be refunded." and "Receipt MT-T-1, $400.00 … Download MT-T-1 (PDF)". There is **no "Paid $400 / Balance $1,270 due 30 June 2027"** line.
- **Documents:** only the payment receipt PDF exists. There are no invoice, itinerary or travel documents to send or view.

**Jargon:** "Places held until", "Rule applied", "Held now", "Policy penalty", "Kept", "Never charged", "May be refunded", "single-use link to pay the next item of this booking's plan", "Bank statement transaction ID", "credit pending", "overpayment", "dispute".

---

## F4. Find a customer and everything about them

7 clicks, 4 fields, 3 screens (F4-01 … F4-05).

- **"Search all records"** (sidebar, below the fold): "Fernandez" → "No records found."; **"Mia" → "No records found."** (F4-01, F4-02).
  - The global index has a search document only for Tasks. `searchDocument` is defined only in `apps/api/src/platform/common/tasks/task.table.ts:44`, and the web map holds only `{ Task: '/admin/tasks' }` (`apps/web/src/components/admin/global-search.tsx:17`).
  - The label promises all records and delivers tasks only.
- Customers page: "Fernandez" → "No customers match." (F4-03), while the customer is "Mia Fernández". "Mia" finds her (F4-04).
  - Search is case-insensitive but not accent-insensitive (`apps/api/src/modules/bookings/admin.service.ts:16`, Prisma `contains … insensitive`).
  - That matters for an owner selling to Spanish-speaking runners.
- The customer record (F4-05) is good on one page: contact, bookings ("MT-… Race weekend, 3 nights, Approved, $1,670.00"), quotes, prepare a quote, emails, alerts, notes, privacy and erase.
- But the **EMAILS** list shows ", queued, 17 Dec 2026, 12:49 am" twice. The subject is empty and the state is a bare "queued", with no explanation of whether the mail ever left.
- Customer "Country of residence \*" is a two-letter text box ("Two-letter code, for example AU."), unlike the country picker on races.

---

## F5. Connect or check a payment gateway (simulator only)

12 clicks, 2 fields, 4 screens (F5-01 … F5-11). No real keys were used. Real-money mode does not exist, as the panel says.

**Simulator:**
- Path: Payment gateways ("WARNINGS: Customers in AU have no way to pay at the moment.", F5-01) → "Set up a gateway step by step" → table of 8 gateways → "Set up Payment simulator (test only)" → Account name → "Add test account".
- When the sign-in is older than about 10 minutes, a "CONFIRM IT'S YOU: This action needs a fresh code from your authenticator app." box appears (`dev-runs/screens/F5-04-stepup-add-account.png`). On a fresh sign-in it does not.
- Result: "Test account added. Connection test: Passed." → "Activate in test mode" → Active (F5-04 … F5-07). Clear, and the warning disappears.
- **Contradictions for a non-developer:**
  - The simulator page says "Nothing to do at a provider: this gateway is set up entirely in this panel". It then shows "Webhook address of Test cards: Copy it now and register it with the provider: it will not be shown again."
  - The steps say "Signed webhook event received: Waiting. Next step. No signed event has arrived since the details last changed. **Send a test event from the provider.**" The simulator has no provider and the panel has no button for that.
  - The long list "WHY THIS ACCOUNT CAN'T TAKE REAL PAYMENTS YET" has 6 bullets ("The adapter is not verified against the provider's real sandbox.", "Nothing yet ties this account to its identity at the provider.", …). Then "SANDBOX TEST VARIABLES" follows. Both are developer material on the owner's setup screen.

**Bank transfer (manual):**
- "STEPS AT BANK TRANSFER (MANUAL): Do these on the provider's website. … Enter your bank details and PayID under payment methods. Nothing is set up at a provider." (F5-08).
- The "Payment methods" table shows "Switch: Not set up" with **no control to set it up**.
- Activation fails (F5-10), as described in F3.

**Jargon:** webhook, adapter, "Experimental", verified, sandbox, connection test, "Signed webhook event", routing rules, "Backup for", "Priority (0 to 1000)", "Who would take this payment?", test mode.

---

## F6. Edit website content for a race

23 clicks, 13 fields, 4 screens (F6-01 … F6-11).

- **Where is it?** A first-time owner opens **Content** ("Write and publish pages, race guides…") → **Race guides** (F6-02).
  - The page loads with the error **"Some details are not valid. Check the fields and try again."**
  - The "Race \*" picker holds only "Choose a race", so **no race guide can be created**.
  - Cause: `apps/web/src/components/admin/content/content-manager.tsx:118` asks for `/admin/catalogue/races?pageSize=100`, and the API caps `pageSize` at 50 (`packages/shared/src/schemas/catalogue.ts:436`). The API answers 422.
  - Result: the public race page shows the generic "Entry options differ by package…" text instead of a guide.
- **Story** lives on the race page: accent colour, "Challenge figures", "Know before you go" (F6-03, F6-04).
  - The claim guard works and explains the fix: "These texts cannot claim a partnership, accreditation or guaranteed entry that this race does not have switched on. Remove words such as official, accredited and guaranteed." It does not say which point is at fault.
  - Save: "Saved. The race page shows the change within a minute."
- **Photo** (a placeholder PNG made locally): upload, then fill "Text description (alt text) \*", "Licence \*", "I confirm we have the right to publish…" and "Save details" before "Use as main image" becomes available. The race page is now **12.4 screens tall** (11,133 px, F6-06).
  - Pressing "Use as main image" right after saving the story gave **"Someone else changed this. The page has been reloaded with their changes: check them and try again."** (F6-07). I was the only person signed in.
  - The story save had bumped the race's version, and the media section still sent the old one (409 on `PUT /admin/catalogue/races/:id/main-image`). Pressing it again worked (F6-08). This happened in both runs.
- **Itinerary** lives on the **edition** page, a different screen: "Label days by: Dates/Day number", "Add a day", Date, Title, "Race day" (F6-09).
- Public page: story visible at once. Itinerary and main image appeared after about 65 s (F6-10, F6-11).
- Race content is therefore spread over **three screens**: race page (story, images), edition page (itinerary) and Content → Race guides (course, climate, entry, travel tips). The race page offers no link to the guide, and the guide offers none back.

---

## F7. Daily check: "what needs my attention today?"

- **Dashboard** (F7-01, F7-02): "What needs attention today. Each section shows only what your role can see." Sections:
  - NEW BOOKING REQUESTS
  - PAYMENTS TO COLLECT ("Overdue: 0. Falling due in the next 14 days: 1.", with a row and link per booking)
  - TASKS DUE
  - PLACES LEFT (stock pools, "Low" badge)
  - ALERT SUBSCRIBERS BY RACE
- Items link through and the page is short (1.8 screens). Good.
- **Not on the dashboard** (13 more clicks, 11 pages):
  - Quotes; Complaints (whose own page shows 5 counters); Waiting list; Supplier payments ("Overdue / Due today / Next 7 days"); Customer money; Reconciliation.
  - The gateway warning "Customers in AU have no way to pay at the moment."
  - The missing booking terms.
  - Packages open on a draft race or edition; unpublished price drafts.
  - Emails stuck "queued".
- **Key dates, Automations and Reports** each answer **"Something went wrong. Try again."** (F7-08, F7-13, F7-14). Their modules are switched off in Feature flags ("module.keydates … Off", "module.automations … Off", "module.reports … Off"), so the API answers 404, but the sidebar still offers them (`apps/api/src/modules/keydates/controller.ts:14` `@RequiresModule`).
- Times on the dashboard ("19 Dec 2026, 12:35 am") and elsewhere ("17/12/2026, 12:51:01 am" on gateways; "Brisbane: 17 Dec 2026." on supplier payments) use three different formats.

---

## (a) The 12 worst friction points, ranked

| # | Severity | Friction | Evidence | Redesign |
|---|---|---|---|---|
| 1 | **Critical** | **A bank transfer cannot be recorded from the panel.** "No account is set up to receive bank transfers yet." The gateway's own steps say "Enter your bank details and PayID under payment methods", but no such screen exists, so the manual account can never pass its test or be activated. | F3-06-transfer-step.png, F5-08-bank-setup.png, F5-10-bank-active.png; `apps/api/src/modules/payments/controllers.ts:161` (no web caller); `apps/web/src/components/admin/gateway-wizard/wizard-parts.tsx:137` (table without a control) | Add a "Bank details" form to the Bank transfer (manual) setup page (BSB, account, PayID type/value) that calls the existing `PUT /admin/payments/methods/:method`, then re-runs the connection test. The booking's error should link straight to it: "Set up bank transfers →". |
| 2 | **Critical** | **Going on sale needs hidden steps on 4 screens; the package claims it is live when it is not.** "Open for booking: the package is shown on the website…" while the race is a draft and the edition unannounced. The public page 404s. Card payment also silently needs a Content page at address `terms` plus an active gateway. | F1-26-step7-open.png, F1-28, F1-32, F1-33, F1-35; `dev-runs/screens/S1-customer-checkout.png`; `apps/api/src/modules/catalogue/readiness.ts` (checks only deposit, prices, participation, entries, rooms) | One **go-live checklist** (see b) that includes race published, edition announced, terms published and a way to pay. The "Open for booking" text should say what visitors can actually see ("Hidden: the race is still a draft. Publish race →"). |
| 3 | **High** | **Prices: "saved" is not "live", and drafts are blank by default.** "Price saved in the draft." The publish box is further down; the checklist keeps saying "Step 5: Prices: Done". The draft has the same name as the version in force. "Add draft" leaves "Start from the prices now in force" unticked, giving a draft with "5 prices are missing". | F2-05, F2-06, F2-09; `apps/web/src/components/admin/pricing/versions-panel.tsx:22`; `apps/web/src/components/admin/catalogue/package-setup.tsx` (PricesStep) | A sticky bar on the package page whenever a draft differs: "You have 1 unpublished price change: Publish now / Discard". Show the checklist state "Prices: changes not published". Tick "Start from the prices now in force" by default. Name auto-drafts "Changes of 17 Dec 2026". |
| 4 | **High** | **Extras are made in one place and priced in another** (the owner's own complaint). The race "Add an extra or experience" form has no price. The package says "Prices are set in the package's prices. The extras themselves are managed in the race." and "Create a new extra in the race (opens in a new tab) Refresh the list". | F1-06, F1-07, F1-21; `race-extras-section.tsx`, `package-extras-section.tsx` | In package step 4, an inline "New extra" (name, kind, price) that calls `POST races/:id/extras`, then `POST packages/:id/extras`, then saves the price in the draft. On the race page, show each extra's price per package ("A$129 in Race weekend"). |
| 5 | **High** | **Hotels must be created on another screen**, with no way back. Country is free text with a wrong hint ("Choose from the list. The time zone list follows the country."). The stale "No hotel is set up in Sunshine Coast yet" stays after one is added. Every existing hotel is an always-open edit form (24 fields with 3 hotels). | F1-14, F1-15, F1-16; `hotels-panel.tsx:25`; message key `hotelsNoneInRaceCity` | Inline "New hotel in Sunshine Coast" inside step 3 (name, address; city and country from the race) that calls `POST /admin/catalogue/hotels`, then `POST packages/:id/hotels`. Hotels list as a read-only table with "Edit". |
| 6 | **High** | **The booking page does not answer who/what/how much is owed.** No package, room, extras, breakdown or traveller names. Payment shows only as "Held now $400.00" inside the **Cancel** box. There is no "paid / balance" line. The only document is the receipt. | F3-02, F3c-04; `apps/web/src/components/admin/crm/inbox.tsx` (BookingDetail) | A summary card at the top: trip, room × occupancy, travellers by name and kind, extras, the API's price breakdown (from the booking snapshot), "Paid A$400 · Balance A$1,270 due 30 Jun 2027", next action. Collapse Cancel, Refunds and Changes into "More actions". |
| 7 | **High** | **Search fails a solo owner.** "Search all records" indexes Tasks only ("Mia" → "No records found.") and sits below the fold. Customer and booking search is accent-sensitive ("Fernandez" → nothing). Searching an exact reference finds nothing while the list sits on the "Requested" tab. | F4-01, F4-02, F4-03, F3c-02, F3c-03; `apps/api/src/platform/common/tasks/task.table.ts:44`; `apps/web/src/components/admin/global-search.tsx:17`; `apps/api/src/modules/bookings/admin.service.ts:16` | Put the search at the top of the panel, covering customers (name, email), booking references, races and packages, with an accent-insensitive match (unaccent). A typed search on Bookings always searches "All". |
| 8 | **High** | **The race guide cannot be created at all.** The page opens with "Some details are not valid. Check the fields and try again." and an empty "Race \*" list. Race content is split over race page, edition page and Content. | F6-02; `apps/web/src/components/admin/content/content-manager.tsx:118` vs `packages/shared/src/schemas/catalogue.ts:436` (max 50) | Fix the page size (or use search). Then move the guide into a **"Race page" tab on the race** together with story, images and itinerary (itinerary chosen per edition), with one "Preview race page" link. |
| 9 | **Medium-high** | **False "Someone else changed this"** on the race page: saving the story, then "Use as main image", gives a 409 for a single user, every time. | F6-07-image-false-conflict.png; `apps/web/src/components/admin/catalogue/race-media/race-media.tsx` with `race-story-section.tsx` (separate version copies of one race) | Sections of the race page must share one race version, reloading it after any save. Or the main-image route should not need the race version, since it only replaces a pointer. |
| 10 | **Medium-high** | **Navigation built for a team, not a solo owner.** 31 flat links, including developer items (API documentation, Feature flags, Integrations, Roles, Your sessions) and 3 switched-off modules that show "Something went wrong. Try again." Search and Sign out are below the fold. | F7-01, F7-08, F7-13, F7-14; `apps/web/src/lib/routes.ts:56-…`, `apps/web/src/components/admin-page.tsx` | Group into 6 sections: Today, Trips (races, packages, hotels), Bookings & customers, Money, Website, Settings (with everything technical inside). Hide routes whose module flag is off, or show "This feature is switched off. Turn it on in Settings." |
| 11 | **Medium-high** | **The dashboard is not the to-do list.** It misses go-live blockers ("Customers in AU have no way to pay", terms not published, open packages on draft races, unpublished price drafts), complaints, queued emails, waiting-list offers and supplier payments due. Checking them took 13 clicks over 11 pages. | F7-01 … F7-14; `apps/web/src/components/admin/dashboard/dashboard-panel.tsx` | A "Needs you" list at the top that merges every source into one-line actions with a link and a count ("2 complaints to acknowledge", "Bookings cannot be paid: publish your terms"). Hide sections that are empty. |
| 12 | **Medium** | **Page shape hides the main action.** Race page 8.9 screens: Claims (4 forms) and Video sit above Editions. Races list: collections and "Add a collection" sit above the list, "Add a race" at the very bottom. Package page: "Duplicate package" sits before Step 1. Edition status help says "A draft edition is hidden from the website" even when Announced. | F1-01, F1-03, F1-10, F1-33; `races-panel.tsx`, `race-detail.tsx`, `package-detail.tsx`, `edition-detail.tsx:65` | Put the primary action first ("+ New race" button at the top). Use tabs on the race (Overview · Editions & packages · Race page · Claims · Advanced). Move "Duplicate" into a "More" menu. Status help per status, saying what visitors see. |

**Also seen (lower severity):**
- Gateway wizard copy aimed at developers (webhook "register it with the provider" on the simulator; "Send a test event from the provider"; sandbox variables).
- The publish box promises a code that is not always asked.
- Three date and time formats.
- Customer and hotel country typed as a two-letter code.
- Customer emails listed as ", queued" with no subject.
- The Pricing rules page shows 52 fields at once.
- The first 404 is served for 60 s after publishing. The race page uses `revalidate = 60` (`apps/web/src/app/[locale]/races/[slug]/page.tsx:22`), and race and edition status changes do not purge it (`race-detail.tsx:90` purges only the home page, and only when the race is featured).

---

## (b) F1 as a guided flow

Two pieces that share the same data. (1) A **go-live checklist** on the edition page, which is always there and also serves owners who return to an existing trip. (2) A **"New trip" wizard** that walks a first-time owner through the same checklist in order. Every action stays a call to the existing API, so permissions, the pricing engine, integer minor units, the sale-status state machine and the claim guard all still apply.

### The checklist on the edition page ("What's left before this trip is on sale")

Each line shows ✓, "To do" or "Blocked", plus a single button that does it or opens the place where it is done:

1. Race details and a distance ✓
2. At least one package with dates and who can book
3. Race entry with its places (stock created in the same step)
4. Hotel and room with its places (hotel created in place if none exists in the race city)
5. Extras (optional): each with its price
6. Prices complete **and published** ("1 change not published" if a draft differs)
7. Deposit
8. **Race published** (button: Publish race)
9. **Edition announced** (button: Show this edition on the website)
10. **Customers can pay**: booking terms published, and at least one active payment method for AUD
11. Package open for booking
12. "See it on the website" link, with "updates within a minute" shown only until the first view succeeds

### "New trip" wizard: 6 screens instead of 5 long pages and 3 back-and-forths

1. **Race**: name, country/city/time zone, race date (makes edition N), distance (kind → name and metres by default), summary.
2. **Stay**: package name (default "Race weekend, N nights"), check-in/out (default 2 nights before to 1 night after race day), balance due (default 60 days before check-in), who can book (default runner with entry + supporter).
3. **Entries and rooms**: entry places; hotel (pick from the race city or create inline); rooms with type → occupancy defaults (single 1–1, twin/double 1–2, triple 1–3) and places.
4. **Extras**: optional; name, kind, price, all in one row.
5. **Prices and deposit**: one grid (room × people, entry, supporter 0 suggested, extras), "Preview a quote" with the pricing engine, deposit (default fixed A$ amount the owner types). Nothing is computed in the browser.
6. **Review and go live**: the checklist above, with one "Go live" button that runs, in order: publish prices → set deposit (already saved) → publish race → announce edition → open package → purge the public pages. It reports each result and stops at the first refusal with the API's message.

### Existing endpoints it would reuse (all present today)

**Catalogue:**
- `POST /admin/catalogue/races` (the race date makes the first edition)
- `POST races/:id/distances`, `POST races/:id/extras`
- `POST /admin/catalogue/hotels`
- `POST editions/:id/pools`
- `POST editions/:id/packages`
- `PUT packages/:id/participation`
- `POST packages/:id/entry-options`
- `POST packages/:id/hotels`, `POST packages/:id/hotels/:packageHotelId/rooms`
- `POST packages/:id/extras`
- `PATCH packages/:id` (deposit)
- `GET packages/:id/readiness`
- `POST packages/:id/sale-status`
- `POST races/:id/status`, `POST editions/:id/status`

**Pricing:**
- `POST /admin/pricing/packages/:id/price-versions`
- `PUT /admin/pricing/price-versions/:id/rates`
- `POST /admin/pricing/price-versions/:id/publish`
- the existing quote preview of the version page

**Content:** the pages endpoints used by Content → Pages, to publish `terms`.

**Payments:** `GET /admin/payments/provider-accounts`, `GET /admin/payments/methods`.

**Web:** the existing purge route used by `purgeAfterSaleStatus` (`/admin/pricing/refresh`).

### API change needed?

**Small, and read-only.** Today's `GET packages/:id/readiness` (`apps/api/src/modules/catalogue/readiness.ts`) does not know about the race status, the edition status, the terms page or payment coverage. Add a read-only `GET /admin/catalogue/editions/:id/go-live` (or extend readiness with an `editionGoLive` block) returning `raceStatus`, `editionStatus`, `termsPublished`, `paymentCoverage` (from the existing coverage service), and per package the existing readiness plus `pricesDraftDiffers`.

No write endpoint changes. No money logic moves to the browser. Opening a package keeps its server-side readiness gate.

**Web-only changes:**
- Purge race pages after race and edition status changes.
- Default "start from prices in force" to on.
- Bank-details form on the existing `PUT /admin/payments/methods/:method`.
- Race picker page size.

---

## (c) Concepts that can hide behind sensible defaults (capability kept)

| Concept now shown | Default for a solo owner | Where it stays available |
|---|---|---|
| **Stock pool**, "Entry stock", "Create new stock", "Low-stock level", "Confirmed by the supplier" | One pool per entry distance and per room type, made silently with the capacity the owner types as "Places available". Low-stock warning at 10%. | Edition → Advanced → Stock pools (shared pools, supplier confirmation needed for the guaranteed-entry claim) |
| **Price version / draft / in force / scheduling** | One "Prices" grid with "Publish changes". Auto-draft named by date, always copied from the prices in force. | Package → Advanced → Price history and scheduled prices |
| **Participation type** | "Who can book" ticks runner with entry + supporter by default; supporter price suggested 0 (already done) | Same checkboxes, wording kept |
| **Occupancy** ("Fewest/Most people", per-occupancy prices) | Room type sets it (single 1, twin/double 2, triple 3); only the needed price boxes shown | Room → "Change occupancy" |
| **Edition statuses** (Announce / Mark as active / Mark as completed / Call off) | One switch, "Show this edition on the website", plus automatic "completed" after the end date | Edition → Advanced → Status |
| **Slug**, "Usual month", "Date status" | Derived from name and date (already partly true); date confirmed ticked when a date is typed | Details → Advanced |
| **Most extra nights before/after**, **Fewest/Most travellers**, **Confirm automatically when the deposit is paid**, **Instant booking** | 0 / 1–4 / on / off, with no fields shown | Package → Booking rules |
| **Sale statuses** (coming soon, waitlist, sold out, close) | "Open for booking" and "Stop selling" buttons; sold out set automatically by stock | Package → More statuses |
| **Claims** (official partner, accredited, guaranteed entry, other) | Collapsed "Claims (none switched on)"; the evidence and step-up rule unchanged | Race → Claims tab |
| **Minor units** | Never shown; amounts typed in dollars and stored by the API as integer cents (as today) | Unchanged in the API |
| **Gateway internals** (webhook, adapter, sandbox, connection test, routing rules, backup, priority) | Two cards: "Card payments: Test mode, active" and "Bank transfer: enter your bank details". Routing defaults to the only active account per method. | Payment gateways → Advanced |
| **Cancellation arithmetic** (Held now, Policy penalty, Kept, Never charged, May be refunded) | One line, "If cancelled today: keep A$0, refund A$400", from the same API quote | Booking → Cancel → Details |
| **Pricing rules / promo codes** (52 fields) | Two short starters, "Early-bird discount" and "Promo code", each with 4 fields | Full rule builder behind "Custom rule" |
| **Feature flags, roles, API docs, integrations, sessions** | Out of the main menu | Settings |

All safety rules stay as they are:
- Prices come only from the pricing engine.
- Amounts stay integer minor units with a currency.
- Booking state changes keep going through the state machine (approve, confirm and cancel are still API transitions).
- Opening a package keeps its server readiness gate.
- Claims keep their evidence note and fresh authenticator code, and the public site still shows no claim unless it is switched on.
- No gateway can go live.
- Step-up stays on gateways, staff and roles.

---

## Bugs met along the way (for a fix list)

1. Content → Race guides: 422 on load, so no guide can be created (`content-manager.tsx:118`, `pageSize=100` > max 50).
2. No panel screen for manual payment methods, so the bank transfer account can never be activated and transfers can never be recorded (`PUT /admin/payments/methods/:method` has no web caller).
3. False 409 "Someone else changed this" on "Use as main image" after a story save on the same race page.
4. Global search indexes Tasks only.
5. Edition status help text is static ("A draft edition is hidden from the website." while Announced).
6. "No hotel is set up in {city} yet" stays after a hotel of that city is linked.
7. Hotel country hint copied from the race form.
8. Sidebar links to switched-off modules give "Something went wrong. Try again." (Key dates, Automations, Reports).
9. Bookings search is limited to the selected status tab, so an exact reference is "not found".
10. Content pages list shows the UTC date.

## Environment notes

- Auto mode refused to drop the first scratch database (`mt_audit19`). I made a second one (`mt_audit19b`) for the clean run. Both scratch databases remain on the local PostgreSQL. The clone's `.env` (created for this audit, untracked) points at `mt_audit19b`.
- The API (:4019) and web (:3019) processes were started for this audit.

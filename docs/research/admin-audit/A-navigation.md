# Audit A: Information architecture and navigation of the Tabiso Run admin panel

Scope: read-only review of `/home/claude/wt-19.audit` (main). Code read: `apps/web/src/lib/routes.ts`, `apps/web/src/components/admin-page.tsx`, `nav-links.tsx`, `admin/global-search.tsx`, `admin/dashboard/dashboard-panel.tsx`, every `apps/web/src/app/admin/(panel)/**/page.tsx`, the catalogue/CRM/pricing panels (for links and back links) and `apps/web/messages/en-AU.admin.json`. Phase 16 (`docs/phases/phase-16.md`) already fixed the package set-up flow (7 steps on one page, readiness list, prices beside what is paid, duplicate package, per-race extras, stock fixes, hotel selector). None of that is re-reported; only its effect on navigation is noted.

Not run: the app. Everything below comes from source, so "renders as" means what the code produces.

---

## 1. Inventory of every admin page

51 `page.tsx` files: 2 in `(auth)` (sign-in, enrol) and 49 panel pages (31 in the sidebar; 18 detail or sub pages reached only by links). Frequency scale for a solo agency owner: daily / weekly / setup-once / rarely / never until launch.
Permission column names the API permission family seen in the controllers (approximate; the web never filters by it, see finding F4).

### 1a. Pages in the sidebar (31)

| # | Route | Nav label | Page title (h1) | Purpose | Frequency | Permission (approx.) |
|---|---|---|---|---|---|---|
| 1 | `/admin` | Dashboard | Dashboard | Start page: new requests, payments to collect, tasks due, low stock, alert subscribers | daily | `dashboard.home.read` |
| 2 | `/admin/races` | Races | Races | List, add, import/export races; also featured races and collections | weekly (daily while building a season) | `catalogue.race.*` |
| 3 | `/admin/packages` | Packages | Packages | Search every package and open it (packages can only be added from an edition) | weekly | `catalogue.package.*` |
| 4 | `/admin/pricing` | Pricing rules | Pricing rules and promo codes | Discount/supplement rules and promo codes (optionally filtered `?packageId=`) | setup-once, then rarely | `pricing.rule.*` |
| 5 | `/admin/cancellation-policies` | Cancellation policies | Cancellation policies | Tiered refund policies, draft then activate | setup-once | `pricing.cancellationPolicy*` |
| 6 | `/admin/hotels` | Hotels | Hotels | Hotel records usable in any package | setup-once per destination | `catalogue.hotel.manage` |
| 7 | `/admin/suppliers` | Suppliers | Suppliers | Hotels, operators, organisers: contacts, contracts, held places, costs | weekly | `suppliers.supplier.*` |
| 8 | `/admin/suppliers/payments` | Supplier payments | Supplier payments | Schedule of what to pay suppliers; record a payment made from the bank | weekly | `suppliers.payment.*` |
| 9 | `/admin/content` | Content | Content | Public pages, race guides, FAQs, banners, menus, images, redirects (opens `/content/[kind]`) | weekly | `content.content.*` |
| 10 | `/admin/bookings` | Bookings | Bookings | Inbox of booking requests by state, search; approve/decline | daily | `bookings.booking.*` |
| 11 | `/admin/quotes` | Quotes | Quotes | Prices prepared for a customer | weekly | `crm.quote.*` |
| 12 | `/admin/templates` | Templates | Email and document templates | Wording of emails and PDFs customers receive | setup-once, rarely | `templates.template.*` |
| 13 | `/admin/complaints` | Complaints | Complaints | Complaints with acknowledge/resolve deadlines | rarely (urgent when it happens) | `complaints.complaint.*` |
| 14 | `/admin/key-dates` | Key dates | Key dates | Release dates for held places, balances due, entry deadlines, own dates; opens a task a week before | weekly | `keydates.date.*` |
| 15 | `/admin/trip-lists` | Trip lists | Trip lists | Rooming list, transfers list, itinerary for a trip (CSV) | rarely (near each departure) | `tripops.lists.read` |
| 16 | `/admin/reports` | Reports | Reports | Funnel counts per race, saved custom reports, scheduled emails | weekly | `reports.report.*` |
| 17 | `/admin/waitlist` | Waiting list | Waiting list | Who waits for each package, open offers | weekly | `waitlist.entry.*` |
| 18 | `/admin/automations` | Automations | Automations | Rules: on event or schedule create a task, tag, email, webhook | rarely / never until launch | `automations.rule.*` |
| 19 | `/admin/tasks` | Tasks | Tasks | Team to-do table | daily | `common.task.*` |
| 20 | `/admin/customers` | Customers | Customers | Customer records, trips, quotes, emails; privacy export/erase on detail | weekly | `bookings.customer.*` |
| 21 | `/admin/settings` | Settings | Settings | Hub with 2 cards: Custom fields, Languages | setup-once | `platform.setting.*` |
| 22 | `/admin/flags` | Feature flags | Feature flags | On/off switches for platform and module features | never (developer) | `platform.flag.*` |
| 23 | `/admin/integrations` | Integrations | Integrations | API keys and webhooks | never until launch | `integrations.*`, `apiKey*` |
| 24 | `/admin/api-docs` | API documentation | API documentation | Reference of every API operation | never (developer) | `platform.system.read` |
| 25 | `/admin/gateways` | Payment gateways | Payment gateways | Gateway accounts, test mode, routing rules; link to set-up assistant | setup-once (pre-launch) | `payments.method.*`, `accountManage` |
| 26 | `/admin/reconciliation` | Reconciliation | Reconciliation | Daily comparison of gateway reports with our records | weekly once live, never until launch | `payments.reconciliation.*` |
| 27 | `/admin/customer-money` | Customer money | Customer money | Per trip: paid, owed to suppliers, margin, amount to keep separate | weekly | finance read |
| 28 | `/admin/trip-results` | Trip results | Trip results and cash forecast | Profit per trip, cash forecast, accountant export | weekly/monthly | finance read, `payments.export.accountant` |
| 29 | `/admin/staff` | Staff | Staff | Staff accounts, roles, sign-in set-up links | setup-once (solo owner: never) | `access.user.*` |
| 30 | `/admin/account` | Your sessions | Your sessions | Where you are signed in; sign out other sessions | rarely | own account |
| 31 | `/admin/roles` | Roles | Roles | Which permissions each role has | never (solo owner) | `access.role.*` |

### 1b. Pages reached only by links (18 panel pages + 2 auth pages)

| Route | Reached from | Purpose | Frequency |
|---|---|---|---|
| `/admin/races/[id]` | Races list | One race: status, details, distances, claims, editions, story, extras, media | weekly |
| `/admin/editions/[id]` | Race page (Editions table), package "Back to" link, dashboard stock rows | One edition: dates, stock pools, packages, itinerary, CSV | weekly |
| `/admin/packages/[id]` | Edition page, Packages list | The 7-step package set-up (details, entries, hotels, extras, prices, deposit, publish) | weekly |
| `/admin/packages/[id]/preview` | Package page link | Preview as visitor | per package |
| `/admin/packages/[id]/prices` | Package page link "Prices" | Price versions list | per package |
| `/admin/packages/[id]/prices/[versionId]` | Prices list | One price version: rates, preview, publish | per package |
| `/admin/cancellation-policies/[id]` | Policies list | Edit tiers, activate, duplicate | setup-once |
| `/admin/suppliers/[id]` | Suppliers list | Contacts, contracts, allotments, costs | weekly |
| `/admin/content/[kind]` | Content hub | Edit one kind of content | weekly |
| `/admin/bookings/[id]` | Bookings inbox, dashboard, customer, quote | One booking: summary, actions, notes, payment links, receipts, refunds, amendments, cancellation, transfers | daily |
| `/admin/quotes/[id]` | Quotes list, customer | One quote | weekly |
| `/admin/customers/[id]` | Customers list, booking, quote | One customer plus privacy panel | weekly |
| `/admin/complaints/[id]` | Complaints list | One complaint | rarely |
| `/admin/automations/[id]` | Automations list | One rule | rarely |
| `/admin/settings/custom-fields` | Settings card | Add own fields to races, packages, suppliers | setup-once |
| `/admin/settings/languages` | Settings card | Switch Spanish on/off on public site | setup-once |
| `/admin/gateways/connect` and `/admin/gateways/connect/[adapterKey]` | Link at top of Payment gateways | Guided gateway set-up | setup-once |
| `/admin/sign-in`, `/admin/enrol` | (auth group) | Staff sign-in; account set-up | per session / once |

Total: 31 sidebar pages + 18 link-only panel pages + 2 auth pages = 51 `page.tsx` files (the link-only table lists 17 rows because the two gateway-connect pages share one row).

---

## 2. Navigation as rendered, and the dashboard

### 2a. Sidebar exactly as rendered

Source: `AdminPage` (`components/admin-page.tsx:20-27`) renders `<NavLinks routes={adminRoutes.filter(r => r.nav)}>`. `NavLinks` (`components/nav-links.tsx`) is a single `<ul>` with no group headings. Order = the order of entries in the `adminRoutes` array (`lib/routes.ts:56-104`). Below the list: the global search form, then the "Sign out" button.

Single flat list of **31 items**, in this order:

1 Dashboard, 2 Races, 3 Packages, 4 Pricing rules, 5 Cancellation policies, 6 Hotels, 7 Suppliers, 8 Supplier payments, 9 Content, 10 Bookings, 11 Quotes, 12 Templates, 13 Complaints, 14 Key dates, 15 Trip lists, 16 Reports, 17 Waiting list, 18 Automations, 19 Tasks, 20 Customers, 21 Settings, 22 Feature flags, 23 Integrations, 24 API documentation, 25 Payment gateways, 26 Reconciliation, 27 Customer money, 28 Trip results, 29 Staff, 30 Your sessions, 31 Roles.

Layout facts: sidebar is 15rem wide (`globals.css:83`), each link has `min-height: 2.75rem` (`globals.css:75`), so the list is about 31 x 44px = ~1,360px tall before search and sign-out; the sidebar is not sticky (no `position: sticky` on `.admin__side`). Below 48rem the grid collapses to one column and the whole 31-link block sits above the page `h1`.

The only grouping is accidental adjacency; the order interleaves topics (catalogue 2-3, pricing 4-5, catalogue again 6, suppliers 7-8, content 9, CRM 10-11, content again 12, CRM 13, ops 14-15, analytics 16, CRM 17, developer 18, daily 19, CRM 20, ...).

### 2b. Dashboard home (`app/admin/(panel)/page.tsx` -> `components/admin/dashboard/dashboard-panel.tsx`)

Intro: "What needs attention today. Each section shows only what your role can see." (`admin.dashboard.intro`). It fetches `/admin/dashboard` and renders up to five sections, in the order and set the API sends (`DashboardSections`, lines 183-204):

1. New booking requests: count + table (reference, trip, requested, lapses) + link "Open all bookings".
2. Payments to collect: overdue/due-soon counts + table + links to booking.
3. Tasks due: counts + table + "Open all tasks".
4. Places left: pools low or sold out, linking to the edition.
5. Alert subscribers by race: confirmed and pending counts per race.

Does it answer "what do I do next"? Partly, for a business that is already trading:
- Good: items are links to the record; overdue badges; ordering by urgency inside tables.
- Missing for the owner's real "next": no setup/readiness checklist (no gateway connected? no race published? package not open for booking?), nothing about complaints near deadline, price versions awaiting publish, draft packages, reconciliation differences, key dates coming up (the page that has them is a separate nav item), waitlist offers expiring.
- An empty section still prints a count line, e.g. "Requests waiting for an answer: 0." followed by "Open all bookings" (`dashboard-panel.tsx:17,43`). There is no "all clear" or "start here" state. A brand-new install shows five zero-lines, not "Add your first race".
- Section 5 (alert subscribers) is marketing information, not an action, and sits at the same level as overdue payments.
- No quick actions (Add race, Create quote, Send payment link). No summary strip with the four or five numbers that matter.

---

## 3. Findings

Severity: High = blocks or seriously slows a non-technical owner; Medium = repeated friction; Low = polish.

### F1. 31 flat sidebar items with no grouping, in an order that mixes jobs (High)
- Evidence: `lib/routes.ts:56-104`; `nav-links.tsx` (one `<ul>`, no headings); `globals.css:75,87-90` (no sticky, 44px rows); position of daily items: Bookings is 10th, Tasks 19th, Customers 20th.
- Why it hurts: the owner must scan 31 labels to find the 3-4 pages used daily; the words alone do not tell whether "Pricing rules", "Customer money" and "Trip results" are three money pages or one. On a phone the nav is a full screen before the page content.
- Fix: group under at most 7 headings (section 4), put the daily jobs first, collapse the rest. Make the sidebar sticky with search pinned at the top and sign-out in a user menu.

### F2. Developer, security and one-off set-up tools sit beside daily work (High)
- Evidence: Feature flags (#22), Integrations (#23), API documentation (#24), Roles (#31), Staff (#29), Automations (#18), Reconciliation (#26), Payment gateways (#25) are nav entries of the same weight as Bookings (#10). Flags page lists raw keys and developer descriptions from `apps/api/src/platform/flags/flag-registry.ts` (e.g. `docs.public_api`: "The public API documentation page (/docs/api) and its OpenAPI document; the full document for staff does not depend on it"; `platform.maintenance`: "everything except the health check, staff sign-in and the admin API answers 503"; plus one `module.<key>` flag per module).
- Why it hurts: a solo owner cannot tell which of these are safe to touch; switching a flag or maintenance mode can take the site down. The mere presence of 8 technical items makes the panel feel "too complex".
- Fix: move to an "Advanced" area at the bottom, collapsed by default, labelled in plain words (see F3); keep Staff/Roles under "Settings > Team", which a solo owner can ignore. Add a warning line on the flags page and hide module flags behind "Show technical flags".

### F3. Labels are internal concepts, not owner vocabulary (High)
- Evidence (`en-AU.admin.json:4-62`, titles in page files):
  - "Feature flags", "Integrations", "API documentation", "Reconciliation", "Automations", "Key dates", "Templates" (page title is "Email and document templates"), "Content", "Pricing rules" (page title "Pricing rules and promo codes"), "Customer money", "Trip results" (page title "Trip results and cash forecast"), "Your sessions".
  - Intro texts use jargon: Tasks intro "This table shows every shared table tool: search, filters, saved views, bulk actions, CSV, tags, notes, history and deleting with restore." (`admin.tasks.intro`); Reconciliation intro is a description of a 4:10 am cron job; Customer money intro is a 90-word accounting explanation ("keep separate", "margin not yet earned").
- Why it hurts: the owner has to open a page to learn what it is; two names for one thing (nav "Pricing rules" vs page "Pricing rules and promo codes" vs package link "Rules and promo codes for this package" vs "Prices").
- Fix (rename; routes can stay):
  - Feature flags -> "Feature switches" (Advanced)
  - Reconciliation -> "Payment checks" (Money), subtitle "Does our record match what the gateway paid us?"
  - Automations -> "Automatic actions" (Advanced)
  - Key dates -> "Deadlines" (Today)
  - Pricing rules -> "Discounts and promo codes"
  - Customer money -> "Money held for customers"; Trip results -> "Profit and cash forecast"
  - Templates -> "Emails and documents"; Content -> "Website pages"
  - Integrations -> "Connections (API keys, webhooks)"; Your sessions -> "My account"
  - Use the same words for nav, h1, intro and buttons.

### F4. Sidebar ignores permissions (Medium for a solo owner, High once a second staff member exists)
- Evidence: `admin-page.tsx:20` filters only `r.nav`; no permission check in `routes.ts`/`NavLinks`. The dashboard handles 403 gracefully (`dashboard-panel.tsx:210`), the nav does not. Comment in `layout.tsx` says the API is the guard.
- Why it hurts: a staff member without `platform.flag.read` still sees "Feature flags" and gets an error page; the owner sees every item whether or not it is relevant.
- Fix: have the nav (or a `/admin/me` call) return the permission set and hide entries the user cannot open. Permissions themselves stay as they are.

### F5. "Settings" is a placeholder page that promises things it does not hold (High)
- Evidence: `settings/page.tsx:7` omits `placeholder={false}`, so `AdminPage` (default `placeholder = true`, `admin-page.tsx:14,29`) prints "This admin page is a placeholder. Its content arrives in a later task." (`admin.placeholder`). The intro says "Brand, payment methods and site settings." (`admin.settings.intro`) but the page has only two cards: Custom fields and Languages.
- Why it hurts: the owner clicks "Settings" to find payment methods or brand and meets a notice saying the page is unfinished. Meanwhile real settings (Staff, Roles, Payment gateways, Integrations, Flags, Your sessions) are scattered as top-level items.
- Fix: remove the placeholder flag; make Settings the real hub (Team, Payments, Languages, Custom fields, Account) and fix the intro to say what is there.

### F6. Global search is at the bottom of the sidebar and most results are not links (High)
- Evidence: `admin-page.tsx:23` renders `<GlobalSearch />` after the 31-item list. `global-search.tsx:17`: `RECORD_PATHS = { Task: '/admin/tasks' }`, and line ~51 renders `h.title` as plain text unless the type is in that map. The index covers more types than that (registered entities include Booking, Customer, Complaint, WaitlistEntry, KeyDate, AutomationRule, SavedReport: `modules/bookings/tables.ts:10,24`, `complaints/tables.ts:9`, `waitlist.module.ts:36`, `keydates.module.ts:35`, `automations.module.ts:51`, `reports.module.ts:45`); I found no Race, Edition, Package, Supplier or Quote entity registered for search. Label is "Search all records" (`admin.table.search.label`).
- Why it hurts: the one feature that would let an owner skip navigation ("find booking MT-1234", "find Maria") returns text she cannot click, and may not find races or packages at all. Results appear in the narrow dark sidebar.
- Fix: put search in the page header on every page; return a link per type (`/admin/bookings/[id]`, `/admin/customers/[id]`, `/admin/complaints/[id]`, ...); group results by type with a type badge; add races, packages, suppliers, quotes to the index; relabel "Search bookings, customers, races...".

### F7. Money is spread over six places, far apart in the list (High)
- Evidence: Supplier payments (#8), Payment gateways (#25), Reconciliation (#26), Customer money (#27), Trip results (#28; itself 3 panels: results, cash forecast, accountant export, `trip-results/page.tsx:10-12`), plus package Prices and Pricing rules (#4) and refunds/receipts inside the booking page.
- Why it hurts: "How am I doing financially?" has no single entry; the owner must know that profit is in "Trip results", cash held in "Customer money", and what is owed to suppliers in "Supplier payments". The two money reports show overlapping per-trip figures with different explanations.
- Fix: one "Money" section with tabs (Overview = customer money + trip results + forecast; Supplier payments; Payment gateways; Payment checks; Accountant export). Keep the existing panels as the tab contents; no data lost.

### F8. The race > edition > package > prices chain has no visible hierarchy (Medium-High)
- Evidence: no breadcrumb component anywhere in admin (`grep breadcrumb` only matches public SEO code). Each level has a single "Back to" link: `race-detail.tsx:80` (to list), `edition-detail.tsx:57` (to race), `package-detail.tsx:126` (to edition), preview "Back to the package", prices "Back to {name}", version "Back to the prices of {name}". `AdminPage` shows the generic h1 "Race", "Edition", "Package", "Price version" (`admin.catalogue.*.detailTitle`), not the name; the name appears only inside the panel (e.g. `editions.heading = "{race} {year}"`). Sidebar highlights are inherited per `current=`: an edition page highlights "Races", a package page highlights "Packages", although the user arrived via Races > edition.
- Also two entry points to packages: top-level "Packages" (search list) and Races > Edition > Packages; `packages.createdFromEdition` ("Packages are added from an edition. Open a race, then one of its editions.") is the only explanation that you cannot add one from the Packages page.
- The three price concepts live in three places with three names: package page "Prices" (`pricesLink`), nav "Pricing rules", nav "Cancellation policies"; the package page links to "Rules and promo codes for this package" only from the prices page (`pricing.versions.rulesLink`), not from the package itself.
- Race page is 8 stacked sections with no in-page index: Status, Details, Distances, Claims, Editions, Story, Extras, Media (`race-detail.tsx:85-198`). Edition page: Status, Dates, Itinerary, Stock, Packages, CSV (`edition-detail.tsx:63-232`).
- Why it hurts: the owner never sees "Polar Circle Marathon > 2027 > Double room package > Prices > Version 3" and cannot jump up two levels in one click; the h1 "Package" does not say which package.
- Fix: a breadcrumb in `AdminPage` (Trips > Race name > 2027 > Package name > Prices); h1 = entity name; one tabbed "Trip" workspace per edition (Overview, Stock, Packages, Itinerary) with packages' prices as the tab on the package; in-page anchor index on the race page.

### F9. Detail pages other than the catalogue have no way back (Medium)
- Evidence: components with 0 back links: `crm/inbox.tsx` (booking detail), `crm/quotes.tsx`, `crm/customers.tsx`, `complaints/complaint-detail.tsx`, `suppliers/supplier-detail.tsx`, `automations/automation-detail.tsx`, `pricing/cancellation-policies.tsx`. Only the catalogue, pricing-version, content (`content.backToContent`), custom-fields (`backToSettings`) and gateway wizard have them. Detail pages pass the parent route as `current`, so the sidebar highlights the parent, which is the only cue.
- Why it hurts: after opening a booking from the dashboard the owner has no "Back to bookings" and must use the browser button or the sidebar.
- Fix: the same breadcrumb component (F8) for every detail page: Bookings > MT-ABC123.

### F10. Dashboard is a status report, not a "what next" page (Medium-High)
- Evidence: section 2b. `dashboard-panel.tsx:17,43,51,113`: zero-count lines with a link even when empty; no setup checklist; no complaints, reconciliation differences, draft/unpublished price versions, key dates or waitlist offers; no quick actions.
- Why it hurts: a new owner sees five zero-lines and no first step; an established owner still has to visit Key dates, Complaints, Reconciliation and Waiting list separately to find out whether anything is due.
- Fix: (a) top strip "Needs you now" with 4-6 count chips, each a link: requests waiting, payments overdue, tasks overdue, deadlines this week, complaints near deadline, payment-check differences; (b) a "Get ready to sell" checklist (gateway connected, one race published, package open for booking, deposit set, templates reviewed) visible until all ticked, derived from the readiness data the API already has; (c) all-clear message when nothing is due; (d) quick actions (Add race, New quote, View deadlines); (e) drop "Alert subscribers" to the bottom or into Reports.

### F11. Overlapping places for similar work (Medium)
- Tasks (#19) vs Key dates (#14, "A task opens a week before each one") vs Complaints (#13, own deadlines) vs Dashboard "Tasks due": four "what is due" views.
- Waiting list (#17) belongs with Bookings; Quotes (#11) with Bookings; Customers (#20) sits 10 places after Bookings.
- Hotels (#6) and Suppliers (#7): hotels are also "Hotels" supplier type per the Suppliers intro ("Hotels, ground operators and race organisers"); two lists of hotels with different data.
- Templates (#12) and Content (#9) both edit text customers/visitors read; one is email/PDF, the other the website.
- Reports (#16) vs Trip results (#28) vs Customer money (#27): all "numbers".
- Staff (#29), Roles (#31), Your sessions (#30) are three entries for "people and access", non-adjacent.
- Fix: merge into tabs as in section 4.

### F12. Dead ends and unhelpful empty states (Medium)
- Packages list empty: "No packages yet." (`packages.empty`) gives no next step; the explanation about editions is a separate paragraph.
- Cancellation policies empty: "No cancellation policies yet." (`pricing.cancellation.none`) with no hint that a package needs one to open (not verified whether readiness requires it).
- Many lists end in "No X yet." without a button or link: hotels, suppliers, contacts, contracts, costs, custom fields, key dates ("No key dates in the next four months." offers no "Add"), trip lists (needs a trip chosen first; `triplists.pickNone`).
- Dashboard empty (F10) and `dashboard.nothingToShow` ("Ask an owner if you need access to ...") which an owner cannot act on.
- Fix: every empty state = one sentence of what this is for + a primary button for the first action + (if relevant) the prerequisite with a link.

### F13. Inconsistent naming between nav, title, intro and buttons (Low-Medium)
- "Waiting list" (nav/title) vs "waitlist" (button `Waitlist` in sale status, `saleHelp.waitlist`); "Your sessions" nav vs "My account" meaning; "Key dates" vs "Deadlines" in text ("entry submission deadlines"); "Prices" vs "Price versions" vs "Rates"; "Content" nav with `content.kindTitle` "{kind}"; "Payment gateways" nav, "Set up a payment gateway" index title, "Gateway setup" wizard title, "payment methods" in Settings intro.
- Cancellation policy list and detail pages share the same intro text (`admin.pricing.cancellation.intro` is used for both `page.tsx` files).
- Fix: one glossary (Deadlines, Waiting list, Payment checks, Prices, Discounts and promo codes) and apply to nav, h1, intro and buttons together.

### F14. Settings-like actions live inside unrelated pages (Low-Medium)
- Evidence: Featured races and race collections are panels inside the Races list (`featured-races-panel.tsx`, `race-collections-panel.tsx`); CSV import/export is inside Races and inside each edition (`catalogue-csv.tsx`; `edition-csv` section); routing rules are inside Payment gateways page under the accounts (`gateways/page.tsx:11`); accountant export is third panel on "Trip results and cash forecast"; the gateway set-up assistant is a link at the top of the gateways page.
- Why it hurts: not discoverable by name, and they lengthen already long pages.
- Fix: surface as tabs ("Featured on home page", "Import / export") or as clearly named links in the section's sub-navigation.

### F15. Sidebar current-page highlighting is only exact-match, and a few detail pages highlight the wrong parent (Low)
- Evidence: `NavLinks` marks `aria-current` when `r.path === current`; each page passes `current` by hand. `editions/[id]` passes `/admin/races`, `packages/[id]*` passes `/admin/packages`, `gateways/connect*` pass `/admin/gateways`, `settings/*` pass `/admin/settings`. A booking opened from Customers highlights "Bookings".
- Fix: derive from the pathname with prefix matching and, once there is a group structure, highlight the group and the tab.

---

## 4. Proposed navigation (7 top-level entries)

Principles: organise around the owner's jobs; daily work first; setup and developer tools last; keep every route and every permission; rename to owner vocabulary; breadcrumb and search in the header of every page.

Header on every page: global search (with working links), breadcrumb, user menu (My account, Sign out).

### 4a. Entries and tabs

| Top-level | Tabs / sub-pages | Replaces nav items |
|---|---|---|
| **1. Today** | Overview (dashboard) / To do (Tasks) / Deadlines (Key dates) | Dashboard, Tasks, Key dates |
| **2. Trips** | Races and editions / All packages / Hotels and suppliers / Discounts and policies / Trip lists | Races, Packages, Hotels, Suppliers, Pricing rules, Cancellation policies, Trip lists |
| **3. Bookings and customers** | Bookings / Quotes / Customers / Waiting list / Complaints | Bookings, Quotes, Customers, Waiting list, Complaints |
| **4. Money** | Overview (customer money, profit and forecast, accountant export) / Supplier payments / Payment gateways / Payment checks | Customer money, Trip results, Supplier payments, Payment gateways, Reconciliation |
| **5. Website and marketing** | Website pages (Content) / Emails and documents (Templates) / Languages / Visitor reports (Reports) | Content, Templates, Reports, Languages |
| **6. Settings** | Team (Staff + Roles as two tabs) / Custom fields / My account (sessions) | Settings, Staff, Roles, Your sessions, Custom fields |
| **7. Advanced** (collapsed, bottom) | Automatic actions (Automations) / Connections (Integrations) / API documentation / Feature switches (Flags) | Automations, Integrations, API documentation, Feature flags |

Counts: 7 top-level entries (down from 31); the busiest has 5 tabs.

### 4b. Every existing route mapped (nothing lost)

| Existing route | New home | Notes |
|---|---|---|
| `/admin` | Today > Overview | Dashboard redesign per F10 |
| `/admin/tasks` | Today > To do | Rewrite Tasks intro in plain words |
| `/admin/key-dates` | Today > Deadlines | Renamed |
| `/admin/races`, `/races/[id]`, `/editions/[id]` | Trips > Races and editions | Breadcrumbs; edition becomes the trip workspace |
| `/admin/packages`, `/packages/[id]`, `/preview`, `/prices`, `/prices/[versionId]` | Trips > All packages (and via edition) | Package page breadcrumbs through to prices |
| `/admin/hotels` | Trips > Hotels and suppliers (tab "Hotels") | Merge with suppliers as two tabs on one page |
| `/admin/suppliers`, `/suppliers/[id]` | Trips > Hotels and suppliers (tab "Suppliers") | |
| `/admin/pricing` | Trips > Discounts and policies (tab "Discounts and promo codes") | Merge as tab |
| `/admin/cancellation-policies`, `/[id]` | Trips > Discounts and policies (tab "Cancellation policies") | Merge as tab |
| `/admin/trip-lists` | Trips > Trip lists | Could also be linked from each edition |
| `/admin/bookings`, `/bookings/[id]` | Bookings and customers > Bookings | Back link and breadcrumb |
| `/admin/quotes`, `/quotes/[id]` | Bookings and customers > Quotes | |
| `/admin/customers`, `/customers/[id]` | Bookings and customers > Customers | |
| `/admin/waitlist` | Bookings and customers > Waiting list | |
| `/admin/complaints`, `/complaints/[id]` | Bookings and customers > Complaints | |
| `/admin/customer-money` | Money > Overview (section 1) | Merge with trip results as sections of one page |
| `/admin/trip-results` | Money > Overview (sections 2-4) | Results, cash forecast, accountant export become sub-tabs |
| `/admin/suppliers/payments` | Money > Supplier payments | |
| `/admin/gateways`, `/gateways/connect`, `/gateways/connect/[adapterKey]` | Money > Payment gateways | Routing rules and set-up assistant as sub-sections; start with the assistant while there is no live gateway |
| `/admin/reconciliation` | Money > Payment checks | Renamed |
| `/admin/content`, `/content/[kind]` | Website and marketing > Website pages | |
| `/admin/templates` | Website and marketing > Emails and documents | |
| `/admin/settings/languages` | Website and marketing > Languages (also linked from Settings) | One home, linked from Settings |
| `/admin/reports` | Website and marketing > Visitor reports | |
| `/admin/settings` | Settings (becomes a real hub; placeholder removed) | F5 |
| `/admin/settings/custom-fields` | Settings > Custom fields | |
| `/admin/staff` | Settings > Team (tab "People") | Merge with roles as two tabs |
| `/admin/roles` | Settings > Team (tab "Roles") | |
| `/admin/account` | Settings > My account, plus user menu in header | Remove from main sidebar |
| `/admin/automations`, `/automations/[id]` | Advanced > Automatic actions | |
| `/admin/integrations` | Advanced > Connections | |
| `/admin/api-docs` | Advanced > API documentation | |
| `/admin/flags` | Advanced > Feature switches | Hide `module.*` flags behind a toggle |
| `/admin/sign-in`, `/admin/enrol` | unchanged (auth group) | |

All 31 sidebar routes and all 18 link-only routes are placed; no route is removed. Permissions are unchanged: each tab keeps the permission of the page it wraps, and a tab or top-level entry is hidden only when the user has none of the permissions of its tabs (F4).

### 4c. What merges into one page with tabs vs what moves to Advanced

Merge into tabs of one page (keep the existing panels; only the container changes):
- Today: Dashboard + Tasks + Key dates.
- Trips: Pricing rules + Cancellation policies (one "Discounts and policies" page); Hotels + Suppliers.
- Money: Customer money + Trip results (cash forecast, accountant export); keep Supplier payments, Gateways, Payment checks as sibling tabs.
- Settings > Team: Staff + Roles.
- Website: Content, Templates, Languages, Reports as siblings (they already stand alone).

Move under Advanced (collapsed by default, plain-language labels, intro explaining "You normally do not need this"): Automations, Integrations, API documentation, Feature flags. Payment gateway set-up and Payment checks stay in Money because the owner needs them before launch and for daily money tasks; they carry a "Set-up" badge until completed.

### 4d. Companion changes needed for the new structure to work
1. A shared `PageHeader` with breadcrumb + page title = entity name (fixes F8/F9/F15).
2. Search in the header with clickable results and more entity types (F6).
3. Permission-aware nav (F4).
4. Empty-state pattern with "what this is / do this first" (F12).
5. A short glossary applied to nav, titles, intros and buttons (F3/F13).
6. A dashboard "Needs you now" strip and "Get ready to sell" checklist (F10).

---

## 5. Priority order for the build task

1. Group and rename navigation (F1, F2, F3, F5, F7, F11): one data structure with groups and tabs; plain labels; Advanced collapsed.
2. Header with breadcrumb and working search (F6, F8, F9, F15).
3. Dashboard "what next" (F10) and empty states (F12).
4. Permission-aware nav (F4) and the copy glossary clean-up (F13, F14).

## 6. Caveats
- Source-only audit: layout sizes are computed from CSS values, not measured in a browser.
- Permission names are the families seen in controllers/manifests; exact keys per page may differ.
- I did not verify whether Race, Package or Supplier records are in the search index beyond the registered entity list; treat "not indexed" as likely, not proven.
- I did not check whether the readiness check requires a cancellation policy to open a package (F12).

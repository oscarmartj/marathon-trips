# Tabiso Run admin panel: audit D (the seven flows measured again after phase 19)

**The app ran.** Same method as `B-flows.md`: production build of `main` at `610d74b` (`next start` on :3190, API `node dist/main.js` on :4191), a fresh PostgreSQL database `mt_19close` (migrations 0001 to 0052 applied in order with `psql -f` as `mt_owner`, then `pnpm db:seed`), headless Chrome through Playwright at 1440x900. The owner was made with `pnpm api:cli staff:create --email owner19close@example.test --owner` and enrolled through the set-up link in the browser (password plus authenticator), not the seeded demo owner. Port 4190 was not used for the API: browsers and Node's `fetch` refuse it (it is on the WHATWG "bad ports" list), so the web proxy answered 502 until the API moved to 4191.

Screenshots: `/home/claude/audit-19-after/screens/` (full page unless noted; in full-page shots the sticky menu and the package action bar are drawn at the scroll position, which is a screenshot artefact). Text and form inventory per screenshot: `/home/claude/audit-19-after/text/`. Scripts, raw action log and per-flow summaries: `/home/claude/audit-19-after/scripts/` (`f1.mjs`, `f1-cont.mjs`, `f1m-*.mjs`, `f2.mjs`, `f3*.mjs`, `f4.mjs`, `f5.mjs`, `f6*.mjs`, `f7.mjs`, `log.jsonl`, `summary-*.json`). None of it is in the repository.

Counting rules are the audit's: a **click** is any press of a link, button, tab, checkbox, select or menu group (the grouped menu adds one click to open a group); **fields** are inputs typed or chosen; **screens** are distinct admin URLs, without the dashboard the flow starts from. The newcomer's deliberate mistakes are counted, as in the audit. Where a run was split across scripts, repeated typing caused by the script reloading the page is not counted (said in each script). Every number below comes from my own walk unless it says "e2e".

---

## Before and after

| Flow | Before (B-flows) | After (this walk) | Result after |
|---|---|---|---|
| F1 New race on sale, **New trip wizard** | 5 screens, 36 clicks, 28 fields; public page 404 for about 65 s after the last status change | **1 screen, 18 clicks, 14 fields** (12 clicks without the supporter-price trap below; the e2e asserts 12 clicks, 15 fields, 1 screen). Public page 200 with the package the moment "Go live" finished | Done. F1-01 … F1-22 |
| F1 New race on sale, **manual route** through Races → race → edition → package | (same 36 / 28 / 5) | **4 screens, 29 clicks, 27 fields**. Public page 200 at once after "Publish race" and "Show this edition" | Done. F1m-01 … F1m-20 |
| F2 Change one price and publish | 2 screens, 4 clicks, 1 field (route A); +3 clicks, +1 field, +2 screens and a blank draft by route B | **2 screens, 5 clicks, 1 field** (one more click: the menu group). The change and the old→new price are listed before publishing; public "From" price changed at once. Route B (More → Price history): +2 clicks, +1 screen, no draft needed | Done. F2-01 … F2-08 |
| F3 Handle a booking: find, read, approve, record a transfer, documents | Approve: 2 screens, 5 clicks, 2 fields. **Transfer impossible.** | **3 screens, 13 clicks, 9 fields** for all of it: approve 3 clicks (with its confirmation); transfer including the first bank set-up 9 clicks, 9 fields (one failed try without ID, link to set-up, bank details, authenticator code, test account, activate, back, record); "More actions" 1 | Done, transfer recorded, booking Confirmed, receipt PDF. F3-01 … F3-14 |
| F4 Find "Fernandez" and everything about her | 3 screens, 7 clicks, 4 fields; global search found nothing | **1 screen, 2 clicks, 1 field** (header search → result). Customers and Bookings lists also find "Fernandez" (+4 clicks, +2 fields checked separately) | Done. F4-01 … F4-06 |
| F5 Connect the simulator | 4 screens, 12 clicks, 2 fields; bank account could never activate | **3 screens, 7 clicks, 1 field** (simulator). The bank account was set up and activated inside F3 | Done. F5-01 … F5-06 |
| F6 Race website content (story, image, itinerary, guide) | 4 screens, 23 clicks, 13 fields; **guide impossible**; false 409 on the image | **3 screens, 23 clicks, 16 fields**, all four parts done, including one claim-word mistake and publishing the guide (the guide is a draft until "Publish") | Done. F6-01 … F6-12 |
| F7 Daily check | Dashboard showed 4 kinds of item; checking the rest took 13 more clicks over 11 pages; 3 pages "Something went wrong" | **Today page, 0 extra clicks** to see the state: "Needs you" listed 4 lines (booking terms, tasks due, places low, failed customer emails), 1 click each to act. 28 menu links, **none** answers "Something went wrong" | Done. F7-01 … F7-06 |

Page sizes measured: Today 1,322 px (was 1,624); race page 2,552 px on its first tab (was 7,980); booking 3,199 px (was 4,000–4,500); package page 6,605 px with the checklist and every step open (was 6,704–9,240); Hotels 1,622 px (now a table); Races list 2,998 px; **Pricing rules still 52 fields on one page, 6,000 px**.

What the after-walk could not show: Needs you lines for complaints, quotes, waiting-list offers, supplier payments and unpublished price drafts were not produced, because this database had none of those; their presence rests on `needs-you.test.ts` and `dashboard.spec.ts` (e2e), not on my walk.

### F1 wording at the points the audit criticised

- After "Go live": "Open for booking ✓ Done. Travellers can book it on the website." and "See it on the website ✓ Done. The website shows this package." (F1-20). On the manual route, after "Open for booking" with the race still a draft: "Current status: Open for booking. Open for booking: travellers can book it once the website shows it. Hidden: the race is still a draft. Publish the race to show it." (F1m-17). The false claim is gone.
- Edition help when Announced: "Visitors can see this edition on the race page, as long as the race itself is published. Packages show only once they are open for booking." (X-01).
- Hotel step after adding one: "Every hotel set up in Noosa Heads is already in this package. Other hotels are shown." (F1m-10).
- **New trap, both routes (F1-13 … F1-17, F1m-14 … F1m-16):** the Supporter price box shows "0.00" with "Suggested: supporters usually pay nothing extra. Nothing is saved until you confirm." and a "Keep A$0.00 for Supporter (not racing)" control that looks like plain text, not a button. Typing the other prices and pressing "Save and continue" goes on to step 6 with "The draft still lacks prices: 1 to fill in" (it does not say which). "Go live" then opens a question whose "Go live now" button is disabled: "Some prices are still missing. Go back to Prices and deposit and fill them in." In the package editor the same thing reads "1 prices are still missing. Fill them in under Prices before publishing." This cost 6 clicks in the wizard and 3 on the manual route.
- Manual route: "Add a distance" still starts with an empty name, and **choosing Kind "Half marathon" leaves "Length in metres" at 42195**: the distance was saved as "Half marathon, 42.195 km" (F1m-05). The wizard sets both from the kind; the race page form does not.
- Package page step 3 still pre-selects "Demo Harbourview Hotel (Sampletown)" in "Add a hotel" when the race city has no other hotel, above the new "New hotel in Noosa Heads" form. Step 4 keeps the old text "This race has no extras to offer yet. Create one in the race, then refresh this list." and "Create a new extra in the race (opens in a new tab) Refresh the list" under the new inline "New extra" form.

---

## The 12 friction points

| # | Friction (B-flows) | Status | Evidence |
|---|---|---|---|
| 1 | Bank transfer cannot be recorded | **Resolved.** "No account is set up to receive bank transfers yet. Set up bank transfers" links to the form; details saved masked after an authenticator code; test passes; transfer recorded once; "Paid $400.00 · Balance $890.00 due 28 June 2027". Left: no link back to the booking; the manual account page shows "Notification address … Copy it now and register it with the provider" for a bank transfer. | F3-06, F3-07 … F3-12 |
| 2 | Going on sale needs hidden steps; false "Open for booking" | **Resolved.** One 12-line checklist on edition, package and wizard; "Go live" runs prices → race → edition → package → refresh; truthful status text. Left: "Customers can pay: To do" next to "Open for booking ✓ … Travellers can book it", and Today says "Your booking terms are not published, so customers cannot book" while a customer had just sent a request. | F1-14, F1-19, F1-20, F1m-17, F7-01 |
| 3 | Prices: saved is not live; blank drafts | **Partly resolved.** Bar "You have price changes that are not saved yet" with Publish / Discard, change list before publishing, new draft copies current prices and is ticked by default. Left: the Supporter "0.00" trap; "N to fill in" does not name the missing price; two versions both named "Changes of 19 Dec 2026"; the bar keeps a "Publish changes" button when "Prices are up to date". | F1-16, F2-04, F2-06, F2-08 |
| 4 | Extras made in one place, priced in another | **Resolved** (inline "New extra" with its price in the wizard and the package). Left: the old contradictory text and new-tab link still under it. | F1-11, F1m-12 |
| 5 | Hotels on another screen; wrong hint; stale notice | **Partly resolved.** "New hotel in {city}" in place, Hotels is a table with "Edit", hint fixed, stale notice fixed. Left: "Add a hotel" pre-selects a hotel of another city; hotel country is still a two-letter text box; "1 stars". | F1-08, F1m-10, X-02 |
| 6 | Booking page does not say who/what/how much | **Resolved.** Trip, room × people, travellers, extras, price as booked, "Paid · Balance due", next step, "If cancelled today: keep $0.00, refund $400.00", the rest under "More actions". Left: "Traveller 1 (name not given yet)" although the customer gave her name; the receipt appears only after a reload; "No subject yet" on unsent emails; only document is the receipt. | F3-02, F3-04, F3-13, F3-14 |
| 7 | Search fails a solo owner | **Resolved.** Header search: "Fernandez" → "Mia Fernández"; reference and race found; lists accent-insensitive; Bookings search ignores the tab. | F4-01 … F4-06 |
| 8 | Race guide impossible; content on three screens | **Partly resolved.** The guide is created and published; the race's "Race page" tab links to itinerary and guide and has "Preview race page". Left: still three screens; the guide link opens the generic guides page without the race chosen, and the race picker lists web addresses ("sunshine-coast-marathon"), not names. | F6-02, F6-09 … F6-12 |
| 9 | False "Someone else changed this" | **Resolved.** Story saved, then "Use as main image" worked first time. | F6-04, F6-06 |
| 10 | Navigation built for a team | **Resolved.** 7 groups, search and Sign out in the header, 28 links in the DOM, none answers "Something went wrong". Small: the "Today" group holds a link also called "Today". | F7-01, F7 notes |
| 11 | The dashboard is not the to-do list | **Resolved** for what this database could produce ("Needs you" with go-live blockers, tasks, stock, failed emails). Other sources only by e2e (see above). | F7-01, F7-02 |
| 12 | Page shape hides the main action | **Partly resolved.** Race page in tabs (2,552 px), "New race" first on Races, "Duplicate" in "More", action bar on the package. Left: package page still 6,605 px; Pricing rules still 52 fields; the gateway pages keep the developer sections. | F2-02, F1m-01 |

**Totals: 8 resolved, 4 partly resolved, 0 still present.**

## The 10 bugs

| # | Bug | Status | Evidence |
|---|---|---|---|
| 1 | Race guides 422 on load | Resolved | F6-09 |
| 2 | No screen for bank details | Resolved | F3-07 … F3-12 |
| 3 | False 409 on "Use as main image" | Resolved | F6-06 |
| 4 | Global search indexes tasks only | Resolved | F4-01 … F4-03 |
| 5 | Static edition status help | Resolved | X-01 |
| 6 | Stale "No hotel is set up in {city}" | Resolved | F1m-10 |
| 7 | Hotel country hint copied from the race | Resolved (own hint "Two-letter country code, for example AU."; still a text box) | X-02 |
| 8 | Menu links to switched-off modules error | Resolved (no menu page errors) | F7 notes |
| 9 | Bookings search limited to the tab | Resolved | F4-06 |
| 10 | Content list in UTC | Resolved by test (`business-time.test.ts`); in the walk the guides list showed Brisbane time; the pages list was empty | F6-11 |

**Totals: 10 resolved, 0 partly, 0 still present.**

---

## What is still not good, by severity

1. **High: the Supporter price trap (new in phase 19).** A box showing "0.00" that is not a saved price, a "Keep A$0.00" control that looks like text, "N to fill in" without naming the price, and a "Go live now" button that is simply disabled. Every first-time owner on either route hits it once. *Next task:* save the suggested 0 when the step or the grid is saved (or show the box empty with the suggestion as placeholder), style "Keep" as a button, name the missing prices in the summary and in the dialog, and make the dialog's button jump to the missing row instead of being disabled. Fix "1 prices are".
2. **High: race page "Add a distance" keeps 42195 for any kind** (F1m-05): a half marathon was saved as 42.195 km without a warning. *Next task:* reuse the wizard's `distanceDefaults` on the race page form (name and metres follow the kind until the owner edits them).
3. **Medium-high: gateway pages still written for a developer**, including the bank transfer one: "Copy it now and register it with the provider" with a webhook URL, "Signed webhook event received: Waiting … Send a test event from the provider", "Why this account can't take real payments yet", "Sandbox test variables", "Do these on the provider's website" next to "Nothing to do at a provider". The bank transfer is set up as a "test account". *Next task:* for `manual` and `simulator`, hide webhook, sandbox and real-money sections behind "Advanced", and word bank transfers without "test account" (copy only, no rule changes).
4. **Medium: "customers cannot book" vs "Travellers can book it".** Today says terms block booking; the checklist says the package is bookable; a customer did book (request) but cannot pay. *Next task:* one wording for both: "Customers can send requests but cannot pay until the booking terms are published".
5. **Medium: race content still on three screens**; the guide link opens the generic list without the race and the picker shows web addresses. *Next task:* open the guide form with `?race=` pre-selected, show race names, and later move the guide editor into the Race page tab.
6. **Medium: two price versions with the same name** ("Changes of 19 Dec 2026" ×2) and a "Publish changes" button that stays when there is nothing to publish. *Next task:* add the time or a counter to same-day names; hide or disable the bar button when up to date.
7. **Medium: package page still 6,605 px, Pricing rules 52 fields on one page.** *Next task:* fold completed steps on the package page; give Pricing rules the two short starters from `B-flows.md` table (c).
8. **Low-medium: booking details.** Traveller name not taken from the requester; receipt shown only after reload; emails "No subject yet" until sent; still no invoice or itinerary documents; "1 in 1 room(s)". *Next task:* fill the lead traveller's name from the request contact, refresh receipts after recording a transfer, and decide whether invoices or itineraries are wanted (product decision).
9. **Low: hotel picker pre-selects a hotel of another city**; hotel and customer country still a two-letter text box; "1 stars". *Next task:* no pre-selection outside the race city; reuse the race form's country list.
10. **Low: leftover copy in package step 4** (old "create in the race and refresh" text under the new form), "Today" link inside the "Today" group. *Next task:* copy clean-up.

No "Something went wrong", dead link or crash was met in the walk. The new confirmations (approve request, go live, publish prices) each appeared once and said what would happen; none repeated or nagged. Step-up was asked once (saving bank details) and not for anything else, as designed.

import { execFileSync } from 'node:child_process';
import { join } from 'node:path';

/** Creates two fresh enrolled owners with the API's e2e script (refuses outside test and ci) and hands them over. */
export default function globalSetup(): void {
  const apiDir = join(__dirname, '..', '..', 'api');
  const create = (...args: string[]) =>
    execFileSync('pnpm', ['exec', 'tsx', 'scripts/e2e-staff.ts', ...args], { cwd: apiDir, env: { ...process.env, APP_ENV: process.env.APP_ENV ?? 'test' }, encoding: 'utf8' });
  process.env.E2E_STAFF = create();
  process.env.E2E_STAFF_2 = create();
  process.env.E2E_STAFF_3 = create();
  process.env.E2E_STAFF_4 = create();
  process.env.E2E_STAFF_5 = create();
  process.env.E2E_STAFF_6 = create();
  process.env.E2E_STAFF_7 = create();
  process.env.E2E_STAFF_8 = create();
  process.env.E2E_STAFF_9 = create();
  // Template editors: one who can also put wording into use, one who can only read and draft (templates.spec.ts).
  process.env.E2E_STAFF_10 = create('--permissions', 'templates.template.read,templates.template.manage,templates.template.publish');
  process.env.E2E_STAFF_11 = create('--permissions', 'templates.template.read,templates.template.manage');
  // Complaints register (complaints.spec.ts): slot 12 holds every permission; slot 13 can only read.
  process.env.E2E_STAFF_12 = create();
  process.env.E2E_STAFF_13 = create('--permissions', 'complaints.complaint.read,common.table.use');
  // Automations (automations.spec.ts): an owner.
  process.env.E2E_STAFF_14 = create();
  // Waiting list offers (waitlist.spec.ts): an owner.
  process.env.E2E_STAFF_15 = create();
  // Key dates calendar (key-dates.spec.ts): an owner.
  process.env.E2E_STAFF_16 = create();
  // Checkout with the payment simulator (checkout.spec.ts): an owner.
  process.env.E2E_STAFF_17 = create();
  // Customer area and payment links (customer-area.spec.ts): an owner.
  process.env.E2E_STAFF_18 = create();
  // Funnel and report builder (reports.spec.ts): an owner.
  process.env.E2E_STAFF_19 = create();
  // Staff start page (dashboard.spec.ts): an owner.
  process.env.E2E_STAFF_22 = create();
  // Trip lists (trip-lists.spec.ts): an owner.
  process.env.E2E_STAFF_24 = create();
  // Changes to a booking after its deposit (booking-amendment.spec.ts, task 6.3): an owner.
  process.env.E2E_STAFF_23 = create();
  // General rehearsal of the whole customer journey (rehearsal.spec.ts): an owner.
  process.env.E2E_STAFF_26 = create();
  // Accessibility and performance of the public site (public-site-quality.spec.ts): an owner.
  process.env.E2E_STAFF_28 = create();
  // Security headers and the page policy with the panel signed in (security-headers.spec.ts, task 8.5): an owner.
  process.env.E2E_STAFF_29 = create();
  // Payment gateway accounts in the panel (admin-gateways.spec.ts, task 4.1): an owner.
  process.env.E2E_STAFF_30 = create();
  // Supplier payments, recorded and voided in the panel (supplier-payments.spec.ts, task 6.2): an owner.
  process.env.E2E_STAFF_31 = create();
  // Two-step verification and session lists (two-factor.spec.ts, task 10.3): an owner.
  process.env.E2E_STAFF_32 = create();
  // Instant booking confirmed on the simulator's payment (instant-booking.spec.ts, task 10.4): an owner.
  process.env.E2E_STAFF_33 = create();
  // The language switch in the panel (locale-switch.spec.ts, task 12.1): an owner.
  process.env.E2E_STAFF_34 = create();
  // Custom email templates, a rule that sends one, and the test send to yourself (custom-templates.spec.ts, task 12.2): an owner.
  process.env.E2E_STAFF_35 = create();
  // The gateway setup assistant (admin-gateway-wizard.spec.ts, task 13.1b): two owners, one per test.
  process.env.E2E_STAFF_36 = create();
  process.env.E2E_STAFF_37 = create();
  // The race form's linked country, city, time zone and date (race-form-geo.spec.ts, task 14.2): an owner.
  process.env.E2E_STAFF_38 = create();
  // The owner features races on the home page (featured-races.spec.ts, task 15.1): an owner.
  process.env.E2E_STAFF_39 = create();
  // Race images and the video facade on the public site (race-media.spec.ts, task 15.2c): an owner.
  process.env.E2E_STAFF_40 = create();
  // Race images in the panel (race-media-admin.spec.ts, task 15.2b): an owner, and a reader who may look but not change.
  // A sign-in code works once, so each test of that spec has its own owner.
  process.env.E2E_STAFF_41 = create();
  process.env.E2E_STAFF_42 = create('--permissions', 'catalogue.race.read,common.table.use');
  process.env.E2E_STAFF_43 = create();
  process.env.E2E_STAFF_44 = create();
  process.env.E2E_STAFF_45 = create();
  // Stock pools in the panel (stock-pools.spec.ts, task 16.2): two owners, one per test.
  process.env.E2E_STAFF_50 = create();
  process.env.E2E_STAFF_51 = create();
  // The hotel picker by race city and hotel names on rooms (hotel-picker.spec.ts, task 16.5): an owner.
  process.env.E2E_STAFF_65 = create();
  // Duplicate a package in the same edition (package-duplicate.spec.ts, task 16.4): an owner.
  process.env.E2E_STAFF_75 = create();
  // The race extras catalogue in the panel (extras-catalogue.spec.ts, task 16.1b): an owner per test.
  process.env.E2E_STAFF_70 = create();
  process.env.E2E_STAFF_71 = create();
  // The package page in steps (package-setup.spec.ts, task 16.3): two owners (one per test), and a member of staff who may see prices only.
  process.env.E2E_STAFF_80 = create();
  process.env.E2E_STAFF_81 = create('--permissions', 'catalogue.race.read,catalogue.package.read,pricing.priceVersion.read');
  process.env.E2E_STAFF_82 = create();
  // The race story and the edition itinerary in the panel (race-story.spec.ts, task 17.2): an owner per test.
  process.env.E2E_STAFF_92 = create();
  process.env.E2E_STAFF_93 = create();
  // Race collections in the panel (race-collections.spec.ts, task 17.3): an owner per test.
  process.env.E2E_STAFF_94 = create();
  process.env.E2E_STAFF_95 = create();
  // The new home page (home-page.spec.ts, task 17.5): an owner.
  process.env.E2E_STAFF_96 = create();
  // The new race page (race-page.spec.ts, task 17.6): an owner per test.
  process.env.E2E_STAFF_98 = create();
  process.env.E2E_STAFF_99 = create();
  // API documentation in the panel (api-docs.spec.ts, task 18.1): an owner.
  process.env.E2E_STAFF_181 = create();
  // Fixes from the admin audit (race-media-admin.spec.ts, public-purge.spec.ts, task 19.2): an owner each.
  process.env.E2E_STAFF_192 = create();
  process.env.E2E_STAFF_193 = create();
  // The admin menu and page header (admin-menu.spec.ts, task 19.1): owners (one per test: a code can be used once), and slot 1912,
  // a user who may only read complaints.
  process.env.E2E_STAFF_1911 = create();
  process.env.E2E_STAFF_1912 = create('--permissions', 'complaints.complaint.read,common.table.use');
  process.env.E2E_STAFF_1913 = create();
  process.env.E2E_STAFF_1914 = create();
  process.env.E2E_STAFF_1915 = create();
  // The confirmation dialog in a real browser (race-media-admin.spec.ts).
  process.env.E2E_STAFF_1916 = create();
  // Bank details in the bank transfer setup and a transfer recorded from the booking (bank-transfer-setup.spec.ts, task 19.4): an owner.
  process.env.E2E_STAFF_194 = create();
  // The go-live checklist from blocked to visible on the website (go-live.spec.ts, task 19.5): an owner.
  process.env.E2E_STAFF_195 = create();
  // The search at the top of the panel (global-search.spec.ts, task 19.3): an owner, and slot 1932, a user who may only read races.
  process.env.E2E_STAFF_1931 = create();
  process.env.E2E_STAFF_1932 = create('--permissions', 'catalogue.race.read');
  // The package editor with one main action (package-editor.spec.ts, task 19.6): owners, one per test (a code works once).
  process.env.E2E_STAFF_1961 = create();
  process.env.E2E_STAFF_1962 = create();
  process.env.E2E_STAFF_1963 = create();
  // Publishing from the bar (task 19.6, review round 1): an owner who sets the trip up (1965), a non-owner who may publish
  // prices and is asked for the authenticator code (1964), and one who may only read prices (1966).
  process.env.E2E_STAFF_1964 = create('--permissions', 'catalogue.race.read,catalogue.package.read,pricing.priceVersion.read,pricing.priceVersion.manage,pricing.priceVersion.publish');
  process.env.E2E_STAFF_1965 = create();
  process.env.E2E_STAFF_1966 = create('--permissions', 'catalogue.race.read,catalogue.package.read,pricing.priceVersion.read');
  // The booking summary and the customer page (admin-booking-summary.spec.ts, task 19.7): an owner, and slot 1972, a user who
  // may read bookings but not customers or payments.
  process.env.E2E_STAFF_1971 = create();
  process.env.E2E_STAFF_1972 = create('--permissions', 'bookings.booking.read');
  // A late race answer on the package page (package-late-race.spec.ts, task 19.fix-5): an owner.
  process.env.E2E_STAFF_1973 = create();
  // The package page when a read is refused or fails (package-reads-fail.spec.ts, task 19.fix-5): owners 1974 and 1976 (a code
  // can be used once), and slot 1975, a user who may manage packages, stock and hotels but not read races.
  process.env.E2E_STAFF_1974 = create();
  process.env.E2E_STAFF_1976 = create();
  process.env.E2E_STAFF_1975 = create('--permissions', 'catalogue.package.read,catalogue.package.manage,catalogue.inventory.manage,catalogue.hotel.manage');
  // The New trip assistant (new-trip.spec.ts, task 19.9): owners, one per test (a code works once).
  process.env.E2E_STAFF_1991 = create();
  process.env.E2E_STAFF_1992 = create();
  process.env.E2E_STAFF_1993 = create();
  process.env.E2E_STAFF_1994 = create();
  // New trip follow-ups (new-trip.spec.ts, task 19.fix-6): owners.
  process.env.E2E_STAFF_1995 = create();
  process.env.E2E_STAFF_1996 = create();
  process.env.E2E_STAFF_1997 = create();
  // The supporter's free price and missing prices named (new-trip.spec.ts and package-editor.spec.ts, task 19.fix-9): owners.
  process.env.E2E_STAFF_1998 = create();
  process.env.E2E_STAFF_1999 = create();
  process.env.E2E_STAFF_1967 = create();
  // A supporter price emptied stays empty (package-editor.spec.ts, review of 19.fix-9): an owner.
  process.env.E2E_STAFF_1968 = create();
  // A supporter price deleted with nothing in force stays empty after a reload (package-editor.spec.ts): an owner.
  process.env.E2E_STAFF_1969 = create();
  // Paying inside the site with the payment simulator (embedded-checkout.spec.ts, task 20.1): an owner.
  process.env.E2E_STAFF_2010 = create();
  // Stripe's embedded payment page under its real policy, Stripe.js replaced (embedded-stripe.spec.ts, task 20.3): an owner.
  process.env.E2E_STAFF_2030 = create();
  // The fallback when the payment form does not load, and every way back (embedded-fallback.spec.ts, task 20.4): an owner.
  process.env.E2E_STAFF_2040 = create();
  // Redirects from the content manager (redirects.spec.ts, task 21.5): not an owner, so the step-up prompt appears.
  process.env.E2E_STAFF_2150 = create('--permissions', 'content.content.read,content.redirect.manage');
  // A race whose address changes (redirects.spec.ts): an owner.
  process.env.E2E_STAFF_2151 = create();
  // Task 22.3: someone who writes drafts, someone who publishes, and an owner to set the page up.
  process.env.E2E_STAFF_2230 = create('--permissions', 'content.content.read,content.content.manage');
  process.env.E2E_STAFF_2231 = create('--permissions', 'content.content.read,content.content.manage,content.content.publish');
  process.env.E2E_STAFF_2232 = create();
  // Moving the dates of a package with a booking (package-move-dates.spec.ts, task 22.1): an owner.
  process.env.E2E_STAFF_2210 = create();
  // Signing out that the server refuses, then accepts (sign-out-and-unsubscribe.spec.ts, task 22.6): an owner.
  process.env.E2E_STAFF_2260 = create();
  // The "New race" card while the list of races loads (race-form-geo.spec.ts, task 22.9): an owner.
  process.env.E2E_STAFF_2290 = create();
  // The switches a live site needs (live-site-switches.spec.ts, task 23.7): an owner.
  process.env.E2E_STAFF_2370 = create();
  // Forms before the page's scripts (forms-before-scripts.spec.ts, task 23.10): the second step of sign-in and the payment
  // gateways (owners), and someone who manages redirects, so the authenticator code is asked for.
  process.env.E2E_STAFF_2310 = create();
  process.env.E2E_STAFF_2311 = create('--permissions', 'content.content.read,content.redirect.manage');
  process.env.E2E_STAFF_2312 = create();
}

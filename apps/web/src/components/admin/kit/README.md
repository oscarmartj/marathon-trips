# Admin kit

Small, stable building blocks for the staff panel (task 19.1). Import from `@/components/admin/kit`. Every string comes from
`en-AU.admin.json` through `t()`; colours only from the brand variables; no price or total is ever worked out here.

| Component | Use | Server or client |
|---|---|---|
| `PageHeader` | Breadcrumb, the one `h1` (the record's name), a one-line purpose, a `StatusBadge`, at most one primary `action`. `AdminPage` renders it: pass `crumbs`, `status` and `action` to `AdminPage` instead of using it directly. | server |
| `SectionCard` | A titled block: `h2`, optional `help`, `actions`, `badge`; `collapsible` makes it a native disclosure. The title may be a link. | server |
| `FormField` | Label, hint, error and "(optional)" around any control: `<FormField label="Name">{(p) => <input {...p} />}</FormField>`. Mark the exceptions optional, not the rule with an asterisk. | either |
| `StatusBadge` | Tone (`neutral`, `good`, `attention`, `bad`) plus a shape, so colour is never the only cue. `entityStatus(kind, value)` gives tone and plain-words label for a race, edition, package sale status, booking, quote or complaint. | either |
| `ConfirmDialog` | The modal question (native `<dialog>`: focus moves in, Escape cancels, focus returns). Moved here from `race-media`. | client |
| `ConfirmButton` | A danger button that opens a `ConfirmDialog`; `onConfirm` runs only after "Confirm". It closes the dialog first, so an authenticator prompt raised by the call is never hidden behind it. Return an error message to show it beside the button. | client |
| `Toast` | One polite live region per page; change `message`. `tone="error"` is an alert. | client |
| `EmptyState` | What an empty list is for, and the one thing to do first. | server |

## Rules

- Anything that deletes, revokes, withdraws or archives goes through `ConfirmButton` or `ActionButton danger` (which uses it).
  `kit.test.tsx` fails if a file sends a `DELETE` without one of them. Confirmation does not replace an authenticator code where
  the API asks for one.
- No forced capitals: headings in the panel are not upper-cased.
- Record names in the header come from `lib/admin-records-panel.ts` (server reads of the existing detail endpoints); a failed
  read falls back to the generic title.
- The menu lives in `lib/admin-nav.ts` (groups, permissions, modules). Add a page there, and in `linkedOnlyRoutes` if it has no
  menu entry; `lib/admin-nav.test.ts` fails when a page under `app/admin/(panel)` is in neither.

# PharmaTrack -- Project Handoff Summary

**Purpose of this document:** a full context handoff so a new chat can continue this project without re-explaining everything. Add this file to the Project's Context section (the `+` button) so every future chat in this project can reference it. Last refreshed: 2026-12-05 (after the UI/UX and wording pass was tested and confirmed working by the user).

---

## Project Basics

- **Stack**: Node.js + Express + MySQL 8.0 (Aiven Cloud). Frontend is plain HTML/CSS/JS (Live Server on 127.0.0.1:5500 locally).
- **DB**: `defaultdb` at `pharma-track-jasonmontes2004-d52d.e.aivencloud.com:26087`, user `avnadmin`
- **Local working path**: `C:\Pharma_Track_Final_Defense\v1-main` (this is the ACTIVE path Claude edits. Always confirm this, not a stale duplicate)
- **Git repo folder** (synced via robocopy before commit): `C:\Pharma_Track_Final_Defense\pharmatrack-repo`
- **Older reference snapshot**: `C:\Pharma_Track_Final_Defense\pharmatrack-repo-8-11-26`
- **GitHub repo**: `pharma-track-ph/v1` -- **private**, Claude cannot view it directly via web browsing. Claude can only read/edit local files via the Filesystem connection.
- **Deployed**: `https://pharma-track-ph.onrender.com` (Render, auto-deploy on push)
- **Run server locally**: `cd C:\Pharma_Track_Final_Defense\v1-main\backend && node server.js`
- **Sync to git repo before commit**: `robocopy "C:\Pharma_Track_Final_Defense\v1-main" "C:\Pharma_Track_Final_Defense\pharmatrack-repo" /E /XD node_modules .git`
- **Roles**: cashier (shown as "Pharmacist") < admin ("Admin") < super_admin ("Owner"). Manager approvals use the approver's 6-digit ID number.

**Known filesystem quirk**: exact-match edits (`str_replace`/`edit_file`) containing em-dashes or box-drawing characters in comments can fail to match. **Use plain ASCII in old_str/new_str anchors** when editing `pos.css`/`pos.js`. Multi-line anchors work when the whitespace is exact.

---

## Major Features Already Built (all working)

1. **Core inventory/POS/reports system** -- products, Item No. entries (restock batches, FEFO), checkout, expiry blocking, low-stock alerts
2. **Role-based access control** -- Pharmacist < Admin < Owner, hierarchical checks
3. **Void / Partial Void** -- session-scoped, manager approval required for Pharmacists, blocked once the order's cash session is closed
4. **Cash Register system** -- Open Register / Cash in / Cash out / Close Register, manager approval for Pharmacists, variance calculation
5. **Barcode system** -- CODE128 barcodes (JsBarcode); camera scanning in POS via ZXing with explicit format hints and `TRY_HARDER: true`
6. **Scan confirmation** -- 2 consecutive matching decoded frames before a scan is accepted
7. **JotForm AI Agent** -- medicine-suggestion widget on the POS page only
8. **Audit Logs** -- readable role labels and entity names; IP address column not shown (data still stored)
9. **Reports** -- Expired Inventory lookback filters, Void Report date filters matching Sales Report
10. **CSV Bulk Upsert fix** -- matches on BOTH batch_number AND expiry_date
11. **Cart persistence** -- sessionStorage, survives page navigation in the same tab
12. **Responsive CSS techniques** -- see `PharmaTrack_Responsive_CSS_Standard.md`
13. **Collapsible sidebar with hamburger** -- one mobile breakpoint (`--bp-mobile: 900px`, literal 900px in every media query), drawer on mobile
14. **Partial void default** -- the quantity box starts at the most that can be removed; rows at the maximum are highlighted (`.pv-at-max`) with a short hint
15. **POS redesign** -- search-only entry (no category dropdown, no product grid; the barcode scan is picked up automatically), roomier cart rows, Transaction Details panel with payment, Change and buttons pinned to the bottom, empty-cart prompt, larger fonts, Tax Exempt tag kept
16. **Normal Confirm/Cancel dialogs** for Void and Partial Void (type-CONFIRM stays only where it was meant to stay, for example Dismiss Sale)
17. **Confirm checkout and receipt per-item labels** -- `Money.splitDeductions` and `Money.itemNotes` (display only; receipt math, VAT and SC/PWD computation are unchanged)
18. **Enter in Amount Paid** runs the same checks as the Checkout button and opens Confirm checkout (guarded against key repeat and double open)
19. **UI/UX and wording pass** (2026-12-05, tested, no issues found) -- see the sections below

---

## UI/UX and wording pass: what was done

Groups, in order: (1) shared tokens and styles in `global.css`; (2) shared wording in `main.js` and `offlineSync.js`; (3) Users and Backup; (4) Forecasting and Inventory; (5) Audit Log, Reports, Login, Dashboard; (6) POS wording plus removal of the unused `.pos-category-filter` CSS; (7) remaining sentence-case labels and button text.

### Shared design tokens and classes (`frontend/css/global.css`)
- Badge text: `--badge-success-text`, `--badge-danger-text`, `--badge-muted-text`, `--badge-info-text` (dark mode overrides them back to the bright colors)
- `--placeholder` (4.5:1 or better), `--focus-ring`
- Spacing and type: `--space-1` to `--space-5` (4, 8, 12, 16, 24px), `--text-sm` (0.875rem), `--tap-min` (40px)
- Sidebar: section labels 0.72rem at 78% white, links 92% white
- One global `:focus-visible` ring, written with `:where()` so a component's own ring still wins
- `@media (pointer: coarse)`: `.btn`, `.btn-icon`, `.kebab-trigger` are at least 40px high (icon and kebab buttons 40px wide)
- `@media (max-width: 900px)`: `.table` cells use `--text-sm`
- `.state-msg`: shared loading and empty message (used by the Partial Void window's loading text)
- Select dropdown arrow fixed (the SVG `xmlns` text had been corrupted, so the arrow was never drawn)
- Dark mode already exists as a `body.dark-mode` block of variable overrides in `global.css`

### Approved terminology list (one term per concept)
1. Roles: **Pharmacist**, **Admin**, **Owner**
2. **Sign in / Sign out** in all text people read. The stored audit action code `LOGIN` is unchanged.
3. Failures start with **"Could not..."** and say what to do next. No "Something went wrong".
4. No "please", no "successfully", no "!".
5. **Loading...** is written with one ellipsis character.
6. **Delete** = permanent. **Remove** = gone from the list, record kept. **Deactivate** = user accounts only.
7. **Sentence case** for titles, buttons and labels.
8. **Item No.** is the main term for one restock entry. "Restock batch(es)" appears only in explanatory text.
9. **"Order #" and "Transaction No."** both stay as they are (declined by the user).
10. **"Void a transaction"** is the POS button; **"Pending Sales"** keeps its name (other messages refer to it by that name).

Safety-critical wording (expired products, voids, deletions, role changes, register close, sign-out blocks, approvals, medicine information) and the type-CONFIRM text were not changed. Server messages, audit log content and stored values were not changed.

### Resolved / Left / Declined
| Item | Status |
|---|---|
| V1 badge contrast, V2 sidebar contrast, V3 touch targets, V4 focus ring, V6 placeholder contrast, V10 mobile table font, V14 select arrow | Resolved, tested |
| V5 unused `.pos-category-filter` CSS | Resolved, tested |
| V9 button/badge color meaning, V11 peso and date formats | Resolved by review, no change needed |
| V12 loading/empty state | Resolved (`.state-msg`) |
| V13 POS right panel spare space | No issue reported in testing |
| P1 wording (please, successfully, "!", log in, "Loading...", "Something went wrong") | Resolved, re-checked in all pages |
| P2 sentence case on dialog titles, buttons, tabs and headings | Resolved for the listed strings |
| "Order #" vs "Transaction No." | Declined by the user |
| V7 remaining Title Case labels, V8 per-page numbers moved to tokens | Left (see postponed) |
| Forgot Password buttons ("Send Code", "Verify Code", "Reset Password") | Left on purpose |

### Postponed findings
- Title Case status names and field labels: "Low Stock" (header alert, badge, KPI), "Low Stock Threshold", "Cash Sales", "Opening Cash", "Expected in Drawer", "Items Sold:", "Cash In / Cash Out" labels inside Reports, "Register is Closed". Not changed because they name data fields and status values used in many places.
- Forgot Password button case ("Send Code", "Verify Code", "Reset Password"): change together once that flow is confirmed on the live site.
- "Pending Sales" in sentence case (needs `main.js`, `pos.js` and the sign-out warning changed together).
- Moving per-page spacing and font numbers onto the new `--space-*` and `--text-*` tokens (tokens exist; only the new rules use them).
- `pos.js` still has `document.getElementById('pos-category-filter')` (returns null; dead code).
- Optional rewording: the toast "...enter the expiry date and quantity for the new Item No., then add it."

---

## NEXT BATCH (queued, not started): skeleton loading screens and dark mode

The user's brief for this batch: Step 0 is review and plan only (no edits), using the `frontend-design` and `unslop` skills. It asks for a Resolved/Left/Declined report, a missed-items review, an unslop second pass, a skeleton loading plan (one shared component, no layout shift, aria-busy plus one visually hidden label per region, reduced-motion fallback, 150 to 300 ms delay before showing), a dark mode audit (what exists, hard-coded colors, third-party elements), before/after mockups, then waiting for approval. Questions to put to the user one at a time: dark mode trigger (device setting, manual toggle or both; where it lives), receipt and print stay light, third-party elements (JotForm bubble, camera scanner, chart libraries), skeleton scope, and the semantic color palette with contrast ratios. Scope limits are the same as the UI/UX pass (no business logic changes, safety-critical wording stays exact, keep the POS ancestor safety net, the redesigned POS and the shared modal system).

---

## History: POS page layout bug (resolved, kept for the lessons)

The old POS issue (cart panel and Payment Method looked cramped or overlapping on a smaller monitor; Void button overlapping the JotForm widget) was superseded by the POS redesign (product grid removed, cart-first layout, payment pinned to the bottom of the right panel). The fixes that held: removing `align-items:start` from `.pos-layout`; adding `min-height:0` on `.pos-fixed-height`; and the ancestor safety net (`body.pos-page`, `.app-container`, `.main-wrapper` capped at `100dvh` with `overflow:hidden`). Details are in `PharmaTrack_Responsive_CSS_Standard.md`.

---

## Current status (2026-12-05)

- The UI/UX and wording pass (groups 1 to 7) and the Enter-in-Amount-Paid change were tested by the user with no issues found.
- No backend file changed in this pass, so no server restart was needed.
- Not confirmed in this chat: the robocopy to `pharmatrack-repo`, the git commit and push, and a Render deploy. Older open items: real-browser re-checks of earlier fixes, Forgot Password on live, optional DB cleanup, DFD/flowchart fixes, the XSS escaping gap.

---

## Working style notes for continuity

- Ask clarifying questions **one at a time, in the chat**, with lettered options, a recommendation and how many remain. Wait for the answer before the next.
- Show visuals before design decisions. Wait for an explicit "start" or "yes" before coding. Discuss first, then edit; never change the whole app in one step.
- Be honest about what was and was not verified (the cloud sandbox has no real browser and no MySQL).
- Work in one logical group at a time; after each group list the files changed, what to check on desktop (small and large window) and mobile, and which DevTools Computed-tab values to read.
- Do not update these context files until the user confirms the changes are tested and working.
- Exact PowerShell restart commands after backend changes:
  ```powershell
  Get-Process node | Stop-Process -Force
  cd C:\Pharma_Track_Final_Defense\v1-main\backend
  node server.js
  ```
- Organization writing style (system instructions): refer to the company as "Black Box Consulting" if relevant, no em dashes in client-facing writing. Not directly relevant to this technical work.

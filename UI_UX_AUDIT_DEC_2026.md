# Ledgr Full UI/UX Audit — December 2026

**Repository:** `gremu-ship-it/Ledgr-react`  
**Audit branch:** `redesign/modern-financial-institution`  
**Audit date:** 20 December 2026  
**Purpose:** Establish a reliable application-wide baseline before further visual redesign work.

## 1. Audit method and limits

This is a source-level application audit of the current redesign branch. It includes the route map, application shell, theme implementation, design tokens, shared UI components, and representative screens from the core accounting, reporting, tax, banking, inventory, payroll, POS, construction, healthcare, manufacturing, administration and partner workspaces. Existing UX/accessibility review documents were also checked against current source.

Repository inventory at audit time:
- 1,082 files under `src/`.
- 248 TSX component files.
- 191 TSX page files (including test files and nested vertical pages).
- 152 route declarations in `src/App.tsx`, with no duplicate literal route paths detected.
- Major component domains include dashboard, layout, reports, billing, POS, healthcare and construction.

**Important limitation:** This is not a claim that every route has been manually exercised in a real browser. The GitHub source connection does not provide a reliable interactive browser session for signing in and inspecting every screen at desktop, tablet and mobile sizes. Runtime visual QA, screen-reader checks and tenant-specific theme verification remain explicit validation steps before approval.

## 2. Executive assessment

The product has substantial functional depth, but its visual system is fragmented. The current redesign changed the global colour scale and sidebar appearance without establishing consistent page composition and reusable visual components across the many existing screens. Several pages still define their own layout, table, form, badge and modal styling directly in Tailwind classes.

The key issue is therefore not simply the choice of blue. Ledgr needs a coherent visual system and a deliberate migration of its existing screens onto that system.

The previous redesign passes should not be treated as complete. In particular, a few CSS and class changes are too subtle to create a clearly different workspace, and some new selectors do not attach to the actual generic dashboard root.

## 3. Findings by priority

### P0 — Resolve brand-theme ownership before applying the palette

- `src/index.css` defines the institutional blue brand scale.
- `src/hooks/useBrandTheme.ts` applies the selected business's stored `brand_color` to the global `--color-brand-*` CSS variables.
- `src/partner/usePartnerTheme.ts` can also apply a partner's primary colour to those same global variables.
- Consequently, changing the default brand scale does not guarantee that a signed-in business will display the Ledgr blue palette. A saved tenant colour can replace it at runtime.
- The partner-theme comment says business branding should win inside the app shell, but both hooks write the same root variables; precedence should be made explicit and tested.

**Recommendation:** Separate Ledgr's product UI identity from tenant branding. Keep the app chrome and interaction states on the Ledgr blue/grey system. Apply tenant branding selectively to business identity, report/document outputs and explicitly branded areas. If full white-labelling is required, define a documented theme hierarchy and contrast-safe override rules rather than allowing competing hooks to overwrite global tokens.

### P1 — Build a real shared design system

Evidence:
- The component tree contains many feature-specific component groups, while the shared `src/components/ui` area is comparatively small.
- The shared `Button` primitive is used in some areas, but many screens still construct buttons, fields, cards, status badges and dialogs inline.
- Core pages such as Accounts, Income, Expenses, Invoices, Assets, Products, Settings and Contacts contain large amounts of page-local styling.
- The same interaction types therefore vary in corner radius, spacing, borders, typography, hover states and colour treatment.

**Recommendation:** Establish reusable, documented primitives before broad page restyling:
1. Application/page header and breadcrumb pattern.
2. Section heading and toolbar.
3. KPI/summary card and metric row.
4. Data table with consistent headers, numeric alignment, row density, pagination and empty/loading/error states.
5. Filter/search/action bar.
6. Form field, select, date input, validation and help text.
7. Modal/drawer and confirmation dialog.
8. Status badge, alert and inline feedback.
9. Primary, secondary, destructive and quiet action hierarchy.

Do not replace semantic status colours with blue. Green, amber and red should retain their meaning for success, pending and errors.

### P1 — Dashboard redesign is incomplete and inconsistently attached

- The dashboard is not one component: it has a desktop generic dashboard, a separate mobile dashboard, and specialized construction, manufacturing and healthcare dashboards.
- The desktop generic dashboard uses a five-KPI row, income/expense chart, cash-flow panel, recent transactions, tax remittance and additional modules. These need a coherent information hierarchy, not just new card colours.
- The generic dashboard root currently has `className="space-y-6"` with `data-testid="executive-hub-dashboard"`; it does not carry the `.ledgr-dashboard` class targeted by some of the new CSS.
- The featured KPI card still contains white-text/white-badge utility classes even though its revised background is pale blue. That creates a contrast/style mismatch.
- The mobile dashboard is a separate rendering path and will not inherit all desktop component changes.

**Recommendation:** Design desktop and mobile dashboard layouts as coordinated variants of one visual system. Attach styling to real component boundaries, correct the featured KPI text treatment, and define hierarchy for summary, exceptions, cash flow, trends and recent activity.

### P1 — Workspace background and page surfaces are not consistently controlled

- The new app-shell/workspace background is applied in `AppLayout`.
- Several page roots still set their own backgrounds. For example, `Reports.tsx` defines its own `bg-gray-50` page surface and constrained inner container.
- This means a global workspace background can be hidden or diluted by individual page wrappers.
- The same problem will occur wherever page-local background, padding or max-width utilities conflict with the shell.

**Recommendation:** Define a page-shell contract: the app owns the canvas and content width; each page owns its content sections. Remove redundant page-level canvas wrappers only after checking their intended full-width and print behaviour.

### P1 — Colour use remains inconsistent across modules

Representative source inspection found mixed green/emerald, blue, purple, indigo, slate and neutral palettes in accounting, reconciliation, inventory, payroll and specialized verticals. Some of these are legitimate semantic or domain colours; others are historical brand treatments.

Examples include:
- Reconciliation uses blue, indigo and emerald accents in the same workflow.
- Product/account classifications use multiple categorical colours.
- Payroll and manufacturing use independent green/grey status treatments.
- Some chart and progress colours are hard-coded hex values rather than semantic design tokens.

**Recommendation:** Introduce semantic tokens for brand action, information, success, warning, danger, neutral surfaces, borders, chart series and data categories. Audit hard-coded values and retain them only where the meaning is intentional. Charts need a defined, accessible series palette.

### P1 — Tables and financial data need a consistent accounting presentation

Core financial pages use dense tables and inline row actions. This is appropriate for accounting software, but the treatment should be consistent:
- Right-align amounts and totals; align decimal places and currency display.
- Distinguish debit/credit and opening/closing balances clearly.
- Standardize header hierarchy, row height, hover/selected state, sticky headers where useful, pagination and filter placement.
- Make horizontal overflow deliberate on narrow screens; do not shrink important financial figures until unreadable.
- Ensure empty, loading, error and permission-limited states have consistent layouts.
- Preserve print/export-specific layouts for reports and invoices.

### P1 — Forms and transaction workflows need a unified pattern

Income, expenses, invoices, chart of accounts, tax configuration, assets, contacts, banking and payroll each contain substantial form or modal workflows. They are not all built from one shared form system.

**Recommendation:** Standardize labels, required indicators, field spacing, inline help, validation placement, error summary, disabled/loading states, footer actions and modal/drawer sizing. Keep workflows and business rules unchanged. Any change to form composition must be tested against existing validation and save behaviour.

### P1 — Mobile and specialized workspaces require separate audit tracks

The product includes distinct POS, healthcare, construction and manufacturing experiences, in addition to the general accounting workspace. These are not safely redesigned by changing generic CSS alone.

**Recommendation:** Apply common typography, surfaces, controls, spacing and accessibility tokens across all workspaces, while preserving each vertical's task-specific information architecture. Validate touch targets, safe areas, landscape tablet layouts, keyboard behaviour and dense operational screens separately.

### P2 — Dark mode requires explicit compatibility checks

The stylesheet contains broad `.dark` overrides for utility classes and separate dark-mode component rules. New custom classes and hard-coded colours do not automatically receive equivalent dark-mode treatment.

**Recommendation:** Every new semantic surface, border, text and status token must have a tested dark-mode value. Do not rely on global selectors to infer all custom component states.

### P2 — Existing accessibility work must be preserved and revalidated

The repository includes an accessibility report and prior fixes for focus visibility, skip links, semantic tables, live regions, touch targets, keyboard handling, reduced motion and forced-colour support. Those documents are useful baselines, but they are dated and do not prove that the current redesign branch still passes all checks.

**Recommendation:** Preserve keyboard/focus behaviour and semantic markup. Re-run automated accessibility checks and manually verify keyboard-only flows, screen-reader labels, 200% zoom, contrast in light/dark modes and reduced-motion behaviour.

### P2 — Existing UX review documents are historical, not current sign-off

`UI_UX_REVIEW.md` and `UI_UX_FIXES_APPLIED.md` contain valuable earlier findings and remediation notes, but they predate the current branch and include references to a different implementation branch. Their claims must be checked against current source and current tests before being treated as completed work.

## 4. Proposed redesign architecture

### Foundation
- Product identity: institutional blue, slate grey, white and a cool-grey workspace.
- Typography: consistent sans-serif hierarchy with restrained weights and predictable numeric typography.
- Geometry: compact, consistent radii; minimal shadow; clear borders.
- Density: professional accounting density, not oversized consumer-finance cards.
- Colour: blue for primary actions and selected states; semantic status colours retained.
- Accessibility: WCAG AA contrast targets, visible focus, keyboard support and reduced motion.

### Shared shell
- Dark slate sidebar with consistent active/hover/focus states.
- Clean white header with business context and utility actions.
- Cool-grey application canvas.
- Consistent content width, page gutters and responsive breakpoints.
- Clear page title, context, primary action and secondary toolbar hierarchy.

### Screen families
1. Dashboard and operational overview.
2. Lists and registers (invoices, income, expenses, assets, contacts, employees, products).
3. Transaction entry and editing workflows.
4. Accounting ledgers and reconciliation.
5. Reports and compliance.
6. Configuration and administration.
7. Specialized workspaces: POS, healthcare, construction and manufacturing.

Each family should have a reference layout before its individual screens are migrated.

## 5. Implementation sequence after audit approval

1. **Theme and token foundation:** resolve brand precedence, semantic tokens, light/dark surfaces and typography.
2. **Shared components:** page shell, headers, cards, tables, forms, badges, alerts and modals.
3. **Core accounting screens:** dashboard, income, expenses, invoices, accounts, journals, banking/reconciliation and assets.
4. **Reports and compliance:** standardize report controls, headers, tables, print and export behaviour.
5. **Inventory, payroll and organisation:** migrate lists and transaction workflows.
6. **Specialized verticals:** POS, healthcare, construction and manufacturing.
7. **Responsive and accessibility remediation:** desktop, tablet, mobile, keyboard, contrast and dark mode.
8. **Verification and staging review:** run the full project verification suite and test representative workflows on staging.

## 6. Regression and release safeguards

The redesign is presentation-only unless a separately approved defect requires otherwise. Do not alter:
- Accounting postings, debit/credit rules, balances or calculations.
- VAT, PAYE, WHT, CIT, FBT or other tax rules.
- Permissions, roles, plan gates or tenant isolation.
- Supabase schema, migrations, RLS or RPC contracts.
- Offline queues, reconciliation logic, invoice/payment correction flows or audit logging.
- Existing URLs, route behaviour, translations or report exports.

Required checks before the redesign is accepted:
- `npm run verify` (typecheck, lint, tests, release tests and build).
- Visual review at desktop, tablet and mobile breakpoints.
- Light and dark mode.
- Default Ledgr theme, business custom branding and partner-branded context.
- Loading, empty, error, success and permission-restricted states.
- Representative read/write workflows on a confirmed staging Supabase project only.
- Confirm no production deployment or database writes occurred.

## 7. Current conclusion

The current redesign branch is a preliminary styling experiment, not a complete visual redesign. The highest-leverage correction is to resolve theme ownership and establish shared UI components before migrating screens. This audit should be the baseline for that work; implementation should proceed in the sequence above, with each screen family reviewed in staging before moving on.

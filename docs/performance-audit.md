# Performance audit: app, admin console, partner console

Audit date: 2026-11-30. Stack: Next.js 14.2 (App Router), React 18, Supabase (`@supabase/ssr`), Tailwind 3, no data-fetching library (no SWR / React Query).

This file is a work plan for an AI coding agent. Each task is self-contained: do them one at a time, in order, and commit after each. Read the "Rules for every task" section first.

---

## Already done (do not redo)

Commits `577c2f0` and `ea5d9ca` on `main`:

- `src/app/api/admin/companies/route.ts`: profiles, employees and cards fetched in parallel, paged past the 1,000-row cap (`fetchAllRows` helper in that file), explicit profile column list, employee lists only with `?include=employees` or for designers.
- `src/admin/shared/lib/admin-notes.ts`: note chunks fetched in parallel.
- `src/admin/entities/company/api/company-api.ts`: `fetchAdminCompanies` cache, in-flight request sharing, `AdminApiError` with HTTP status.
- `src/admin/views/AdminDashboardView.tsx`: tabs, KPI tables and the company detail modal lazy-loaded with `next/dynamic`; data requests start on mount in parallel with the role check.

Use these as the reference pattern for the tasks below.

---

## Rules for every task

1. **Do not change what users see or what data they get**, except where a task says so. Same fields, same numbers, same permissions.
2. **Never remove a server-side auth check.** Every `/api/admin/*`, `/api/staff/*`, `/api/campaign/*` and `/api/partner/*` route must still reject the wrong user.
3. **Supabase returns at most 1,000 rows per query.** Any query that reads a whole table (no `.eq()` on an id, no `.limit()`) must page with `.range()`. Copy `fetchAllRows` from `src/app/api/admin/companies/route.ts` into a shared file (`src/lib/supabase/fetch-all-rows.ts`) the first time you need it, and import it from there afterwards (also update the companies route to import it).
4. **Parallelize only independent queries.** If query B uses the result of query A (e.g. `.in("id", idsFromA)`), it must stay after A. Everything else goes in one `Promise.all`.
5. **When replacing `select("*")`, list every column the code reads**, including columns read by helpers the row is passed to (e.g. `getMembership`, `calculateProfileCompletion`). grep the file for `p.`, `row.`, `data.` etc. If unsure, keep `*`.
6. Follow `AGENTS.md` for any UI change (5px radius, theme tokens, no neon/glow, no pill badges).
7. After each task: `npx tsc --noEmit -p .` must show no new errors in touched files. There is no ESLint config, so skip lint.

---

## Priority 1: biggest wins, low risk

### Task 1. Stop the notification "sweep" from blocking admin page load

**Files:** `src/app/api/staff/notifications/route.ts`, `src/lib/fulfillment/service.ts` (`runScheduledAlertSweep`, around line 700), `src/admin/widgets/notifications/ui/StaffNotificationsBell.tsx`, `src/app/api/cron/staff-alerts/route.ts`.

**Problem:** On every admin/partner page load the bell calls `GET /api/staff/notifications?sweep=1`. The route `await`s `runScheduledAlertSweep`, which queries profiles and then calls `createStaffNotification` one at a time inside `for` loops before the bell gets any data. The more signups/expiries, the slower every page load.

**Change:**
- Make the sweep idempotent and cheap to skip: only run it if it has not run in the last ~15 minutes (store a timestamp row, e.g. a `system_jobs` / key-value table, or reuse an existing settings table).
- Do not `await` the sweep before returning notifications. Either run it after the response (Next 14: start the promise, return the response; or move it fully to the existing cron route `src/app/api/cron/staff-alerts/route.ts` and drop `?sweep=1` from the bell).
- Inside the sweep, batch inserts: build an array of notification rows and insert them with one `.insert([...])` (check `createStaffNotification` for dedupe logic and keep it, e.g. by pre-reading existing keys once).

**Done when:** the first `/api/staff/notifications` request on page load returns without waiting for the sweep, and the sweep still creates the same notifications (no duplicates).

### Task 2. Make the API auth helpers stop calling Supabase Auth over the network

**Files:** `src/admin/shared/lib/admin-auth.ts` (`requireAdminAuth`, `requireStaffAuth`), the `resolveSessionRole` / `resolveCrmActor` helpers in `src/app/api/staff/notifications/route.ts` and `src/app/api/staff/followups/route.ts`, and the user lookup at the top of `src/app/api/campaign/*/route.ts`.

**Problem:** Every admin/partner API call does `auth.getUser()` (a network round trip to Supabase Auth) and then a `profiles` query for the role. That is two round trips before any real work, on every request, and the client often fires 3–5 of these at once.

**Change:**
- Use `supabase.auth.getClaims()` instead of `getUser()`, exactly like `src/middleware.ts` already does (it verifies the JWT locally when the project uses asymmetric signing keys). Keep the Bearer-token path, passing the token to `getClaims(token)`.
- Keep the `profiles` role query (roles are not reliably in the JWT today). Optional follow-up, only if the owner agrees: add a Supabase custom access token hook that puts `is_admin`, `role`, `is_partner`, `is_campaign_manager` into the JWT, then read them from claims and skip the query.
- Move the four copies of this logic into one helper in `src/admin/shared/lib/admin-auth.ts` and reuse it.

**Done when:** a signed-in admin's API calls no longer show a request to `/auth/v1/user` server-side, and wrong-role users still get 401/403.

### Task 3. Partners tab (admin): parallel queries, paging, no fake zeros, cached list

**Files:** `src/app/api/admin/campaigns/route.ts`, `src/app/api/admin/campaigns/[id]/route.ts`, `src/admin/views/AdminCampaignsView.tsx`.

**Problem:**
- `GET /api/admin/campaigns` runs 4 independent queries one after another (managers, coupons, referrals, withdrawals). Referrals and withdrawals are not paged (1,000-row cap means totals silently go wrong). Withdrawals use `select("*")`.
- `[id]` route: referrals and withdrawals use `select("*")`; coupons/referrals/withdrawals are independent of each other.
- The view shows `0` and `₹0` in all four KPI cards while loading, which looks like real data. It refetches everything every time the tab is opened and when going back from a partner's details.

**Change:**
- Route: put managers, coupons, referrals, withdrawals in one `Promise.all`; page referrals and withdrawals with `fetchAllRows`; select only used columns.
- `[id]` route: run coupons, referrals, withdrawals in parallel after the manager lookup (referee profiles must stay after referrals).
- View: while `loading` and there is no data yet, show a skeleton (e.g. a `h-7 w-16 rounded-[5px] bg-[var(--accent)] animate-pulse` block) or `—` in the KPI values instead of `0`.
- View: add a module-level cache (like `fetchAdminCompanies`, 30 s TTL) so reopening the tab shows the last data instantly and refreshes silently in the background. "Back to list" should reuse it, and only the Refresh button / a payout transfer forces a refetch.

**Done when:** opening the Partners tab a second time shows data immediately; KPI cards never show `0` before data arrives; totals are correct above 1,000 referrals.

### Task 4. Partner console: parallel queries and paging

**Files:** `src/app/api/campaign/referrals/route.ts`, `src/app/api/campaign/coupon/route.ts`, `src/app/api/campaign/withdrawals/route.ts`, `src/features/partner/components/PartnerDashboardView.tsx`.

**Problem:** `GET /api/campaign/referrals` runs manager profile → referrals (`select("*")`) → referred profiles → employees → withdrawals sequentially. Only profiles and employees depend on referrals. Partner page loads referrals, coupons and withdrawals in two waves.

**Change:**
- In the referrals route: after the manager lookup, run `referrals` and `withdrawals` in parallel; then run `profiles` and `employees` (both need referral user ids) in parallel. Replace `select("*")` on referrals with the used columns.
- In `PartnerDashboardView.tsx`, `loadData` and `loadWithdrawals` both run on mount: fire all three requests (`/api/campaign/referrals`, `/api/campaign/coupon`, `/api/campaign/withdrawals`) in one `Promise.all`.
- The withdrawals list and the referrals list should be paged (`fetchAllRows`) if they read without a per-partner filter. They do filter by partner, so this is only needed if a single partner can exceed 1,000 referrals; add it anyway, it is cheap.

**Done when:** partner dashboard needs 2 waves of server queries instead of 5, and data matches before/after.

### Task 5. Replace render-blocking Google Fonts `<link>`s with `next/font`

**Files:** `src/app/layout.tsx`, `tailwind.config.ts`, `src/app/globals.css`.

**Problem:** The root layout loads three Google Fonts stylesheets (Space Grotesk, Geist, JetBrains Mono, Bricolage Grotesque, Caveat, Noto Sans Kannada) with `<link rel="stylesheet">`. These block first paint on every page, including public profile pages opened from NFC taps, and add a third-party DNS + TLS hop.

**Change:**
- Use `next/font/google` for Space Grotesk, Geist and JetBrains Mono in `src/app/layout.tsx` (self-hosted, preloaded, no layout shift). Expose them as CSS variables (`variable: "--font-headline"` etc.) and point `tailwind.config.ts` `fontFamily.headline` / `body` / `mono` at those variables.
- Bricolage Grotesque, Caveat and the Kannada subset are landing-page only: load them with `next/font` inside the landing page component/layout instead of the root layout.
- Remove the old `<link>` tags and `preconnect`s.

**Done when:** no requests to `fonts.googleapis.com` on any page; fonts look the same.

---

## Priority 2: user dashboard and public pages

### Task 6. User dashboard: load the profile once and share it

**Files:** `src/components/layout/dashboard-shell.tsx`, `src/features/home/components/home-dashboard.tsx`, `src/features/profile/components/profile-editor.tsx`, `src/features/team/components/team-page.tsx`, other `src/features/*` pages that `select("*")` from `profiles` for the current user.

**Problem:** The dashboard shell does `profiles.select("is_admin")` and then a second `profiles.select("*")` for the same user, one after another. Then each page (home, profile, team, …) fetches `profiles.select("*")` again. Every navigation inside the dashboard re-downloads the full profile and shows a spinner.

**Change:**
- In the shell, merge the two profile queries into one (`select` the columns it needs, including `is_admin`).
- Add a small React context (`src/components/providers/current-profile-provider.tsx`) in the shell that holds `{ user, profile, refresh, setProfile }`. Pages read the profile from it instead of fetching; after a save they call `setProfile` / `refresh`.
- Keep page-specific queries (cards, reviews, employees, connections) in the pages, in their existing `Promise.all`.

**Done when:** navigating between dashboard pages does not refetch the profile; editing the profile still updates everywhere.

### Task 7. Legacy NFC tap route `/c/[cardId]`: stop hitting the database on every tap

**Files:** `src/app/c/[cardId]/page.tsx`, `src/features/public-profile/lib/card-lookup.ts`.

**Problem:** `/c/[cardId]` is `force-dynamic`, so every tap of an older NFC card or QR code runs DB queries and server rendering, while `/[slug]` is ISR-cached for 30 s.

**Change (pick one, the first is preferred):**
- Look up the card's current public handle and `permanentRedirect` (308) to `/<slug>`, with `export const revalidate = 300` on this page so the lookup itself is cached. The slug page is already cached.
- Or replace `force-dynamic` with `export const revalidate = 30` (check `getCardAndProfile` does not read cookies; if it does, it must use the public client).

**Done when:** repeated taps on the same `/c/<id>` link are served from cache.

### Task 8. Public profile page: send less to the browser

**Files:** `src/features/branches/services/public-pages.service.tsx` (`resolveOwner`, `loadPageData`, `findEmployee`), `src/features/public-profile/components/public-profile-view.tsx` (about 2,240 lines, `"use client"`), `src/features/public-profile/components/card-preview.tsx`.

**Problem:**
- `resolveOwner` and `loadPageData` use `select("*")` on `profiles`, `cards` and `employees`, and pass the rows as props to a client component. Every column of the profile row is serialized into the page HTML (bigger page; also exposes internal columns like trial/coupon/admin fields to anyone who views source).
- The whole public page is one client component, so all of its JS (modals, share sheets, review forms) is downloaded and hydrated before the page is interactive on a phone.
- Avatar, cover and gallery images use plain `<img>` with full-size Supabase Storage files.

**Change:**
- Define `PUBLIC_PROFILE_COLUMNS`, `PUBLIC_CARD_COLUMNS`, `PUBLIC_EMPLOYEE_COLUMNS` containing only what the public view and `membershipGate` / `getMembership` read, and use them in the service. Grep `public-profile-view.tsx` and its children for `profile.` / `card.` / `employee.` to build the lists.
- Split rarely used parts of `public-profile-view.tsx` (review form, share sheet, gallery lightbox, branch picker, anything behind a button) into separate components loaded with `next/dynamic`.
- Use `next/image` for avatar/cover/logo (Supabase storage host is already allowed in `next.config.js`), with explicit `sizes`, and `priority` only on the cover/avatar above the fold.

**Done when:** the page HTML no longer contains admin/trial columns; first-load JS for `/[slug]` is smaller (compare `next build` output before/after); images are served via `/_next/image`.

---

## Priority 3: admin tabs and polling

### Task 9. WhatsApp inbox: lighter polling

**Files:** `src/admin/views/AdminWhatsAppInboxView.tsx`, `src/app/api/admin/whatsapp/conversations/route.ts`.

**Problem:** The inbox polls every 12 seconds, and each poll reads up to 1,000 rows of `whatsapp_messages` with `select("*")` to rebuild the conversation list, even when the browser tab is hidden.

**Change:**
- Pause polling when `document.visibilityState !== "visible"`, resume (and fetch once) on `visibilitychange`.
- In the route, select only the columns used to build summaries (phone, direction, text preview, created_at, is_read, media type), not `*`.
- Better (if time allows): add a Postgres view or RPC that returns one row per `phone_number` (latest message + unread count) using the existing `idx_whatsapp_messages_phone` index, and query that instead of 1,000 raw messages. Or switch to Supabase Realtime on `whatsapp_messages` inserts and drop polling.

**Done when:** no requests while the tab is hidden; each poll transfers a fraction of the previous payload.

### Task 10. Notification bell: pause when hidden

**Files:** `src/admin/widgets/notifications/ui/StaffNotificationsBell.tsx`.

**Change:** Same visibility handling as Task 9 for the 60-second interval. Select only the notification columns the bell renders in `src/app/api/staff/notifications/route.ts`.

### Task 11. Admin orders and designer workspace: parallel queries, fewer columns

**Files:** `src/app/api/admin/orders/route.ts`, `src/app/api/staff/fulfillment/route.ts`.

**Problem:**
- Orders route: `orders.select("*")`, then profiles, then fulfillment jobs, sequentially. Jobs only need order ids, profiles only need profile ids: both can run in parallel after orders. Orders are not paged.
- Fulfillment route: `fulfillment_jobs.select("*")` first, then profiles/employees/branches in parallel (good), then `orders.select("*")`, then `fulfillment_job_items.select("*")`, sequentially. Orders and job items only depend on the jobs list, so they can run in the same `Promise.all` as profiles/employees/branches. The profiles/employees/branches queries read whole tables without paging.

**Change:** Restructure both routes into "first query, then one `Promise.all` of everything that depends on it"; page whole-table reads; replace `select("*")` with used columns.

### Task 12. Company detail modal: one request instead of two waves

**Files:** `src/app/api/admin/companies/[id]/route.ts`.

**Problem:** profile (`select("*")`) → employees (`select("*")`) → admin notes → partner profile, all sequential. Employees and admin notes only need the company id, which is known from the URL (unless the route looks up by slug, in which case only the first query must come first).

**Change:** After resolving the profile id, run employees, admin notes and partner profile in one `Promise.all`; replace `select("*")` with used columns.

### Task 13. Admin dashboard: cache the small counts and avoid duplicate loads

**Files:** `src/admin/views/AdminDashboardView.tsx`, `src/admin/views/AdminOrdersView.tsx`, `src/admin/views/AffiliateRequestsView.tsx`, `src/admin/entities/order/api/order-api.ts`.

**Problem:** On load the dashboard fetches the full orders list (`fetchAdminOrders`) and the full affiliate-requests list just to show two badge counts. `fetchAdminOrders` already has a 30 s cache but no in-flight sharing, so opening the Orders tab while the first request is still running fires a second one. The affiliate-requests fetch has no cache at all, so the Affiliates tab always refetches.

**Change:** Add in-flight request sharing to `fetchAdminOrders`, and move the affiliate-requests fetch into an API helper with the same cache + in-flight sharing as `fetchAdminCompanies` (see `src/admin/entities/company/api/company-api.ts`), so the tab reuses the dashboard's request. Optionally add `?countsOnly=1` to both routes so the badge request is tiny.

### Task 14. Search inputs: avoid re-filtering on every keystroke

**Files:** `src/admin/views/AdminDashboardView.tsx` (company search), `src/admin/views/AdminCampaignsView.tsx`, `src/features/partner/components/PartnerDashboardView.tsx`, any other list with a search box.

**Change:** Wrap the filtered list's search term in `useDeferredValue` (React 18) so typing stays responsive with large lists. No visual change.

---

## Priority 4: only if lists keep growing

### Task 15. Server-side search and pagination for the companies list

When the company count reaches the low thousands, the admin companies list should stop shipping every company to the browser. Move search, plan/status filters, sorting and pagination (50 per page) into `/api/admin/companies` using SQL (`ilike` on name/owner/email/phone/slug, `.range()`), and compute KPI stats with a separate aggregate query or a Postgres function. This is a larger change that touches `CompaniesTable`, `CompanyFiltersBar`, `KpiMetricsGrid`, `FreeTrialsTable`, `UpcomingRenewalsTable` and `ExpiredCardsTable`; plan it before starting.

### Task 16. Database indexes to add if queries above get slow

Existing indexes cover most lookups (see `supabase/schema.sql` and `supabase/migrations`). Add these only if Supabase's query performance report shows these queries as slow:

- `profiles (created_at desc)`: admin companies list ordering.
- `referrals (campaign_manager_id, created_at desc)`: partner referral list.
- `campaign_withdrawals (campaign_manager_id, created_at desc)`: partner payouts.
- `staff_notifications (recipient_role, created_at desc)`: bell list without the `is_read` filter.

Write them as a new migration in `supabase/migrations/` with `create index concurrently if not exists`.

---

## How to measure (before and after each task)

- **Browser:** DevTools → Network, filter `Fetch/XHR`, reload the page. Note the time and size of each `/api/...` request. For the public page, run Lighthouse (mobile) on a real profile URL.
- **Server:** add temporary `console.time` / `console.timeEnd` around the route body, or check Vercel function logs.
- **Bundle:** `npx next build` prints first-load JS per route; compare `/admin`, `/partner`, `/[slug]`, `/dashboard/*` before and after.
- **Database:** Supabase dashboard → Reports / Query Performance for the slowest queries.

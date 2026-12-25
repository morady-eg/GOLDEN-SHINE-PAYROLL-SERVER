# Moving production data into this server: the mapping and the rehearsal

Status: **plan only.** Nothing has been run against production, no migration code is written, and
this document is not a decision to move. Every table and column name below is taken from the
operator's schema dump of production; nothing is invented.

## What the dump shows

Three things change how this move should be thought about.

1. **Production is a different generation, not a renamed one.** It has `attendance` (integer ids, one
   `checked_at`), `expenses` (a `work_date` per request), `payroll_months` with `payroll_statements`
   and `payroll_statements_archive`, `rest_day_cancels`, `site_shifts`, `employee_sites`,
   `permission_keys` (57 rows) and `role_permissions` (0 rows). The tables this repo builds —
   `attendance_days`, `payroll_periods`, `payroll_day_calculations`, `payroll_final_pay_snapshots`,
   `expense_requests` — do not exist there. This is a translation, table by table and field by field.
2. **There is no payroll history to migrate.** `payroll_months` holds one row: month `2026-11`,
   status `open`, `closed_at 2026-12-23T17:42:56Z`, `reopened_at 2026-12-23T17:42:59Z` — closed and
   reopened three seconds later. `payroll_statements` and `payroll_statements_archive` are empty. No
   salary has ever been computed and stored on production, so nothing about a closed month has to be
   carried; the November month arrives as an open period with no calculations.
3. **The money that exists is small and countable**: 7 approved expenses totalling 500,000 piasters,
   3 pending for 450,000, 1 cancelled for 50,000; attendance 301 accepted and 3 in review, 49 rows in
   November and 255 in December. Every one of those becomes a check.

## The mapping, table by table

Read this with the counts beside it: a table with zero rows needs a decision but not an import.

### Organization

| Production | Rows | Goes to | Field rules |
| --- | --- | --- | --- |
| `sites` (`name, lat, lon, radius_m, status, contract_start, contract_months, is_test`) | 21 | `sites` | `id` integer → a new uuid, kept in a crosswalk table. `name` → `name`. There is no `code` in production, so one is generated (initials plus a counter) and checked for uniqueness. `lat`/`lon`/`radius_m` → `latitude`/`longitude`/`geofence_radius_m`. `status='open'` → `is_active=1`, `'suspended'` → `0`. `contract_start` + `contract_months` → `contract_start_date` + `contract_duration_months`, and `contract_end_date` is computed by the same rule the site endpoint uses. `is_test` has no home: it marks test rows that production itself hides. |
| `shifts` (`name, start_minute, duration_min, status`) | 10 | `shifts` | `name` → `name`; `code` is generated from the name. `start_minute` → `start_time` as `HH:MM`; `end_time` = start plus `duration_min` (a 480-minute default), wrapping past midnight. `status='open'` → `is_active=1`. `grace_minutes` → 15, the spec's number, which is also this server's default. |
| `site_shifts` (`site_id, shift_id, position`) | 25 | **no table** | This server has no site-to-shift table: a shift reaches an employee through `employee_shift_assignments`, which carries the site in `site_id_snapshot`. The 25 rows are used to resolve each employee's shift on the import (employee → primary site → its shift, `position` breaking ties), then the assignments are written with full snapshots. The relation itself is not stored. |
| `employee_sites` (`employee_id, site_id, is_primary`) | 30 | `employees.site_id` (primary only) | The primary site becomes `employees.site_id`. A second site has **no home** — this server binds an employee to one site (gap 33). With 30 rows for 30 employees there is at most one each today, so nothing is lost now, but the column's intent is not carried. |
| `deleted_employees` (`code, name, phone, months, snapshot_json`) | 1 | **no table** | The new server keeps a closed payslip's name and code; it has no snapshot of a deleted employee. This one row's snapshot is lost unless it is written into `audit_events` as a record before the move. It is one row; it should still be a deliberate choice, not a casualty. |

### People and access

| Production | Rows | Goes to | Field rules |
| --- | --- | --- | --- |
| `employees` (`code, name, phone, base_salary_piasters, job, status, shift_id, day_off_weekday, national_id, hired_at, left_at, supervisor_id, photo_*`) | 30 | `employees` + `employee_salary_history` + `employee_shift_assignments` + `employee_weekly_rest_schedules` + `employee_photos` | `id` → new uuid (crosswalk). `code` → `employee_code` (already four digits). `name` → `full_name`. `phone` → `mobile`. `job` (free text) → a `jobs` row per distinct value, then `job_id`; the spec's three jobs map directly, anything else is created as its own job and flagged for review. `status` → `employment_status` (`active`/`suspended`/`left`). `hired_at` → `hired_at`. `left_at` → `terminated_at`; `suspended_at`/`returned_at` have no home. `base_salary_piasters` → **not a column**: one `employee_salary_history` row with `effective_from` = `salary_effective_from` (falling back to `hired_at`, then `created_at`). `shift_id` → `employee_shift_assignments` with the site, shift snapshots and site timezone. `day_off_weekday` → `employee_weekly_rest_schedules.day_of_week`. `supervisor_id` (a user) → `supervisor_employee_id` through that user's `employee_id`. `national_id` → `national_id`. `photo_content_type`/`photo_bytes`/`photo_updated_at` → `employee_photos` rows once the bytes are copied. `device_policy`, `salary_locked`, `extra_shift_price_piasters`, `is_test` have no home. |
| `users` (`login_mobile, password_hash, role, is_active, must_change_password, employee_id`) | 31 | `users` | `login_mobile` → `username` (the login by mobile number is gap 5; the digits are a valid username today). `password_hash` → **not carried**: a different format. Every account gets a reset at cutover and `must_change_password=1`. `role`: `ops`→`ops_manager`, `gm`→`gm`, `gs`→`general_supervisor`, `employee`→`employee`. `is_active` → `is_active`. `employee_id` → the new employee uuid. `token_version` resets to 1, so every old token is dead. |
| `devices` (`user_id, device_id, approved, blocked, platform`) | 30 | `devices` | `device_id` is the old app's own identifier, not the fingerprint hash this server stores, and it cannot satisfy the fingerprint column's rules. So devices are **not carried**: every phone registers again, and the first device rule (`src/identity.ts:56-60`, first device approved on the spot) is what keeps that from needing an ops approval per person. `push_token` in this table → `push_tokens`. |
| `sessions` (`token_hash, expires_at`) | 50 | **dropped** | The tokens are for the old app's login; this server mints its own. Everyone signs in once more. |
| `push_tokens` (`user_id, device_id, token, platform, is_active`) | 7 | `push_tokens` | Carried as they are, if the Firebase project is the same one. They are dead until the device registers again with a new app build; keeping them costs nothing and loses nothing. |
| `password_resets` | 0 | nothing | Empty. |
| `login_attempts` / `login_locks` / `rate_limits` | 4 / 0 / 0 | **dropped** | Operational state, not history. This server has its own rate limits and lock rules. |
| `permission_keys` (`key, label, category, type`) | 57 | **no table** | Permissions here are code-level keys in `src/permissions.ts` plus per-user overrides in `user_permission_overrides`. The 57 rows are a checklist, not data: each one has to be matched to a key here, and the ones with no equivalent listed so the user can decide whether they matter. |
| `permissions` (`user_id, key, allowed`) | 0 | `user_permission_overrides` | Empty, so nothing to carry; the shape maps if it ever fills (`effect` = allowed ? `grant` : `revoke`). |
| `role_permissions` (`role, key, allowed`) | 0 | **no table** | Empty. Roles here are fixed ceilings in code. |
| `site_supervisors` (`site_id, user_id`) | 0 | `general_supervisor_assignments` | Empty; the shape maps through the supervisor's `employee_id`. |

### Attendance

| Production | Rows | Goes to | Field rules |
| --- | --- | --- | --- |
| `attendance` (`employee_id, site_id, shift_id, shift_start_minute, work_date, checked_at, lat, lon, accuracy_m, distance_m, source, status, reviewed_by, reviewed_at, note, idempotency_key`) | 304 | `attendance_days` | The hard one. Production stores **one** timestamp, `checked_at`; this server stores `clock_in_at` and `clock_out_at`. `checked_at` → `clock_in_at`. `clock_out_at` is **written by the import**, not left null: `clock_in_at` plus the shift's duration, capped at the end of the shift. Leaving it null would hand 304 historical rows to the automatic check-out job, which would then stamp seven-hour check-outs onto days that were accepted months ago and change nothing about their money but plenty about their record. `shift_start_minute` → `shift_start_snapshot` as `HH:MM`; `shift_end_snapshot` from the shift. `lat`/`lon`/`accuracy_m`/`distance_m` → `in_*` and `distance_in_m`; the out columns stay null. `source` → `source` (`gps`/`supervisor`/`manual`). `status`: `accepted` → `accepted`, `review` → `pending_review`, `rejected` → `rejected`. `reviewed_by`/`reviewed_at`/`note` → `reviewed_by`/`reviewed_at`/`review_reason`. `idempotency_key` has no column here; it is kept in the import's crosswalk, not in the row. |
| `attendance_attempts` (`reason`, `attempted_at`) | 2 | **no table** | Refused check-ins are not recorded as their own rows here; the day's row carries `review_reason`. Two rows lost. |
| `attendance_edits` (`old_values, new_values, reason`) | 0 | `audit_events` (shape) | Empty; the audit table is where an edit record belongs here anyway. |
| `attendance_rules` (`kind, from_min, to_min, value_kind, value_num, enabled`) | 6 | **no table** | These six rows are money rules: lateness bands, the grace, the absence value. This server's engine hardcodes them (`src/payroll-lateness*.ts`, the 15-minute grace, the `(base*payable+15)/30` day rate). They must be read against the code and confirmed equal **before** the move, because losing them silently would change what a late arrival costs. Nothing else in this document is as sharp. |
| `employee_rule_overrides` (`employee_id, kind, value_num`) | 0 | **no table** | Empty; per-employee rule overrides do not exist here. |
| `rest_day_cancels` (`employee_id, work_date, reason, status`) | 0 | `employee_weekly_rest_schedules` cancellation columns | Empty; the shape maps. |
| `leave_requests` (`work_date, type, status`) | 0 | `weekly_rest_requests` | Empty; a future row maps with `type='weekly'` → a weekly rest request, `unpaid_absence` having no equivalent. |

### Money

| Production | Rows | Goes to | Field rules |
| --- | --- | --- | --- |
| `expenses` (`amount_piasters, note, work_date, status, decided_by, decided_at, reject_reason, receipt_confirmed_at, source, created_by`) | 11 | `expense_requests` + `deduction_ledger` + `expense_request_origin_roles` | `amount_piasters` → `amount_piasters`. `note` → `description`. `work_date` has no column: an expense here belongs to a payroll period, so the period is resolved from `work_date`'s month and `payroll_period_employee_id` filled from it — which means the November month must exist as a period first. `source` `employee`/`admin` → `expense_request_origin_roles`. The decision moves to `deduction_ledger`: 7 `approved` rows become ledger rows with status `approved`, 3 `pending` become `pending_supervisor`, and the 1 `cancelled` row has **no home** (a cancelled request is not a ledger state here). `receipt_confirmed_at` has no home (gap 21). |
| `bonuses` | 0 | `bonus_awards` | Empty. |
| `penalties` (`catalog_id, title, value_hundredths, amount_piasters, source, status`) | 0 | `penalty_requests` | Empty. |
| `penalty_catalog` + `penalty_catalog_values` (`code, title, value_hundredths, effective_from`) | 20 + 20 | `penalty_rules` (`rule_code, version, label, amount_piasters, effective_from`) | `value_hundredths` → `amount_piasters` by dividing by 100; each `penalty_catalog_values` row becomes a version with its `effective_from`. `is_fixed`, `ops_only`, `active` have no column: they become the rule's `effective_to` (an inactive rule ends) and the `ops_only` distinction is not modelled. |
| `payroll_months` (`month, status, closed_at, reopened_at`) | 1 | `payroll_periods` | One row, month `2026-11`, status `open` → `month_key='2026-11'`, `status='open'`. `closed_at`/`reopened_at` have no home; the period arrives open, which is what production says it is. |
| `payroll_statements` / `payroll_statements_archive` | 0 / 0 | nothing | No salary has ever been computed and stored. Nothing to map, and nothing to reconcile against — the checks below can only compare attendance and the ledger, not a closed month's totals. |
| `salary_history` (`old_piasters, new_piasters, effective_from, changed_at, actor_id`) | 2 | `employee_salary_history` | Each row's `new_piasters` becomes a history row at `effective_from`; the base salary on `employees` becomes the earliest row. `old_piasters` is derivable and not stored. |

### Requests and communications

| Production | Rows | Goes to | Field rules |
| --- | --- | --- | --- |
| `notifications` (`user_id, type, title, body, ref_type, ref_id, read_at, created_at`) | 34 | `notifications` | `type` → `kind` (the old strings are longer than this server's 60-character limit? they are not; they are carried as they are). `ref_type`/`ref_id` → `payload_json`. `read_at`, `created_at` carried unchanged, because a re-stamped notification is a lie about when someone was told. |
| `objections` | 0 | **no table** | Empty. |
| `extra_shifts` | 0 | `extra_shift_requests` | Empty. |
| `pending_actions` | 0 | **no table** | Empty. The approval-request concept does not exist here (gap 29). |
| `chat_rooms` / `chat_members` / `chat_messages` | 0 / 0 / 0 | **no table** | Empty. The new server has no chat. |
| `app_errors` | 0 | **no table** | Empty. |
| `device_app_state` (`device_id, app, version_code`) | 10 | `app_update_reports` (shape) | The per-device version rows are replaced by what the app reports on launch. Ten rows of state, not history. |

### Operational

| Production | Rows | Goes to | Field rules |
| --- | --- | --- | --- |
| `audit_log` (`actor_user_id, actor_name, actor_role, action, table_name, row_id, old_values, new_values, ip, user_agent, created_at`) | 909 | `audit_events` | `actor_user_id` → the new uuid (or null if the user is gone). `action` carried. `table_name` → `target_type`, `row_id` → `target_id`. `old_values`/`new_values` → `before_json`/`after_json`. `actor_name`, `ip`, `user_agent` have no column: they go into `reason` as a short note, or are dropped. `created_at` carried unchanged. |
| `app_releases` (`app, version_code, version_name, apk_url, notes, mandatory_after_hours, is_active, published_at`) | 5 | `app_releases` | `mandatory_after_hours` → `mandatory_at` (published_at plus the hours). `sha256` is **not** in production: the column exists here and must be left null, or the APK re-downloaded and hashed. `published_by` → `created_by_user_id`. |
| `app_settings` (`key, value`) | 3 | **no table** | Settings here live in code and in the shift/site rows. The three values have to be read and confirmed as already reflected; nothing carries them. |
| `_cf_KV` | — | `PHOTOS` KV namespace | Photographs are in a KV namespace, not in a table: the bytes exist and are copied across, then `employee_photos` rows point at them. A copy job, not a casualty. |
| `sqlite_sequence` | — | nothing | Engine bookkeeping. |

## The rehearsal

1. **Export the source read-only**: `wrangler d1 export c32c46fe-2466-4708-ba7c-4c965902bdb1 --remote
   --output prod.sql`. The export is a file; nothing is written to the source.
2. **A throwaway D1**, never staging and never production: `wrangler d1 create gs-rehearsal-<date>`,
   deleted at the end.
3. **Build it from the migrations**, in order, from empty, recording how many statements failed.
4. **Write the mapping as a script**: one function per table, reading `prod.sql`, writing D1
   statements in a transaction per table, in foreign-key order — sites, jobs, shifts, employees,
   salary history, assignments, weekly rest, users, devices, attendance, expenses and ledger,
   penalties and rules, notifications, audit, releases. A crosswalk table (`old_table, old_id,
   new_id`) is written alongside so every row can be traced back.
5. **Import, and capture the script's own report**: rows read, written, skipped, and why.
6. **Compare, then decide.** The comparison is the rehearsal's only result.

## The checks that would fail loudly

| Check | What it catches |
| --- | --- |
| Per-table counts match the source: 21 sites, 10 shifts, 30 employees, 31 users, 304 attendance, 30 devices (or 0, deliberately), 11 expenses, 34 notifications, 909 audit, 5 releases, 20+20 penalty catalogue rows | a table silently skipped, or a filter that dropped rows |
| Attendance: 301 `accepted` and 3 `pending_review`, 49 rows in 2026-11 and 255 in 2026-12, on 26 distinct employees | a status mapped to the wrong value, a date shifted by a timezone, or two employees merged |
| Every imported attendance row has a non-null `clock_out_at`, and running the scheduled job afterwards changes nothing | the automatic check-out job stamping seven hours onto history |
| `expense_requests` totals 500,000 piasters approved and 450,000 pending, and the ledger's approved total equals 500,000 | a lost row, a cancelled row smuggled into a ledger state, or a rounding change |
| Every employee has a salary history row, and the deduction cap computed from it never lets deductions exceed the basic | the money rule, on real data |
| The six `attendance_rules` values equal what the engine hardcodes (grace 15, lateness bands, absence value) | a rule that changed silently in translation, which changes what a late arrival costs |
| Every `employee_code` and `phone` from the source exists exactly once | a code collision, or a duplicate employee after a re-run |
| Every employee's `job_id` and `site_id` resolve, and every assignment's snapshots match its site and shift | a job string turned into a job that does not exist, or a snapshot that disagrees with its row |
| `PRAGMA foreign_key_check` returns nothing | an import order that left a dangling reference |
| Every user row can authenticate after its reset, and each user's first device is approved on the spot | a locked-out staff on day one |
| Notification and audit timestamps are byte-identical to the source | a re-stamp that would make the audit trail lie |
| The whole import run twice changes nothing the second time | a mapping that is not idempotent, which makes a failed half-import unrecoverable |

## The other half of cutover: the app

The two Workers answer different routes: production serves `/employees` and has no `/auth/login`,
this server has `/auth/login` and a different set of paths around it. The apps in the field talk to
production's scheme, so cutover is an app release as much as a data move, whichever way the data
goes. It is its own line of work and this rehearsal does not cover it.

## An open choice, not a decision

Whether the old Worker stays up, read-only, as a fallback for a while after cutover. It is the right
instinct and it is the user's call; nothing in this plan assumes either answer.

## What happens next

1. The six `attendance_rules` rows and the 57 `permission_keys` rows are read against the code and
   the differences listed for the user.
2. The mapping script is written against the rehearsal database and run there.
3. The user decides whether to move. Nothing in this document moves anything.

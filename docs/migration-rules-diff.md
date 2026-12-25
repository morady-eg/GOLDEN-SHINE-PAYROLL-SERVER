# Production rules against this server's rules: the difference list

Read against the rows the operator pulled from production on 2026-12-25 and the code in `src/`.
Nothing here changes the engine. Where the two disagree, the difference is stated with who it costs.

## 1. Attendance rules (`attendance_rules`, 6 rows)

This server has no rules table: the grace is a constant (`PAYROLL_GRACE_MINUTES = 15` in
`src/payroll-lateness.ts:8`), lateness is charged per minute at `monthly salary / 30 / 480`
(`src/payroll-lateness-money.ts`), and the early check-in window is set per site in
`attendance_grace_settings`. Production stores the same ideas as rows, and five of its six rows are
**disabled**.

| # | Production rule | Value | Enabled | What this server does in the same situation | Difference | Who it costs |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | `lateness` 0–15 min | `none` | **no** | 0–15 minutes late is inside the 15-minute grace: charged nothing | Agree in effect | — |
| 2 | `lateness` 16–30 min | quarter day (25) | **no** | Every chargeable minute beyond the grace costs `salary/30/480`. A 16-minute late arrival costs one minute of that rate | Production charges nothing today; this server charges per minute from the first minute past 15 | The worker, if nothing changes |
| 3 | `lateness` 31–60 min | half day (50) | **no** | Same per-minute rate: 31 minutes late costs 16 chargeable minutes | Same switch as row 2. If production's band were ever enabled, the shapes still differ: a flat half day versus 16 minutes of pay | The worker |
| 4 | `lateness` 61+ min | full day (100) | **no** | Same per-minute rate: 61 minutes late costs 46 chargeable minutes | Same switch, and the gap widens with the delay | The worker |
| 5 | `early_checkin` | 30 minutes | **no** | Check-in opens 15 minutes before the shift (`attendance_grace_settings`, per site, ops-only) | Production's 30 is disabled, so nothing confirms 30. If it were on, a worker punching 16–30 minutes early would be inside production's window and outside this server's | The worker (a check-in sent to review) |
| 6 | `lateness_grace` | 15 minutes | **yes** | 15 minutes (`PAYROLL_GRACE_MINUTES`) | Agree | — |

**The switch, in one line:** production deducts **nothing** for lateness today, because all four
lateness bands are disabled and only the 15-minute grace is on. This server deducts per minute past
that grace. Moving staff would start taking money where production takes none. That is the user's
decision, not a mapping question, and the engine is not being changed to match.

Two further points the rows make:

- The production model is **banded fractions of a day** (25/50/100). This server's model is
  **per-minute pay** (`salary/30/480`, rounded once a month). They are different arithmetic, not
  different settings: turning production's bands on would still not reproduce this server's numbers,
  and vice versa. Whatever the user decides, it is a model choice.
- The 0–15 row being `none` and disabled while the grace is 15 means production's own two rules
  overlap: minutes 0–15 are excluded by the grace before the bands are even consulted.

## 2. Penalty catalogue (`penalty_catalog` 20 rows, `penalty_catalog_values` 20 rows)

This server has `penalty_rules` (`rule_code`, `version`, `label`, `amount_piasters`, `effective_from`,
`effective_to`) and `penalty_requests`. It ships with **no rules seeded**: the catalogue is data the
company fills in.

The two catalogues do not agree on what a value means.

- Production's `value_hundredths` is **hundredths of a day**, not piasters: `P03` (late more than an
  hour) is `25` = a quarter day, `P07` (equipment not cleaned) is `50` = half a day, `P01` (absence
  without leave) is `400` = four days. The row it writes into `penalties` carries
  `daily_wage_piasters` and the resulting `amount_piasters`, which is how the fraction becomes money.
- This server's `penalty_rules.amount_piasters` is a **fixed amount in piasters**. There is no column
  for a fraction of a day, and no `daily_wage_piasters`.

So a direct mapping exists for the names and not for the money:

| What carries | How |
| --- | --- |
| `code` → `rule_code` | `P01`…`P20`, carried as they are |
| `title` → `label` | carried as they are (Arabic) |
| `penalty_catalog_values.effective_from` → `effective_from` | `1970-01-01` on all twenty rows, which is "from the beginning" |
| `active` → `effective_to` | an inactive rule gets an end date; all twenty are active today |
| `value_hundredths` → `amount_piasters` | **not a conversion, a decision**: a day-fraction has to be turned into a fixed piaster amount at today's salaries, and from then on it stops following the salary |

`P14` (damaged equipment, `is_fixed=0`, `ops_only=1`, value 0) and `P19` (any act harming the
company's reputation, same) are **variable**: the manager sets the amount when applying it. This
server can hold a manual amount on `penalty_requests.amount_piasters`, but a rule row needs an amount,
so these two would arrive as 0 and be filled in per case. `is_fixed` and `ops_only` have no columns.

Who it costs: if the catalogue is imported as fixed piasters, a penalty that was a quarter of a day
becomes a constant that a raise does not change. Over time that costs the worker or the company
depending on the direction of the raise. If it is **not** imported, the twenty rules disappear and
penalties have to be re-created by hand.

## 3. Permission keys (57 rows) against this server's 45

This server's keys are in `src/authorization.ts` (`PERMISSIONS`, 45 keys) with role ceilings beside
them. Production's 57 rows are data, and `permissions`/`role_permissions` are empty, so nothing is
being enforced from them today: the old app hard-codes its checks. The list matters because each key
names a behaviour, and a key with no equivalent is a behaviour that would disappear.

### Direct equivalents (renamed)

| Production key | This server's key |
| --- | --- |
| `employees_read` | `employees.read` |
| `manage_employees` | `employees.manage` |
| `attendance_read` | `attendance.read` |
| `review_attendance` | `attendance.review` |
| `edit_attendance` | `attendance.edit` |
| `leave_read` | `leave.read` |
| `decide_leave` | `leave.decide` |
| `expenses_read` | `expenses.read` |
| `decide_expense` | `expenses.review` (and `expenses.decide` for the final step) |
| `admin_expense` | `expenses.admin` |
| `money_read` | `money.read` |
| `payroll_read` | `payroll.read` |
| `payroll_close` | `payroll.close` |
| `sites_read` | `sites.read` |
| `manage_sites` | `sites.manage` |
| `manage_shifts` | `shifts.manage` |
| `reports_read` | `reports.read` |
| `permissions_read` | `permissions.read` |
| `manage_permissions`, `permissions_write` | `permissions.manage` |
| `manage_devices` | `devices.manage` |
| `create_penalty` | `penalties.create` |
| `decide_penalty` | `penalties.decide` |
| `manage_catalog` | `penalties.manage` |
| `catalog_read` | `penalties.read` |
| `create_bonus`, `edit_bonus`, `decide_bonus` | `bonuses.manage` (one key here, three there) |
| `create_extra_shift` | `extra_shifts.request` (asked) and `extra_shifts.confirm` (confirmed) |
| `decide_extra_shift` | `extra_shifts.manage` |

### No equivalent at all

Each of these names a behaviour this server does not have. The behaviour disappears with the key.

| Production key | What it did | Why there is no equivalent |
| --- | --- | --- |
| `delete_employee` | delete an employee | this server has no delete route; an employee is terminated, never removed |
| `manage_salary` | change a salary | salary changes go through `employees.manage` and the salary-history route; no dedicated key |
| `manage_photos` | employee photos and documents | the photo routes are guarded by `employees.manage`; documents do not exist here |
| `absence_excuse` | record an absence excuse | no table, no route |
| `edit_leave` | edit a leave request | leave requests are not editable here, only decided |
| `edit_penalty` | edit a penalty | a penalty request here is created and decided, not edited |
| `void_money` | void a penalty or bonus | no void: the payroll engine works from approved rows and a reversal is a new row |
| `edit_expense` | edit an expense before decision | expenses are decided, not edited |
| `confirm_receipt` | confirm receiving expense money | no receipt confirmation (gap 21) |
| `approvals_read`, `approvals_decide` | the supervisor-decision queue | the `pending_actions` concept does not exist here (gap 29) |
| `manage_supervisors`, `supervisors_read` | bind supervisors | `general_supervisor_assignments` exists and is ops-only, with no separate keys |
| `my_team_read` | a supervisor's own team | the GS role's ceiling gives `employees.read` scoped to his own employees |
| `settings_read`, `settings_write` | app settings | settings live in code here |
| `attendance_rules_read` | read the lateness rules | there is no rules table to read |
| `view_locks` | see and release calculation locks | `payroll.read` plus the ops/deputy role, through `canSee` |
| `reset_password` | reset someone's password | no admin reset route (the reset flow is the employee's own) |
| `logout_user` | sign a user out | no admin logout route; `users.manage` covers deactivation |
| `final_expenses`, `final_leave`, `final_attendance`, `final_extra_shifts`, `final_worktime`, `final_site_move` | the six final-approval keys | the six-key final-approval concept does not exist here (gap 29); approval is one path per document type |

Count: 30 production keys land on a key here (some many-to-one), 27 have none.

## 4. Shifts and site shifts

The ten shifts translate without changing anyone's hours, with three things to decide first.

| Production | New | Note |
| --- | --- | --- |
| `start_minute` (0, 60, 360, 420, 480, 540, 840, 1290, 1380, 1410) | `start_time` `HH:MM` | direct: 00:00, 01:00, 06:00, 07:00, 08:00, 09:00, 14:00, 21:30, 23:00, 23:30 |
| `duration_min` = 480 on all ten | `end_time` = start + 8h | direct; the three late shifts wrap past midnight (23:00 → 07:00, 23:30 → 07:30, 21:30 → 05:30), which this server's window logic already handles |
| `name` (Arabic) | `name` | carried; `code` is generated (`S-00` …) because this server requires one and production has none |
| `status` | `is_active` | all ten are `open` |
| `grace_minutes` | 15 | the spec's number, and this server's default |

Two rows need a decision, not a conversion:

- **Shift 1 `اختبار — يتحذف (وردية)`** ("test — to be deleted"), start 21:30, and the only shift bound
  to site 1. It is a test row. Importing it adds a live shift nobody wants; dropping it leaves site 1
  without a shift. Site 1 looks like the test site, and this is exactly the kind of row that should be
  dropped together with its site, on the user's word.
- **`site_shifts` has 25 rows across 21 sites** — four sites carry two shifts (`119`, `109`, `107` with
  three, `107` again). This server has no site-to-shift table: an employee's shift is his own
  assignment (`employee_shift_assignments`), snapshotted with the site. So the site's shift list has
  no home. The import uses it only to resolve a shift for an employee who has none of his own: the
  `position` 1 shift, flagged. An employee whose own `shift_id` disagrees with his site's position 1
  keeps his own, which is what production does too.

Who it costs: nobody, if the personal `shift_id` is present on every employee (it is a column on
`employees`). It costs a wrong shift for anyone whose `shift_id` is null on a two-shift site, which is
why that case is flagged rather than guessed.

## 5. `employee_rule_overrides` — empty today, and no home tomorrow

Production holds zero rows. If it held rows, there is **nowhere here to put them**: the grace is one
global constant (`PAYROLL_GRACE_MINUTES`), the lateness bands are code, and no table or column carries
a per-employee rule value. That is a gap to list, not a mapping to write: a company that starts
needing "this employee gets 30 minutes of grace" would have to change the code.

## What this changes in the migration plan

1. The six `attendance_rules` rows cannot be imported; they can only be compared, and the comparison
   is the lateness switch above. It goes to the user before anything else.
2. The penalty catalogue imports by name and not by money; the value needs a decision (fraction of a
   day is not a piaster amount).
3. Of the 57 permission keys, 27 name behaviours this server does not have. The list above is the
   answer to "what would disappear".
4. Shifts translate; the test shift and the site-to-shift list are decisions, not conversions.
5. Per-employee rule overrides are a gap whether or not the table is empty.

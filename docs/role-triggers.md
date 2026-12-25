# الترجرات اللي بتفرض دور في قاعدة البيانات

مولّد من الميجريشنات: `node scripts/role-triggers.mjs > docs/role-triggers.md`.
`tests/role-triggers.test.mjs` بيفشل لو الملف والكود اختلفوا.

القاعدة: السيرفر بيقرر بالصلاحية، والترجر اللي بيقرر بالدور مصدر تاني للحقيقة — بيرفض مفتاح ممنوح
بعد ما الهاندلر وافق. كل صف هنا إما اتحوّل لمفتاح (ميجريشن في العمود الأخير) أو لسه محتاج مراجعة.

- ترجرات بتيجي في الملف ده: **62**
- اتحوّلت لمفتاح أو بتقرا المفتاح: **5**
- دور كحماية سلوكية (يفضل زي ما هو): **22**
- تحقق سلامة بيانات (يفضل زي ما هو): **5**
- دور كتحديد صلاحية (يتحوّل لمفتاح): **30**
- مش مصنّف: **0**

| الترجر | الميجريشن | الأدوار المذكورة | الحالة |
| --- | --- | --- | --- |
| `trg_app_release_insert_guard` | 0051_app_release_manifest.sql | `ops_manager` | دور كتحديد صلاحية — يتحول لمفتاح |
| `trg_attendance_grace_insert_guard` | 0064_group_b_attendance.sql | `ops_manager` | دور كتحديد صلاحية — يتحول لمفتاح |
| `trg_attendance_review_actor_identity_guard` | 0068_reviewed_attendance_edit.sql | `general_supervisor`, `ops_manager` | دور كحماية سلوكية — يفضل |
| `trg_attendance_review_transition_guard` | 0054_attendance_review_immutability.sql | `general_supervisor`, `ops_manager` | دور كحماية سلوكية — يفضل |
| `trg_bonus_award_insert_guard` | 0033_extra_shift_and_bonus_earnings.sql | `ops_manager` | دور كتحديد صلاحية — يتحول لمفتاح |
| `trg_deduction_admin_origin_insert_guard` | 0047_admin_expense_creator_decision.sql | `ops_manager` | دور كتحديد صلاحية — يتحول لمفتاح |
| `trg_deduction_decision_actor` | 0050_general_supervisor_self_approval_db_guards.sql | `general_supervisor`, `ops_manager` | دور كتحديد صلاحية — يتحول لمفتاح |
| `trg_deduction_initial_state_actor` | 0041_general_supervisor_assignments.sql | `employee`, `general_supervisor`, `ops_manager` | دور كحماية سلوكية — يفضل |
| `trg_device_decision_guard` | 0060_device_decision_audit.sql | `ops_manager` | دور كتحديد صلاحية — يتحول لمفتاح |
| `trg_employee_expense_approved_monthly_cap` | 0053_employee_monthly_approved_expense_cap.sql | `employee` | دور كحماية سلوكية — يفضل |
| `trg_employee_supervisor_valid_insert` | 0041_general_supervisor_assignments.sql | `general_supervisor` | دور كحماية سلوكية — يفضل |
| `trg_employee_supervisor_valid_update` | 0041_general_supervisor_assignments.sql | `general_supervisor` | دور كحماية سلوكية — يفضل |
| `trg_employee_user_link_insert` | 0042_payroll_cap_and_self_approval_guards.sql | `employee` | دور كحماية سلوكية — يفضل |
| `trg_employee_user_link_update` | 0042_payroll_cap_and_self_approval_guards.sql | `employee` | دور كحماية سلوكية — يفضل |
| `trg_employee_weekly_rest_schedule_delete_guard` | 0062_weekly_rest_schedule_removal.sql | `ops_manager` | دور كتحديد صلاحية — يتحول لمفتاح |
| `trg_employee_weekly_rest_schedule_insert_guard` | 0061_midmonth_hire_weekly_rest_schedule.sql | `ops_manager` | دور كتحديد صلاحية — يتحول لمفتاح |
| `trg_employee_weekly_rest_schedule_update_guard` | 0069_weekly_rest_cancellation.sql | `ops_manager` | دور كتحديد صلاحية — يتحول لمفتاح |
| `trg_expense_request_create_guard` | 0017_expense_request_sources.sql | `employee`, `ops_manager` | دور كحماية سلوكية — يفضل |
| `trg_extra_shift_catalog_insert_guard` | 0033_extra_shift_and_bonus_earnings.sql | `ops_manager` | دور كتحديد صلاحية — يتحول لمفتاح |
| `trg_extra_shift_price_insert_guard` | 0033_extra_shift_and_bonus_earnings.sql | `ops_manager` | دور كتحديد صلاحية — يتحول لمفتاح |
| `trg_extra_shift_request_insert_guard` | 0041_general_supervisor_assignments.sql | `employee`, `general_supervisor` | دور كحماية سلوكية — يفضل |
| `trg_extra_shift_request_transition_guard` | 0081_extra_shift_final_approval.sql | `general_supervisor`, `ops_manager` | بيقرا المفتاح |
| `trg_final_pay_insert_guard` | 0049_base_salary_deduction_cap.sql | `ops_manager` | دور كتحديد صلاحية — يتحول لمفتاح |
| `trg_general_supervisor_no_employee_insert` | 0041_general_supervisor_assignments.sql | `general_supervisor` | دور كحماية سلوكية — يفضل |
| `trg_general_supervisor_no_employee_update` | 0041_general_supervisor_assignments.sql | `general_supervisor` | دور كحماية سلوكية — يفضل |
| `trg_general_supervisor_requires_employee_insert` | 0007_supervisor_employee_link.sql | `general_supervisor` | دور كحماية سلوكية — يفضل |
| `trg_general_supervisor_requires_employee_update` | 0007_supervisor_employee_link.sql | `general_supervisor` | دور كحماية سلوكية — يفضل |
| `trg_gs_assignment_deactivate_ops_only` | 0041_general_supervisor_assignments.sql | `ops_manager` | دور كتحديد صلاحية — يتحول لمفتاح |
| `trg_gs_assignment_insert_guard` | 0041_general_supervisor_assignments.sql | `general_supervisor`, `ops_manager` | دور كحماية سلوكية — يفضل |
| `trg_gs_assignment_update_guard` | 0041_general_supervisor_assignments.sql | `general_supervisor`, `ops_manager` | دور كحماية سلوكية — يفضل |
| `trg_gs_identity_insert_guard` | 0046_general_supervisor_identity.sql | `general_supervisor`, `ops_manager` | دور كحماية سلوكية — يفضل |
| `trg_gs_identity_update_guard` | 0046_general_supervisor_identity.sql | `general_supervisor`, `ops_manager` | دور كحماية سلوكية — يفضل |
| `trg_manual_disbursement_insert_guard` | 0036_manual_payroll_disbursements.sql | `ops_manager` | دور كتحديد صلاحية — يتحول لمفتاح |
| `trg_payroll_approval_insert_guard` | 0048_deputy_first_approval.sql | `deputy_accounts`, `ops_manager` | دور كتحديد صلاحية — يتحول لمفتاح |
| `trg_payroll_calculation_lock_insert` | 0027_payroll_day_calculations.sql | `ops_manager` | دور كتحديد صلاحية — يتحول لمفتاح |
| `trg_payroll_calculation_lock_update` | 0027_payroll_day_calculations.sql | `ops_manager` | دور كتحديد صلاحية — يتحول لمفتاح |
| `trg_payroll_day_calculation_insert_guard` | 0027_payroll_day_calculations.sql | `ops_manager` | دور كتحديد صلاحية — يتحول لمفتاح |
| `trg_payroll_earnings_insert_guard` | 0033_extra_shift_and_bonus_earnings.sql | `ops_manager` | دور كتحديد صلاحية — يتحول لمفتاح |
| `trg_payroll_lateness_reservation_insert_guard` | 0032_payroll_lateness_reservations_and_final_pay_close_gate.sql | `ops_manager` | دور كتحديد صلاحية — يتحول لمفتاح |
| `trg_payroll_period_close_ops` | 0011_financial_controls_foundation.sql | `ops_manager` | دور كتحديد صلاحية — يتحول لمفتاح |
| `trg_payroll_period_close_request` | 0016_payroll_period_audit.sql | `ops_manager` | دور كتحديد صلاحية — يتحول لمفتاح |
| `trg_payroll_period_close_requires_day_calculations` | 0027_payroll_day_calculations.sql | `ops_manager` | تحقق سلامة بيانات — يفضل |
| `trg_payroll_period_create_ops` | 0011_financial_controls_foundation.sql | `ops_manager` | دور كتحديد صلاحية — يتحول لمفتاح |
| `trg_payroll_period_create_request` | 0016_payroll_period_audit.sql | `ops_manager` | دور كتحديد صلاحية — يتحول لمفتاح |
| `trg_payroll_roster_manifest_insert_guard` | 0030_payroll_roster_coverage.sql | `ops_manager` | دور كتحديد صلاحية — يتحول لمفتاح |
| `trg_payroll_snapshot_insert_ops` | 0015_payroll_snapshot_write_guard.sql | `ops_manager` | دور كتحديد صلاحية — يتحول لمفتاح |
| `trg_payroll_snapshot_midmonth_salary_change` | 0020_payroll_snapshot_salary_source_guard.sql | `ops_manager` | تحقق سلامة بيانات — يفضل |
| `trg_payroll_snapshot_salary_source_guard` | 0020_payroll_snapshot_salary_source_guard.sql | `ops_manager` | تحقق سلامة بيانات — يفضل |
| `trg_payroll_snapshot_termination_source_guard` | 0029_employee_termination_date.sql | `ops_manager` | تحقق سلامة بيانات — يفضل |
| `trg_payroll_snapshot_weekly_rest_schedule_guard` | 0024_employee_weekly_rest_schedule.sql | `ops_manager` | تحقق سلامة بيانات — يفضل |
| `trg_penalty_gs_identity_guard` | 0046_general_supervisor_identity.sql | `general_supervisor` | دور كحماية سلوكية — يفضل |
| `trg_penalty_request_create_guard` | 0041_general_supervisor_assignments.sql | `general_supervisor` | دور كحماية سلوكية — يفضل |
| `trg_penalty_rule_create_ops` | 0019_penalty_rule_sources.sql | `ops_manager` | دور كتحديد صلاحية — يتحول لمفتاح |
| `trg_permission_override_insert_guard` | 0075_permission_grant_above_ceiling.sql | `ops_manager` | اتحرك لمفتاح في 0075 |
| `trg_permission_override_update_guard` | 0075_permission_grant_above_ceiling.sql | `ops_manager` | اتحرك لمفتاح في 0075 |
| `trg_salary_history_insert_ops_order` | 0014_employee_salary_history.sql | `ops_manager` | دور كتحديد صلاحية — يتحول لمفتاح |
| `trg_shift_assignment_active_insert` | 0026_shift_assignment_site_timezone_snapshots.sql | `ops_manager` | دور كتحديد صلاحية — يتحول لمفتاح |
| `trg_shift_assignment_closure_insert_guard` | 0028_shift_assignment_closure_events.sql | `ops_manager` | دور كتحديد صلاحية — يتحول لمفتاح |
| `trg_user_supervisor_role_guard` | 0076_retire_employee_supervisor_pointer.sql | `general_supervisor` | اتحرك لمفتاح في 0076 |
| `trg_weekly_rest_decision_ops` | 0079_weekly_rest_final_leave.sql | `ops_manager` | اتحرك لمفتاح في 0079 |
| `trg_weekly_rest_gs_identity_guard` | 0046_general_supervisor_identity.sql | `general_supervisor` | دور كحماية سلوكية — يفضل |
| `trg_weekly_rest_requester_role` | 0041_general_supervisor_assignments.sql | `employee`, `general_supervisor` | دور كحماية سلوكية — يفضل |

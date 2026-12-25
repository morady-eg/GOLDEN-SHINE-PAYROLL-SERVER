# خطة: الترجرات الـ29 اللي دورها «تحديد صلاحية» → مفاتيح

**حالة**: تحليل بس. مفيش migration ولا تغيير سلوك.

المصدر: `docs/role-triggers.md` (٢٩ ترجر مصنّفين «دور كتحديد صلاحية»). القاعدة الحالية في كلهم:
`WHERE u.role='ops_manager'` — يعني **الدور نفسه هو المفتاح**، ومفيش طريقة تمنح حد تاني القدرة دي.

## المبدأ

كل ترجر بيتحوّل لفحص مفتاح: `EXISTS(SELECT 1 FROM user_permission_overrides WHERE user_id=... AND
permission_key='X' AND effect='grant')` **مع** سقف الدور، بنفس نمط 0079/0081. المفتاح اللي مش قابل
للمنح (`NON_GRANTABLE`) معناه **مفيش حد جديد هيكسبه**، فالتحويل آمن ومحايد.

## الجدول الكامل

| # | الترجر | المفتاح المقترح | قابل للمنح؟ | مين هيكسب | مين هيخسر | موافقة صريحة؟ |
|---|---|---|---|---|---|---|
| 1 | `trg_app_release_insert_guard` | `app.releases` (موجود) | **لأ** (محجوز) | لا أحد | لا أحد | لأ |
| 2 | `trg_attendance_grace_insert_guard` | `attendance.rules` (موجود) | **لأ** (محجوز) | لا أحد | لا أحد | لأ |
| 3 | `trg_bonus_award_insert_guard` | `bonuses.manage` (موجود) | **آه** | أي دور يُمنح المفتاح (GM، نائب، مشرف) | لا أحد | **آه** |
| 4 | `trg_deduction_admin_origin_insert_guard` | `expenses.admin` (موجود) | **لأ** (محجوز) | لا أحد | لا أحد | لأ |
| 5 | `trg_device_decision_guard` | `devices.manage` (موجود) | **آه** | أي دور يُمنح المفتاح | لا أحد | **آه** |
| 6 | `trg_employee_weekly_rest_schedule_insert_guard` | `weekly_rest.manage` (موجود) | **آه** | أي دور يُمنح المفتاح | لا أحد | **آه** |
| 7 | `trg_employee_weekly_rest_schedule_update_guard` | `weekly_rest.manage` | **آه** | زي ٦ | لا أحد | **آه** |
| 8 | `trg_employee_weekly_rest_schedule_delete_guard` | `weekly_rest.manage` | **آه** | زي ٦ | لا أحد | **آه** |
| 9 | `trg_extra_shift_catalog_insert_guard` | `extra_shifts.manage` (موجود) | **آه** | أي دور يُمنح المفتاح | لا أحد | **آه** |
| 10 | `trg_extra_shift_price_insert_guard` | `extra_shifts.manage` | **آه** | زي ٩ | لا أحد | **آه** |
| 11 | `trg_final_pay_insert_guard` | `payroll.calculate` (موجود) | **آه** | أي دور يُمنح المفتاح | لا أحد | **آه** |
| 12 | `trg_gs_assignment_deactivate_ops_only` | `users.manage` (موجود) | **لأ** (محجوز) | لا أحد | لا أحد | لأ |
| 13 | `trg_manual_disbursement_insert_guard` | **`payroll.disburse` (جديد)** | مقترح: **محجوز** | لا أحد | لا أحد | لأ (بس محتاج مفتاح جديد) |
| 14 | `trg_payroll_approval_insert_guard` | `payroll.approve` (موجود) | **لأ** (محجوز) | لا أحد | لا أحد | لأ |
| 15 | `trg_payroll_calculation_lock_insert` | `payroll.calculate` | **آه** | أي دور يُمنح المفتاح | لا أحد | **آه** |
| 16 | `trg_payroll_calculation_lock_update` | `payroll.calculate` | **آه** | زي ١٥ | لا أحد | **آه** |
| 17 | `trg_payroll_day_calculation_insert_guard` | `payroll.calculate` | **آه** | زي ١٥ | لا أحد | **آه** |
| 18 | `trg_payroll_earnings_insert_guard` | `payroll.calculate` | **آه** | زي ١٥ | لا أحد | **آه** |
| 19 | `trg_payroll_lateness_reservation_insert_guard` | `payroll.calculate` | **آه** | زي ١٥ | لا أحد | **آه** |
| 20 | `trg_payroll_period_close_ops` | `payroll.close` (موجود) | **لأ** (محجوز) | لا أحد | لا أحد | لأ |
| 21 | `trg_payroll_period_close_request` | `payroll.close` | **لأ** | لا أحد | لا أحد | لأ |
| 22 | `trg_payroll_period_create_ops` | **`payroll.period.create` (جديد)** | مقترح: **محجوز** | لا أحد | لا أحد | لأ (مفتاح جديد) |
| 23 | `trg_payroll_period_create_request` | `payroll.period.create` | **لأ** | لا أحد | لا أحد | لأ |
| 24 | `trg_payroll_roster_manifest_insert_guard` | `payroll.calculate` | **آه** | أي دور يُمنح المفتاح | لا أحد | **آه** |
| 25 | `trg_payroll_snapshot_insert_ops` | `payroll.calculate` | **آه** | زي ١٥ | لا أحد | **آه** |
| 26 | `trg_penalty_rule_create_ops` | `penalties.manage` (موجود) | **آه** | أي دور يُمنح المفتاح | لا أحد | **آه** |
| 27 | `trg_salary_history_insert_ops_order` | **`employees.salary.manage` (جديد)** | مقترح: **محجوز** | لا أحد | لا أحد | لأ (مفتاح جديد) |
| 28 | `trg_shift_assignment_active_insert` | `shifts.manage` (موجود) | **آه** | أي دور يُمنح المفتاح | لا أحد | **آه** |
| 29 | `trg_shift_assignment_closure_insert_guard` | `shifts.manage` | **آه** | زي ٢٨ | لا أحد | **آه** |

## الخلاصة

- **١٢ ترجر آمنين ومحايدين** (المفتاح محجوز): تحويلهم مش بيسمح لحد بحاجة جديدة.
- **١٤ ترجر بيمنحوا قدرة جديدة** لو ops استخدمت المفتاح: أي حد ياخد `bonuses.manage` يقدر يمنح
  مكافأة، وأي حد ياخد `payroll.calculate` يقدر يفتح قفل حساب ويحسب، وهكذا. **دول اللي محتاجين موافقة
  صريحة**، والمفتاح مايتفتحش لوحده — ops هي اللي تمنحه.
- **٣ مفاتيح جديدة مطلوبة** (مش موجودة أصلاً): `payroll.disburse`، `payroll.period.create`،
  `employees.salary.manage` — وكلهم مقترحين **محجوزين** (مش قابلين للمنح)، فإضافتهم مايغيّروش سلوك حد.

## ملاحظة لازم تتقال

`trg_manual_disbursement_insert_guard` بيحمي جدول `manual_payroll_disbursements` — **ومفيش أي هاندلر
بيكتب في الجدول ده** (دورت في `src/` كله). يعني الترجر بيحمي مسار مش موجود: إما ميزة مستقبلية أو
بقايا. **قبل تحويله لمفتاح، لازم نعرف: المسار ده هيتعمل ولا الترجر يتشال؟**

## خطة التنفيذ المقترحة (بعد الموافقة)

1. مجموعة أولى: الـ١٢ المحايدين + الـ٣ مفاتيح الجديدة المحجوزة (ميجريشن واحد + اختبار لكل ترجر).
2. مجموعة تانية: الـ١٤ اللي بيمنحوا قدرة — كل واحد بميجريشن واختبار، والمفتاح مايتفتحش لأي حد تلقائيًا.
3. اختبار دائم: كل ترجر من التمانية والعشرين لازم يكون فيه اختبار بيثبت إنه بيقبل المفتاح ويرفض غيره.
4. كل ميجريشن بتعيد بناء ترجر: التعريف الحيّ هو المرجع + اختبار الحماية المالي (المعمول).

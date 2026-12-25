# خطة `final.expenses` — شرط بشرط قبل التنفيذ

**التاريخ**: 25 ديسمبر 2026. الترجر: `trg_deduction_decision_actor` (آخر تعريف في
`0050_general_supervisor_self_approval_db_guards.sql`). الهاندلر: `decideDeduction` في
`src/expenses.ts`.

## شروط الترجر على كل انتقال

| # | الشرط (لو اتحقق → رفض) | الانتقال | الهاندلر بيكتبه فين | مطابق؟ |
| --- | --- | --- | --- | --- |
| 1 | الحالة الجديدة = القديمة | أي | — | ✅ (الهاندلر بيمنع بمنطقه) |
| 2 | `last_actor_user_id` فاضي | أي | `last_actor_user_id=?` | ✅ |
| 3 | `last_request_id` فاضي أو <8 حروف أو نفس القديم | أي | `last_request_id=?` بـuuid جديد | ✅ |
| 4 | الفاعل هو اللي أنشأ الطلب (و`admin_created<>1`) | أي | `SELF_APPROVAL_FORBIDDEN` قبلها | ✅ |
| 5 | حساب الفاعل مربوط بنفس الموظف | أي | — | ✅ (المستخدم ده مش هيبقى هو الموظف) |
| 6 | الفاعل هو «هوية» المشرف لنفس الموظف | أي | `SUPERVISOR_IDENTITY_REQUIRED` + مقارنة الهوية | ✅ |
| 7 | الفاعل مش مستخدم فعّال | أي | الجلسة نفسها | ✅ |
| 8 | `pending_supervisor → pending_ops`: لازم مشرف عام فعّال **ومسند** للموظف، وهويته مختلفة عن الموظف، والموظف فعّال | تسليم المشرف | `handoff` → `pending_ops` مع فحص الإسناد | ✅ |
| 9 | **`pending_supervisor → أي حاجة غير `pending_ops``** | تسليم المشرف | مفيش — الهاندلر بيمنع أي قرار غير `handoff` | ⚠️ **ده اللي محتاج ميجريشن** |
| 10 | `pending_ops → approved/rejected/cancelled`: الفاعل لازم ops | قرار ops | فرع ops + `expenses.decide`/`penalties.decide` | ✅ |
| 11 | `approved → applied/cancelled`: الفاعل لازم ops | تطبيق | مفيش مسار بيحرّك `applied` | ✅ (مش مستخدم) |
| 12 | الحالة القديمة مش من التلاتة المسموحين | أي | — | ✅ |
| 13 | `rejected`/`cancelled` من غير سبب ≥3 حروف | رفض/إلغاء | `REASON_REQUIRED` | ✅ |

## الخلاصة

**شرط واحد بس مش مطابق: رقم 9.** الترجر بيمنع المشرف العام إنه يعتمد طلب مصروف من
`pending_supervisor` على طول — وده **صح ومقصود** النهاردة، لأن الاعتماد النهائي لـops. عشان
`final.expenses` يشتغل لازم الميجريشن تضيف انتقال واحد:

```
pending_supervisor → approved | rejected
  بشرط: الفاعل مشرف عام فعّال ومسند للموظف (نفس شرط رقم 8)
      + معاه منح final.expenses + المفتاح الرئيسي للنوع expenses مفتوح
      + سبب موجود لو رفض (شرط 13 زي ما هو)
```

وكل الشروط التانية (4، 5، 6 منع الموافقة على النفس، و13 السبب) تفضل زي ما هي — المفتاح بيدي
«مين يقرر»، مش بيلغي «مين مايقدرش يقرر على نفسه».

**كمان لازم يتأكد قبل التنفيذ**: `trg_employee_expense_approved_monthly_cap` بيقوم على الاعتماد
(`approved`) ويقارن بسقف المصاريف الشهرية بالأساسي — سلوكه مع اعتماد المشرف لازم يتأكد إنه بيحسب نفس
الطريقة (الاختبار هيغطي: اعتماد المشرف على طلب جوّه السقف يعدّي، وطلب فوق السقف يترفض).


## Implemented (migration `0082`)

**Correction after review.** The first draft of `0082` rebuilt `trg_deduction_cap_update` from
`0034`. The live definition comes from `0042`, which re-added the lateness-reservation block and the
salary-cap block; the draft would have removed both. It was rejected and is not deployed. Every
trigger in `0082` is now copied from its **live** definition (`sqlite_master` after the whole chain
up to `0081`), and the only edit in each copy is the transition list. `docs/decisions/` records the
rule: a migration that recreates a trigger copies the live text and adds to it, never a migration
file you happened to read.

### Block-by-block comparison of the four recreated triggers

| Trigger | Live source | Blocks in the live definition | Kept in `0082` | The one edit |
|---|---|---|---|---|
| `trg_deduction_cap_update` | `0042` | period open; field immutability (period, period employee, employee, source type, source id, category, amount, id, created_at, created_by); workflow list; lateness reservations present and `ready`; `SUM` of live deductions + ready lateness + this amount vs the base salary | yes, all five | `pending_supervisor` may also go to `approved` |
| `trg_deduction_cap_insert` | `0045` | period open; lateness gate; atomic counter `payroll_deduction_cap_usage`; cap comparison | untouched | none |
| `trg_deduction_decision_actor` | `0050` | same request id, non-empty and changed; no decision by the creator; no self-approval by employee link or supervisor identity; active actor; assignment scope; ops role on the ops stage; reason on rejection | yes, all | one new branch: assigned supervisor + `final.expenses` + switch + a reason on rejection |
| `trg_deduction_transition_allowlist` | `0059` | the three workflow edges | yes | `pending_supervisor` may also go to `approved`/`rejected` |
| `trg_employee_expense_approved_monthly_cap` | `0053` | employee-origin only; approved + applied of the same period employee; base salary of the period employee | yes, all | also fires on `pending_supervisor -> approved` |

Creation order is part of the contract: `trg_deduction_transition_allowlist` is recreated **last** so
it fires first, and a forbidden transition still answers `DEDUCTION_TRANSITION_NOT_ALLOWED` rather
than a cap code. `tests/deduction-trigger-preservation.test.mjs` asserts every block above is still in
the live definition and that the allowlist stays last.

The one non-matching condition was condition 9, and it lived in **three** live triggers, not one:
`trg_deduction_transition_allowlist` (0059), `trg_deduction_cap_update` (the 0034 definition, which
replaced the 0011 and 0032 ones) and `trg_employee_expense_approved_monthly_cap` (0053). All three
now accept `pending_supervisor -> approved | rejected`; `trg_deduction_decision_actor` gained one
branch and kept every existing rule. Everything else in the table matched the handler as written.

The monthly cap: the handler checks it before approving and returns `409 EXPENSE_MONTHLY_CAP_EXCEEDED`
with `cap_piasters`, `used_piasters`, `remaining_piasters`, `amount_piasters` and an exact message.
The database's insert guard (`trg_deduction_cap_insert`) already keeps the live total of all
deductions at or below the basic salary, so an over-cap approval cannot be reached through the API
today; the check and the widened approval-time cap trigger stay as defence in depth, and the test
proves both the message's exact numbers and the insert-time refusal.

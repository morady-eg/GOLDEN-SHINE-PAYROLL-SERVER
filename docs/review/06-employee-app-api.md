# 06 — واجهة تطبيق الموظف: اللي موجود، والناقص، والمسارات الجديدة

قرار محمد: التطبيق يتكلم مع السيرفر الجديد مباشرة، مفيش طبقة توافق. الملف ده جرد لكل مسار
التطبيق بيقرا منه، وكل حاجة الشاشة محتاجاها ومش موجودة، والمسارات الجديدة المقترحة بأشكالها.
مفيش أي حساب في التطبيق: كل رقم ونص جاهز ييجي من السيرفر.

## 1) المسارات اللي التطبيق بيقرا منها دلوقتي

| المسار | بيرجع إيه النهاردة | الناقص للشاشة |
|---|---|---|
| `GET /auth/me` | `user{id, role, employee_id, must_change_password}` (`src/index.ts:62-65`) | اسم الموظف وكوده وموقعه ووظيفته، حالة الجهاز، حالة الشهر — الشاشة الرئيسية محتاجاهم قبل أي طلب تاني |
| `GET /auth/permissions` | `{permissions:[...]}` (`src/index.ts:91`) | كويس. ينفع يضيف `role` معاهم عشان الشاشة تخفي الزراير من غير تخمين |
| `GET /employees/{id}` | ملف الموظف (`src/employees.ts`) | محتاج `site{id,name}` و`job{id,title}` جاهزين، ومحتاج يرفض طلب ملف مش بتاعه بـ403 |
| `GET /attendance/me` | `{attendance:[{work_date, shift_start_snapshot, shift_end_snapshot, clock_in_at, clock_out_at, late_minutes, status, review_reason}]}` (`src/attendance.ts:258-261`) | **مفيش `id`** — يعني الاعتراض على يوم مستحيل من غير معرف. كمان مفيش اسم الموقع، ولا المسافة، ولا فلتر شهر، و`LIMIT 90` ثابت |
| `GET /finance/deductions` | `{deductions:[...]}` من الليدجر مع فلترة شهر/حالة/نوع (`src/expenses.ts:56-98`) | `amount_piasters` من غير `amount_egp`، ومفيش `month_status` على السطر، ومفيش وصف المصروف نفسه |
| `GET /finance/extra-shifts` | `{requests:[...]}` (`src/extra-shifts.ts:197-208`) | `amount_piasters` من غير `amount_egp`، ومفيش `month_status` |
| `GET /finance/bonuses` | `{bonuses:[...]}` (`src/extra-shifts.ts:216-224`) | `amount_piasters` من غير `amount_egp`، ومفيش `month_status` |
| `GET /me/payslip/{month}` | `state`, `base_salary`, `base_pay`, `earnings{total,items}`, `deductions{requested,withheld,uncollected,items}`, `lateness`, `gross_entitlement`, `net_pay`, `period_status` (`src/me.ts:36-88`) | كل مبلغ داخل `money()` اللي بيرجع `{piasters, amount, currency, unit}` — **مفيش `egp`**. والحالة اسمها `period_status` مش `month_status` |
| `GET /me/money` | ملخص الشهر الجاري بنفس `money()` (`src/me.ts:89-115`) | نفس موضوع `egp`، ومحتاج `month_status` |
| `GET /leave/mine` | `{requests:[{id, rest_date, week_start, status, decision_reason, created_at, decided_at}]}` (`src/weekly-rest.ts:47-52`) | كويس. محتاج بس نوع الطلب لو الشاشة بتعرض أكتر من نوع |
| `GET /notifications` | `{notifications:[...], unread_count}` و`payload_json` **نص** (`src/notifications.ts:14-17`) | التطبيق لازم يفك الـJSON بنفسه؛ الأفضل السيرفر يبعت `payload` كـكائن |
| `GET /app/version` | `update_available`, `update_required`, `latest{...}` (`src/app-releases.ts:36-43`) | كويس |

## 2) المسارات الستة الجديدة (الأسماء النهائية من مالك التطبيق)

### `GET /attendance/preview?lat=&lon=&accuracy_m=`
كل الحساب على السيرفر بنفس دوال البصمة: `siteAt` (`src/attendance.ts:52-60`)، `assignmentForDate`
(`:63-`)، `nearestShift`، `graceFor`.
```json
{ "server_time":"2026-12-25T18:20:00.000Z",
  "site":{"id":"...","name":"...","distance_m":42,"radius_m":120,"inside":true,"accuracy_ok":true},
  "shift":{"id":"...","code":"SH1","name":"صباحي","start_time":"09:00","end_time":"17:00","source":"assigned"},
  "window":{"opens_at":"08:45","closes_at":"12:00","inside":true},
  "punched_today":{"clock_in_at":"08:58","clock_out_at":null,"status":"in_progress"},
  "next_action":"out" }
```
مفيش أي حساب في التطبيق: المسافة والنطاق والنافذة والحالة كلهم من السيرفر.

### `POST /attendance/{id}/objection`
```json
{ "reason":"البصمة دي مش بتاعتي", "punch_id":"اختياري" }
```
الرد: `201 {objection_id, status:"recorded", attendance_status:"pending_review"}`.
جدول جديد `attendance_objections(id, attendance_day_id, employee_id, reason, status, created_by_user_id, request_id, created_at, decided_by_user_id, decided_at, decision_reason)`، وقايمة `GET /me/objections` بحالة كل اعتراض، و`POST /attendance/objections/decision` للمشرف/ops بنفس نمط باقي القرارات.
**الاعتراض بيحوّل اليوم لـ`pending_review`** — واليوم تحت المراجعة مش محسوب في أي حاجة (لا مدفوع ولا مخصوم ولا غياب)، وده متسق مع قاعدة محمد.

### `GET /me/devices` و`DELETE /me/devices/{id}`
`devices` فيها `status IN ('pending','approved','blocked')` (`migrations/0001:18-29`) ومفيش حالة إزالة.
المقترح: ميجريشن تضيف `removed` و`removed_at`، و`DELETE` بيحوّل الحالة لـ`removed` (مش حذف صف، عشان الأثر يفضل)، **وبيرفض حذف الجهاز الحالي** بـ409 عشان الموظف مايقفلش نفسه بره.

### `POST /app/log`
جدول `app_logs(id, user_id, employee_id, level, message, stack, context_json, app_version, device_fingerprint_hash, created_at)`، ومسار أدمن `GET /admin/app-logs` بفلترة بالمستوى والتاريخ، بحد أقصى 200 سطر، ومن غير أي بيانات مالية أو كلمات مرور في `context_json` (فحص على السيرفر).

### `month_status`
مش مسار جديد: حقل `month_status` (`open`/`closed`) في `/me/payslip/{month}` و`/me/money`، و`month_status` على كل سطر في المصروفات والورديات الإضافية والمكافآت، عشان الشيب يبان مع السطر نفسه.

### `idempotency_key` على `POST /attendance/punch`
الحقل **اختياري** عشان الأجهزة القديمة ماتتكسرش، لكن التطبيق الجديد يبعته دايماً. لو موجود:
نفس المفتاح ونفس البصمة → السيرفر يرجّع نفس الرد المخزّن مع `replayed:true` و200. نفس المفتاح
بجسم مختلف → `409 IDEMPOTENCY_KEY_REUSED`. التخزين في `idempotency_keys` الموجودة، مربوطة بالمستخدم.

## 3) الفلوس: `*_egp` على كل مبلغ
`money()` (`src/me.ts:17-20`) بيرجع `{piasters, amount, currency, unit}`. الخطة: يزيد `egp` (نص
جاهز بمنزلتين، من غير أي قسمة في التطبيق) وكل حقل مبلغ خام في مسارات التطبيق ياخد توأمه
`*_egp`: `amount_egp`, `net_pay_egp`, `gross_entitlement_egp`, `base_pay_egp`,
`deductions_*_egp`, `earnings_total_egp`, `lateness_amount_egp`. القروش تفضل زي ما هي للدقة.

## 4) قرارات محتاجة موافقة قبل التنفيذ
1. **الاعتراض بعد إقفال الشهر**: مقترحي إن الاعتراض يتقبل والمرتب لسه مفتوح، وبعد الإقفال يترفض بـ409 `MONTH_CLOSED` — لأن تغيير يوم في شهر مقفول معناه تغيير مرتب مدفوع.
2. **حذف جهاز**: مقترحي `removed` (مش حذف صف) ورفض حذف الجهاز الحالي.
3. **`month_status` على السطور**: المقصود بيها حالة الشهر اللي السطر تابع له، مش حالة السطر نفسه — أأكد الفهم ده.


## 5) المنفَّذ (هيد `e71d889`، ميجريشن `0084`)

المسارات الستة والـ`*_egp` اتنفذوا، والاختبار `tests/employee-app-api.integration.test.mjs` بيمشي
كل واحد منهم من الهاندلر الحقيقي (8/0):

- `GET /attendance/preview` — الموقع والمسافة والنطاق والدقة والوردية والنافذة وبصم النهارده و`next_action`.
- `POST /attendance/{id}/objection` — يسجل، يحوّل اليوم لـ`pending_review` بسبب `OBJECTION`، يرفض اعتراضين مفتوحين، ويرفض شهر مقفول بـ`409 MONTH_CLOSED`، و`GET /me/objections` + `POST /attendance/objections/decision`.
- `GET /me/devices` + `DELETE /me/devices/{id}` — والحذف اتسجل في `device_removals` مش على صف الجهاز، لأن ترجر الأجهزة مابيقبلش قرار من غير ops، والجهاز الحالي بيترفض بـ`409 CURRENT_DEVICE`، والدخول من بصمة متشالة بيرجع `409 DEVICE_REMOVED`.
- `POST /app/log` + `GET /admin/app-logs` — والـcontext بيتنضف من أي مفتاح شبه باسورد أو توكن (`[redacted]`)، والقراءة بـ`audit.read` بس.
- `month_status` على الـpayslip و`/me/money` وعلى كل سطر في المصروفات والورديات الإضافية والمكافآت.
- `idempotency_key` على البصمة: نفس المفتاح ونفس الجسم → نفس الرد مع `replayed:true`؛ جسم مختلف → `409 IDEMPOTENCY_KEY_REUSED`.
- `id` بقى في `/attendance/me`، و`/auth/me` بيرجع الموظف وموقعه ووظيفته وحالة الجهاز وحالة الشهر، و`/notifications` بيرجع `payload` كائن.

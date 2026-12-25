# الجزء الرابع — الموظفين والمواقع والوظائف والإشراف

الملفات: `src/employees.ts`، `src/organization.ts`، `src/supervisor-assignments.ts`، والجزء المتعلق
بيهم في `src/index.ts`. الأرقام هنا من الملفات زي ما هي على الفرع `fix/part-one-api`.

## 1. الموظفون

**قراءة القايمة** (`src/employees.ts:27`): مفتاح `employees.read` أول حاجة، وبعدها تقسيم بالنطاق:
- **المشرف العام** بيشوف بس الموظفين المسندين ليه في `general_supervisor_assignments` و`is_active=1`
  (`src/employees.ts:49-51`). أي `site_id` أو بحث بيضيّق النتيجة، ومستحيل يوسّعها — الشرط بيتكتب
  جوه الـSQL نفسه، مش بعد ما النتيجة ترجع.
- مدير التشغيل والمدير العام ونائب المدير: بيشوفوا الكل (`src/employees.ts:52`).
- أي دور تاني: 403، حتى لو معاه المفتاح.

**قراءة موظف واحد** (`src/organization.ts:150`): الموظف بيشوف ملفه، وغير كده لازم `employees.read`.
**مفيش تحديد نطاق للمشرف العام هنا** — يعني مشرف عام معاه `employees.read` يقدر يفتح ملف أي موظف في
الشركة (بالموبايل اللي في الملف) لو عرف الـid. القايمة متحددة بالنطاق، والملف المفرد لأ. ده فرق بين
المسارين لازم يتقفل.

**مرتب الموظف** (`src/organization.ts:159`): الدور لازم يكون واحد من (ops، gm، deputy، employee)،
والموظف يشوف مرتبه بس. المشرف العام مرفوض — وده مطابق لـ`roles.md`: «ميظهرش ليه غير الموظفين اللي
تحت منه … **مفيش مرتبات**». بس الحارس هنا **دور مش مفتاح**، فمفيش طريقة من شاشة الصلاحيات تمنع نائب
المدير من المرتبات لو محمد عايز.

**حفظ الموظف** (`src/organization.ts:101`): مفتاح `employees.manage`. بيتحقق من: كود 2-40 حرف، اسم
2-160، الوظيفة والموقع لازم يكونوا **موجودين وفعّالين** (`:118`)، الموبايل `01` و11 رقم، القومي 14
رقم. تاريخ التعيين **مستحيل يتغير** بعد أول مرتب أو حضور أو إجازة (`:127`)، وتاريخ إنهاء الخدمة
مستحيل يتغير بعد ما الشهر يتجمّد في المرتبات (`:123`). الحالة لازم تكون active/suspended/terminated،
وterminated لازم معاه تاريخ، وغير terminated مايكونش معاه تاريخ (`:121`).

**الملاحظة المهمة**: `supervisor_employee_id` **مستحيل يتكتب من الـAPI**. أي قيمة غير فاضية بترجع
`USE_GENERAL_SUPERVISOR_ASSIGNMENT_ENDPOINT` (`src/organization.ts:111`)، وبعدها فيه كود فحص الدورة
(`SUPERVISOR_CYCLE`، `:133`) **مش بيتنفذ أبدًا** لأنه بعد الـreturn. العمود موجود في الجدول وبيترجع
في القراءة، بس مفيش طريق يكتبه. القرار: يا نشيله من الجدول والكود، يا نفتحله مسار.

## 2. المواقع

**القراءة** (`src/organization.ts:42`): مفتاح `sites.read`. المشرف العام بيشوف المواقع اللي فيها موظف
مسند ليه بس (`:44-47`) — نفس منطق النطاق، بس من ناحية الموقع.

**الحفظ** (`src/organization.ts:64`): مفتاح `sites.manage`. الكود بحروف كبيرة، الاسم 2-120، والتعديل
بيحتاج `updated_at` القديم (optimistic lock)، فلو حد تاني عدّل قبلك بترجع `NOT_FOUND` مش تعديل أعمى.

**العقد** (`src/organization.ts:26`): العقد = تاريخ بداية + عدد شهور، وتاريخ النهاية **بيتحسب** ومش
بيتاخد من العميل. الحساب بيقصّ لآخر يوم في الشهر القصير: عقد من 31 يناير لشهر ينتهي 28 فبراير.
الحقول التلاتة بتتحرك مع بعض (`:34`)، وأي ناقص أو زيادة بترجع `INVALID_CONTRACT`.

ناقص هنا: **مفيش فحص تعاقب عقود** — تقدر تحط عقد جديد يبدأ قبل ما القديم يخلص، ومفيش صف تاريخي
للعقود القديمة (التعديل بيكتب `site.updated` في الـaudit بالقديم والجديد، فالأثر موجود في الـaudit بس
مش في جدول).

## 3. الوظائف

`listJobs` (`src/organization.ts:54`) بيتقفل بـ`employees.read` — يعني أي حد بيقرا الموظفين بيقرا
الوظائف. `saveJob` (`:88`) بيتقفل بـ`employees.manage`، والكود والاسم بنفس قواعد الموقع، والتعديل
بنفس الـoptimistic lock، والصراع بيرجع `JOB_CONFLICT`.

الوظيفة هنا **اسم بس** (`code`, `title`, `is_active`). مفيش ربط بين الوظيفة والمرتب — المرتب في
`employee_salary_history` لكل موظف بتاريخ سريان.

## 4. الإشراف (ربط المشرف العام بالموظفين)

الملف `src/supervisor-assignments.ts`. كل المسارات لمدير التشغيل بس، زائد مفتاح:
- القراءة (`:20`): `users.read`.
- التعديل (`:25`): `users.manage`.

أربع عمليات في مسار واحد (`:27`): `assign`, `remove`, `set_identity`, `preserve_suspended`.
- **assign**: لو فيه صف غير فعّال بيرجّعه (`:66`)، ولو فيه صف فعّال بيرجع `ASSIGNMENT_ALREADY_ACTIVE`.
- **remove**: بيوقف الصف الفعّال، ولو اتغير في نفس اللحظة من حد تاني بيرجع `CONCURRENT_ASSIGNMENT_CHANGE`.
- **preserve_suspended**: بيحفظ الربط لموظف موقوف بـ`is_active=0` عشان يرجع لوحده لما يتفعّل.
- **set_identity**: بيربط حساب المشرف العام بملف موظف (عشان يبان في الإداريين) — وده اللي بيمنع
  `SELF_ASSIGNMENT_FORBIDDEN`.

كل عملية ليها صف `audit_events` بالقديم والجديد و`request_id`.

**ملاحظة على الـaudit**: في `assign` الجديد، `before_json` مكتوب `{"is_active":false}` (`:83`) —
حالة "قبل" **مختلقة**، مفيش صف كان موجود أصلًا. الصح `NULL` زي باقي مسارات الإنشاء. مش خطر، بس
سجل بيتقال عليه حاجة مش حقيقية.

## 5. التجاوز الفردي بقى يدي صلاحية (تنفيذ قرار محمد)

**قبل**: `effectivePermissions` (`src/authorization.ts:13`) كان بياخد سقف الدور وبيشيل منه بس. أي
`grant` لمفتاح برّه السقف كان بيتكتب في الجدول وبعدين **يتجاهل** — صف بيقول "ممنوح" ومش بيدي حاجة.

**بعد**: الـ`grant` بيضيف المفتاح فعليًا، والـ`revoke` بيشيل. وده مطابق للي محمد طلبه: «التجاوز
الفردي لازم يدي صلاحية فوق سقف الدور، مش يشيل بس».

الاستثناءات الثابتة (`src/authorization.ts:8`): `payroll.close`, `payroll.approve`, `payroll.adjust`,
`users.manage`, `permissions.manage`, `employees.manage`, `expenses.admin` — **مينفعش تتمنح لحد**.
محمد حدد مفاتيح الفلوس (تعديل مرتب، إغلاق شهر، حذف). أنا ضفت معاهم مفاتيح **توزيع الصلاحيات والأدوار
وحذف الموظفين** لأن منحها لحد تاني معناه إن حد غير مدير التشغيل يقدر يوزّع أو يحذف — وده عكس القاعدة
الثابتة في `roles.md`: «اللي بيدي الصلاحيات مدير التشغيل» و«مينفعش بأي حال من الأحوال». لو محمد عايز
حتى دول قابلين للمنح، القايمة في سطر واحد.

قواعد تانية اتغيرت معاه:
- `grant` لمفتاح ممنوع → `PERMISSION_NOT_GRANTABLE` **403** (`src/permissions.ts:58`).
- `revoke` لمفتاح برّه السقف ومش ممنوح أصلًا → `PERMISSION_OUTSIDE_ROLE_CEILING` **409** (`:60`).
- `revoke` لمفتاح **ممنوح** مسموح دايمًا — لازم تقدر تسحب اللي أنت منحته.
- `grant` على صف ممنوح بالفعل → `PERMISSION_ALREADY_GRANTED` **409** (`:62`) بدل ما يتكتب صف ميت.
- كل منح أو سحب بيكتب `audit_events` بالسبب (`changed_by`, `reason`, قبل/بعد) — الترجرات القديمة في
  `migrations/0044_permission_override_audit_guards.sql` شغالة زي ما هي.

**قاعدة البيانات كانت بتمنع المنح أصلًا**: ترجر `trg_permission_override_insert_guard` في 0044 كان
بيرفض أي `effect<>'revoke'`. فمفيش تنفيذ في الكود كان هينفع من غير ما نغيّر الترجر. الشغل اتعمل في
**`migrations/0075_permission_grant_above_ceiling.sql`**: بيعيد كتابة ترجري الإدخال والتعديل بس —
المنح مسموح فوق السقف، والمفاتيح السبعة المحجوزة مرفوضة **في قاعدة البيانات كمان** مش في الـAPI بس،
وكل شروط الأمان القديمة باقية (ops فعّال، مش لنفسه، الهدف فعّال، ومينفعش ops اللي `permissions.manage`
بتاعته مسحوبة يعدّل).

الاختبارات: `tests/permission-grant.integration.test.mjs` (6 حالات على سلسلة الميجريشن الحقيقية) +
`tests/authorization.test.mjs` و`tests/permissions-audit.test.mjs` اتحدّثوا للقاعدة الجديدة.

## 6. الـ45 مفتاح مقابل الـ57 اللي في الإنتاج

محمد قال 56؛ العدّ الفعلي من `prod_rules_permission_keys-17339bd6.txt` = **57 صف** (`rows: 57`)،
والقايمة الجديدة = **45 مفتاح** (`src/authorization.ts:1`).

الخلاصة: **38 مفتاح إنتاج ليهم مقابل في الجديد** (بعضهم مدموج في مفتاح واحد)، و**19 مفتاح مفيش لهم
مقابل**، منهم **6 الاعتماد النهائي**.

| # | مفتاح الإنتاج | الاسم | النوع | في السيرفر الجديد |
| --- | --- | --- | --- | --- |
| 1 | `manage_employees` | إدارة الموظفين (إنشاء/تعديل) | add | `employees.manage` |
| 2 | `delete_employee` | حذف موظف | delete | — |
| 3 | `manage_salary` | تغيير المرتب | edit | `payroll.adjust` |
| 4 | `manage_photos` | صور/مستندات الموظف | edit | — (بيستخدم employees.manage، `src/photos.ts:111`) |
| 5 | `employees_read` | قراءة الموظفين | view | `employees.read` |
| 6 | `attendance_read` | قراءة الحضور | view | `attendance.read` |
| 7 | `review_attendance` | مراجعة البصمات | approve | `attendance.review` |
| 8 | `edit_attendance` | تعديل البصمات | edit | `attendance.edit` |
| 9 | `absence_excuse` | إذن غياب | edit | — (مدموج في attendance.edit) |
| 10 | `leave_read` | قراءة الإجازات | view | `leave.read` |
| 11 | `decide_leave` | اعتماد أو رفض الإجازات | approve | `leave.decide` |
| 12 | `edit_leave` | تعديل طلب إجازة | edit | — |
| 13 | `catalog_read` | قراءة كتالوج الجزاءات | view | `penalties.read` |
| 14 | `manage_catalog` | كتالوج الجزاءات | edit | `penalties.manage` |
| 15 | `create_penalty` | إنشاء جزاء | add | `penalties.create` |
| 16 | `decide_penalty` | اعتماد جزاءات المشرفين | approve | `penalties.decide` |
| 17 | `edit_penalty` | تعديل جزاء | edit | `penalties.manage` |
| 18 | `void_money` | إلغاء جزاء أو مكافأة | delete | — |
| 19 | `create_bonus` | إنشاء مكافأة | add | `bonuses.manage` |
| 20 | `edit_bonus` | تعديل مكافأة | edit | `bonuses.manage` |
| 21 | `decide_bonus` | اعتماد أو رفض مكافأة | approve | — |
| 22 | `create_extra_shift` | إنشاء تطبيق | add | `extra_shifts.manage / extra_shifts.request` |
| 23 | `decide_extra_shift` | اعتماد التطبيقات | approve | `extra_shifts.confirm` |
| 24 | `admin_expense` | تسجيل مصاريف على أي موظف (أدمن) | add | `expenses.admin` |
| 25 | `decide_expense` | اعتماد المصاريف | approve | `expenses.decide` |
| 26 | `edit_expense` | تعديل مصروف (صاحبه قبل القرار) | edit | — |
| 27 | `confirm_receipt` | تأكيد استلام مصروف | edit | — |
| 28 | `expenses_read` | قراءة المصاريف | view | `expenses.read` |
| 29 | `money_read` | قراءة الجزاءات والمكافآت والتطبيقات | view | `money.read (معرّف ومش مستخدم في أي حارس)` |
| 30 | `payroll_read` | قراءة المرتبات | view | `payroll.read` |
| 31 | `payroll_close` | قفل وفتح الشهر | approve | `payroll.close` |
| 32 | `approvals_read` | قراءة طابور الاعتمادات | view | — |
| 33 | `approvals_decide` | اعتماد قرارات المشرفين | approve | — |
| 34 | `manage_sites` | إدارة المواقع | edit | `sites.manage` |
| 35 | `sites_read` | قراءة المواقع | view | `sites.read` |
| 36 | `manage_shifts` | إدارة الورديات | edit | `shifts.manage` |
| 37 | `shifts_read` | قراءة الورديات | view | — |
| 38 | `manage_supervisors` | ربط المشرفين | edit | — (users.manage للأدمن) |
| 39 | `supervisors_read` | قراءة المشرفين | view | — |
| 40 | `my_team_read` | قراءة فريقي ومواقعه | view | — (النطاق من general_supervisor_assignments) |
| 41 | `reports_read` | قراءة تقارير الحضور ودليل الموظفين | view | `reports.read (معرّف ومش مستخدم في أي حارس)` |
| 42 | `settings_read` | قراءة الإعدادات | view | — |
| 43 | `settings_write` | تعديل الإعدادات وقواعد الحضور | edit | — (إعدادات التأخير بـ attendance.edit) |
| 44 | `attendance_rules_read` | قراءة قواعد الحضور | view | — |
| 45 | `manage_permissions` | إدارة الصلاحيات والأدوار | edit | `permissions.manage` |
| 46 | `permissions_read` | قراءة الصلاحيات | view | `permissions.read` |
| 47 | `permissions_write` | تعديل الصلاحيات | edit | `permissions.manage` |
| 48 | `manage_devices` | إدارة الأجهزة | edit | `devices.manage` |
| 49 | `view_locks` | الأقفال وفكها | view | — (الدور + payroll.read، `src/admin-locks.ts:29`) |
| 50 | `reset_password` | إعادة تعيين كلمة السر | edit | — (devices.manage، `src/identity.ts:136`) |
| 51 | `logout_user` | تسجيل خروج مستخدم | edit | — |
| 52 | `final_expenses` | اعتماد نهائي: مصاريف | approve | — |
| 53 | `final_leave` | اعتماد نهائي: إجازة أسبوعية | approve | — |
| 54 | `final_attendance` | اعتماد نهائي: بصمات محتاجة مراجعة | approve | — |
| 55 | `final_extra_shifts` | اعتماد نهائي: تطيلقات | approve | — |
| 56 | `final_worktime` | اعتماد نهائي: تغيير وقت العمل | approve | — |
| 57 | `final_site_move` | اعتماد نهائي: نقل موقع | approve | — |

**الـ19 الناقصين، ومكانهم الحالي في السيرفر الجديد:**

| المفتاح الناقص | اللي بيحصل دلوقتي |
| --- | --- |
| `delete_employee` | مفيش حذف موظف أصلًا؛ الحالة `terminated` بدل الحذف (`src/organization.ts:121`). |
| `edit_leave` | مفيش تعديل طلب إجازة — الطلب بيتقدّم ويتعتمد/يترفض بس. |
| `void_money` | مفيش إلغاء جزاء أو مكافأة بعد الإنشاء. |
| `decide_bonus` | `bonuses.manage` بس — مفيش فصل بين «ينشئ» و«يعتمد» المكافأة. |
| `edit_expense` | مفيش تعديل مصروف قبل القرار؛ `expenses.review` بيحوّل و`expenses.decide` بيقرر (`src/expenses.ts:110`). |
| `confirm_receipt` | مفيش تأكيد استلام مصروف. |
| `approvals_read` / `approvals_decide` | مفيش طابور اعتمادات واحد؛ كل نوع طلب ليه مساره ومفتاحه. |
| `shifts_read` | قراءة الورديات بقت `shifts.manage` أو `attendance.read` (`src/attendance.ts:145`). |
| `supervisors_read` / `manage_supervisors` | `users.read` / `users.manage` للأدمن بس (`src/supervisor-assignments.ts:20,25`). |
| `settings_read` / `settings_write` / `attendance_rules_read` | إعدادات التأخير بـ`attendance.read` للقراءة و`attendance.edit` للكتابة (`src/lateness-settings.ts`). مفيش مفتاح إعدادات عام. |
| `logout_user` | مفيش تسجيل خروج لمستخدم من الأدمن (فيه سحب جلسات في تغيير كلمة السر بس). |
| الستة `final_*` | **مفيش أي واحد منهم** — التفاصيل في البند اللي بعده. |

**الـ6 اللي موجودين ومش مستخدمين في أي حارس** — معرّفين في القايمة وفي سقوف الأدوار، بس مفيش مسار
بيسأل عنهم: `self.view`، `reports.read`، `money.read`، `attachments.read`، `notifications.manage`.
يعني منحهم أو سحبهم من شاشة الصلاحيات **مش بيغيّر حاجة**، وده بالظبط الصف الميت اللي محمد رافضه.
(التقارير بتتقفل بـ`attendance.read` و`payroll.read` — `src/reports.ts:17,55`.)

## 7. مفاتيح الاعتماد النهائي الستة

`roles.md` (19 ديسمبر، 15:52) بيسميهم صريح: **مصاريف، إجازة أسبوعية، بصمات محتاجة مراجعة، تطبيقات،
تغيير مواعيد العمل، نقل موقع** — «ops يقدر يخلي المشرف العام يتجاوز اعتمادي، مفتاح لكل نوع، تتدي
للدور كله أو لشخص واحد».

**ولا واحد منهم موجود في السيرفر الجديد.** اللي موجود:
- `expenses.decide` — اعتماد مصاريف، بيدور على **نائب المدير** (`deputy_accounts`) في سقفه.
- `extra_shifts.confirm` — تأكيد وردية إضافية للمشرف العام.
- `attendance.review` — مراجعة بصمة.
- `leave.decide` — اعتماد إجازة (بس في سقف ops بس؛ المشرف العام مش معاه).
- تغيير مواعيد العمل ونقل الموقع: مفيش مفتاح ليهم أصلًا؛ التعديل بيمر على `attendance.edit` /
  `sites.manage` اللي المشرف العام مش معاه.

يعني **الفكرة كلها مش موجودة**: مفيش حاجة اسمها «اعتماد نهائي» منفصل عن الاعتماد العادي، ومفيش مفتاح
يتدي للمشرف العام يخليه يتجاوز اعتماد ops في نوع معين. عشان تتعمل محتاجة: 6 مفاتيح جديدة، وجدول
`approval_bypass` أو عمود في التجاوزات، وفحص في كل نوع طلب. **محتاج قرار قبل ما أبدأ** لأنها بتغيّر
شكل جدول الصلاحيات وسقوف الأدوار.

## 8. محتاج قرار من محمد

1. **حذف الموظف**: السيرفر الجديد مش فيه حذف خالص، والإنتاج فيه `delete_employee`. نكمّل بالحالة
   `terminated` (الأوضح قانونيًا وأسلم للمرتبات) ولا نضيف مفتاح حذف؟
2. **الاعتماد النهائي الستة**: تتعمل دلوقتي كجزء من توحيد السماحية، ولا تتأجل لحد ما الصلاحيات تقف؟
3. **نطاق المشرف العام**: الكود بيسند **موظف بموظف** (`general_supervisor_assignments`)، و`roles.md`
   (29 نوفمبر) بيقول النطاق **بالموقع**: «كل موقع مربوط بمشرف عام واحد … والمشرف بيشوف كل حاجة في
   مواقعه لوحده». مين يحكم؟ (مغيّرتش حاجة لحد ما تقول.)
4. **ملف الموظف المفرد للمشرف العام**: أقفله على المسندين ليه زي القايمة، ولا يفضل مفتوح لكل موظف؟
5. **`supervisor_employee_id`**: يتشال من الجدول، ولا يتفتحله مسار كتابة؟

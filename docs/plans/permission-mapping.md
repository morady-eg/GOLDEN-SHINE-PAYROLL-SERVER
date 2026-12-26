# خريطة نقل الصلاحيات من السيرفر القديم للجديد

**التاريخ:** 25 ديسمبر 2026 · المصدر: `role-map-5f47ba68.json` (سطر 1511 من السكريبت المنشور).

القديم بيخزّن صلاحيات الأدوار في **كود الـWorker**، مش في الداتابيز: على production جدول `role_permissions` صفر صفوف و`permissions` صفر صفوف. فالنقل مش نسخ جداول — هو **جدول تحويل صريح مفتاح بمفتاح**. وأي تحويل بيفترض «رتبة أعلى = كل مفاتيح الأقل» هيكسر الصلاحيات، لأن الـgm مش أعلى من الـgs.

## جدول التحويل: ٥٨ مفتاح قديم

| المفتاح القديم | المفتاح الجديد | ملاحظة |
|---|---|---|
| `absence_excuse` | **مفيش مقابل** | مفيش مقابل — القديم بيسمح بعذر غياب؛ الجديد بيعالج الغياب بالمراجعة (`attendance.review`) أو التعديل (`attendance.edit`) |
| `admin_expense` | `expenses.admin` |  |
| `approvals_decide` | `payroll.approve` |  |
| `approvals_read` | `payroll.read` |  |
| `attendance_read` | `attendance.read` |  |
| `attendance_rules_read` | `attendance.rules` |  |
| `catalog_read` | **مفيش مقابل** | مفيش مقابل — قراءة كتالوج؛ أقرب بديل `extra_shifts.read` بس ده مش نفس الحاجة |
| `confirm_receipt` | **مفيش مقابل** | مفيش مقابل — تأكيد استلام؛ مفيش مفهوم مقابل في الجديد |
| `create_bonus` | `bonuses.manage` |  |
| `create_extra_shift` | `extra_shifts.manage` |  |
| `create_penalty` | `penalties.create` |  |
| `decide_bonus` | `bonuses.manage` |  |
| `decide_expense` | `expenses.decide` |  |
| `decide_extra_shift` | `extra_shifts.manage` |  |
| `decide_leave` | `leave.decide` |  |
| `decide_penalty` | `penalties.decide` |  |
| `delete_employee` | `employees.delete` |  |
| `edit_attendance` | `attendance.edit` |  |
| `edit_bonus` | `bonuses.manage` |  |
| `edit_expense` | `requests.add` |  |
| `edit_leave` | `leave.decide` |  |
| `edit_penalty` | `penalties.manage` |  |
| `employees_read` | `employees.read` |  |
| `expenses_read` | `expenses.read` |  |
| `final_attendance` | `final.attendance` |  |
| `final_expenses` | `final.expenses` |  |
| `final_extra_shifts` | `final.extra_shifts` |  |
| `final_leave` | `final.leave` |  |
| `final_site_move` | `final.site_move` |  |
| `final_worktime` | `final.worktime` |  |
| `leave_read` | `leave.read` |  |
| `logout_user` | `users.manage` |  |
| `manage_catalog` | `extra_shifts.manage` |  |
| `manage_devices` | `devices.manage` |  |
| `manage_employees` | `employees.manage` |  |
| `manage_permissions` | `permissions.manage` |  |
| `manage_photos` | `employees.manage` |  |
| `manage_salary` | **مفيش مقابل** | مفيش مقابل — كتابة المرتب؛ الجديد فيه `employees.salary.read` قراءة بس، والكتابة بقت `employee_salary_history` بترجر |
| `manage_shifts` | `shifts.manage` |  |
| `manage_sites` | `sites.manage` |  |
| `manage_supervisors` | `users.manage` |  |
| `money_read` | **مفيش مقابل** | مفيش مقابل — أقرب بديل `payroll.read` |
| `my_team_read` | **مفيش مقابل** | مفيش مقابل — أقرب بديل `employees.read` مع `general_supervisor_assignments` |
| `payroll_close` | `payroll.close` |  |
| `payroll_read` | `payroll.read` |  |
| `permissions_read` | `permissions.read` |  |
| `permissions_write` | `permissions.manage` |  |
| `reports_read` | **مفيش مقابل** | مفيش مقابل — التقارير في الجديد مسارات بـ`audit.read`/`payroll.read` |
| `reset_password` | `users.manage` |  |
| `rest_day_cancel` | **مفيش مقابل** | مفيش مقابل — إلغاء راحة؛ الجديد `weekly_rest.manage` للجدول كله |
| `review_attendance` | `attendance.review` |  |
| `settings_read` | **مفيش مقابل** | مفيش مقابل — قراءة الإعدادات؛ الجديد `permissions.read` للقراءة و`permissions.manage` للكتابة |
| `settings_write` | `permissions.manage` |  |
| `shifts_read` | `shifts.manage` |  |
| `sites_read` | `sites.read` |  |
| `supervisors_read` | `users.read` |  |
| `view_locks` | **مفيش مقابل** | مفيش مقابل — أقفال الحساب بقت داخل `security` ومفيش مفتاح ليها |
| `void_money` | `payroll.adjust` |  |

## الفرق لكل دور

| الدور القديم | الدور الجديد | مفاتيحه القديمة | مقابلها الجديد | سقف الدور في الجديد | هيكسب | هيفقد |
|---|---|---|---|---|---|---|
| employee | employee | 8 | 4 | 9 | `attendance.punch`, `bonuses.read`, `extra_shifts.read`, `extra_shifts.request`, `leave.read`, `self.attendance.read`, `self.payroll.read`, `self.view` | `employees.read`, `shifts.manage`, `sites.read` |
| gs | general_supervisor | 24 | 19 | 12 | `bonuses.read`, `expenses.review`, `extra_shifts.confirm`, `extra_shifts.read`, `requests.add` | `attendance.rules`, `expenses.decide`, `expenses.read`, `extra_shifts.manage`, `final.attendance`, `final.expenses`, `final.extra_shifts`, `final.leave`, `final.site_move`, `final.worktime`, `leave.decide`, `shifts.manage` |
| gm | gm | 20 | 15 | 13 | `audit.read`, `bonuses.read`, `employees.salary.read`, `extra_shifts.read`, `penalties.read`, `self.view` | `attendance.rules`, `final.attendance`, `final.expenses`, `final.extra_shifts`, `final.leave`, `final.site_move`, `final.worktime`, `shifts.manage` |
| ops | ops_manager | 56 | 35 | 54 | `app.releases`, `attendance.punch`, `attendance.review.override`, `audit.identity.read`, `audit.read`, `bonuses.read`, `employees.salary.read`, `expenses.review`, `extra_shifts.confirm`, `extra_shifts.read`, `extra_shifts.request`, `payroll.calculate`, `payroll.write`, `penalties.read`, `requests.add`, `self.attendance.read`, `self.payroll.read`, `self.view`, `weekly_rest.manage` | — |

## اللي محمد لازم يقرره

1. **`my_team_read`**: الـgs شايف فريقه في القديم. في الجديد مفيش مفتاح لده — الشوف بيجي من `general_supervisor_assignments` مش من صلاحية. القرار: نسيبه كده، ولا نضيف مفتاح؟
2. **`manage_salary`**: القديم فيه كتابة مرتب، الجديد قراءة بس. مين يكتب المرتب في الجديد؟
3. **`confirm_receipt` و`view_locks` و`absence_excuse` و`reports_read` و`catalog_read` و`money_read`**: مفيش مقابل. القرار: تتشال من تجربة المستخدم، ولا نضيف مفاتيح جديدة؟
4. **`rest_day_cancel`**: في الكود ومش في الكتالوج القديم. القرار: يتجاهل ولا يتحوّل؟
5. **الـgm**: ناقصه ٧ موجودة للـgs، وعنده ٣ زيادة. ده مقصود في القديم — القرار: يفضل زي ما هو بعد النقل؟
6. **مستخدم ١٠٤ (محمد راضي محمد، كود ٧٠٠٤)**: معندوش مستخدم خالص، يعني مش قادر يدخل التطبيق. مش قرار تقني.
7. **صفّان تجريبيان مستثنيان من النقل**: مستخدم ١٣٢ «اختبار ويب — يتحذف» ومستخدم ٢٠٢ «محمود راضي — TEST (لا يُحسب)» — بيانات تجريبية مش موظفين.

**ملاحظة:** `ops` و`gm` مالهمش سجل موظف، ولازم يفضلوا كده بعد النقل.

## ليه «السقف = مفاتيحه القديمة بعد التحويل» مش ينفع حرفياً

جرّبتها على الأدوار الأربعة، والنتيجة إنها **بتشيل قدرات أساسية**:

| الدور | السقف الحالي | المفاتيح القديمة بعد التحويل | هيتشال لو طبّقناها حرفياً |
|---|---|---|---|
| `employee` | ٩ | ٨ | `attendance.punch`, `self.view`, `self.attendance.read`, `leave.read`, `extra_shifts.request`, `bonuses.read` |
| `gs` | ١٢ | ٢٢ | `bonuses.read`, `expenses.review`, `extra_shifts.confirm`, `requests.add` |
| `gm` | ١٣ | ١٨ | `audit.read`, `bonuses.read`, `employees.salary.read`, `penalties.read`, `self.view` |
| `ops` | ٥٤ | ٣٩ | ١٥ مفتاح منهم `payroll.write`, `self.view`, `attendance.punch`, `audit.read` |

**السبب:** قايمة مفاتيح الدور القديم **مش وصف كامل** للي الدور بيقدر يعمله. الموظف في القديم معندوش مفتاح «بصمة» ولا «يشوف ملفه» — القدرات دي كانت **بالدور نفسه** في كود الـWorker المنشور، مش بمفتاح. فبناء السقف الجديد من القايمة لوحدها بيسحب من الموظف إنه يبصم.

**يعني التحويل الصحيح محتاج حاجتين:**
1. المفاتيح القديمة بعد التحويل (جاهزة في الجدول فوق).
2. **القدرات اللي القديم بيمنحها بالدور من غير مفتاح** — ودي عند المشغّل، لأنها في كود السكريبت المنشور مش في `role-map.json`.

السقف الجديد = الاتنين مع بعض. لحد ما الجزء التاني يوصل، **مفيش تعديل على `ROLE_CEILINGS`** — أي تعديل دلوقتي هيسحب قدرة من حد.

## مراجعة الـwatchlist (٢٠ بند) — متأكد مقابل تحليل

كل بند اتفحص على الحارس الحقيقي في `src/`، مش على السقف. النتيجة:

| # | الدور | القدرة | الحارس الحقيقي | الحكم |
|---|---|---|---|---|
| 1 | employee | قايمة مصاريفه | `self.payroll.read` (`src/expenses.ts:61`) | **متأكد** — موجود في سقفه، البند غلط |
| 2 | employee | تعديل طلبه | `requests.add` (`src/expenses.ts:145`) | **متأكد** — موجود |
| 3 | employee | تأكيد استلام المصروف | مفيش مسار في الجديد | **مفيش مفتاح** — قرار محمد |
| 4 | employee | إلغاء طلب إجازته | `requests.add` + `leave.read` (`src/weekly-rest.ts:17,47`) | **متأكد** — موجود |
| 5 | employee | جزاءاته هو | `self.payroll.read` (`src/expenses.ts:66`) | **متأكد** — موجود |
| 6 | employee | شيفتات مواقعه | `listShifts` بلا أي حارس (`src/attendance.ts:147`) | **مكانش قدرة** — مفتوح للجميع |
| 7 | employee | إحصائياته وتقريره | تقريره: فحص الملكية في `src/reports.ts:73`؛ تقرير الفريق: `attendance.read` (`src/reports.ts:17`) | **مكانش خسارة** — تقريره على `/reports/employee/{id}` بلا مفتاح، وتقرير الفريق مقفول عليه |
| 8 | employee | أجهزته والإشعارات والشات | مفيش مفاتيح في الكتالوج | **مفيش مفتاح** — قرار محمد |
| 9 | gs | قرار الإجازة | `leave.decide` (`src/weekly-rest.ts:69`) | **اتضاف للسقف** (`0089`) |
| 10 | gs | إذن الغياب | `attendance.review` (`src/objections.ts:66`) | **متأكد** — موجود |
| 11 | gs | جزاءات فريقه | `penalties.create` (`src/penalties.ts:77`) | **متأكد** — موجود |
| 12 | gs | قواعد الحضور (قراءة) | `attendance.rules` | **NON_GRANTABLE** — قرار محمد |
| 13 | gs | قايمة الموافقات | مفيش مفتاح `approvals` في الكتالوج | **مفيش مفتاح** — قرار |
| 14 | gm | إصدارات التطبيق | `app.releases` | **NON_GRANTABLE** — قرار |
| 15 | gm | الرقم القومي | `audit.identity.read` | **NON_GRANTABLE** — قرار |
| 16 | gm | قايمة الأجهزة | `devices.manage` | **NON_GRANTABLE** — قرار |
| 17 | gm | إلغاء الراحات | `weekly_rest.manage` | **NON_GRANTABLE** — قرار |
| 18 | gm | قراءة الإعدادات | `permissions.read` (`src/settings.ts`) | **متأكد** — مش في سقف gm → قرار |
| 19 | gm | قايمة المشرفين | `users.read` | **متأكد** — موجود |
| 20 | gm | أخطاء التطبيقات | مفيش مفتاح | **مفيش مفتاح** — قرار |

**الحصيلة:** بند واحد اتضاف للسقف (`leave.decide` للمشرف)، و٧ بنود «مكانش قدرة» أو «موجود أصلاً»، و٧ بنود محجوزة أو بلا مفتاح = قرار محمد. **مفيش بند تحليل مفتوح** — رقم ٧ اتقفل بالدليل تحت.

### إغلاق البند ٧ — إحصائيات الموظف وتقريره

اتفحص بالتشغيل، مش بالقراءة. موظف عادي (من غير أي استثناءات) على قاعدة D1 فيها الميجريشنز كلها:

| الطلب | النتيجة |
|---|---|
| `GET /reports/attendance?from=2026-12-01&to=2026-12-26` | **403 `FORBIDDEN`** |
| `GET /reports/attendance?...&employee_id=<نفسه>` | **403 `FORBIDDEN`** |
| `GET /reports/employee/<نفسه>` | **200** — بيرجّع بياناته وإحصائية حضوره لآخر ٣٠ يوم |
| مفاتيحه الفعلية | `attendance.punch`, `bonuses.read`, `extra_shifts.read`, `extra_shifts.request`, `leave.read`, `requests.add`, `self.attendance.read`, `self.payroll.read`, `self.view` |

يعني: قدرة «إحصائياته وتقريره» موجودة على مسار تاني اسمه `/reports/employee/{id}`، وحارسه **ملكية** (`actor.employeeId === employeeId`) مش مفتاح، فمش محتاج أي إضافة للسقف. و`/reports/attendance` ونسخته الـPDF (اللي بتنادي نفس الدالة) هما **رؤية الفريق**، وبيفضلوا على `attendance.read` — الموظف بيتقفل عليهم حتى لو بعت الـ`employee_id` بتاعه، عشان مفيش طريق يوسّع بيه رؤيته.
`tests/employee-app-api.integration.test.mjs` بيثبّت التلات حالات دي، فمحدش يقدر يفتح تقرير الفريق للموظف بعد كده بالغلط.

## السقوف النهائية — صفر كسب وصفر خسارة

| الدور | القدرات القديمة | السقف الجديد | الفرق |
|---|---|---|---|
| `employee` | ٨ مفاتيح + ٢٥ قدرة على النفس | ٩ مفاتيح (كلها قدرات على النفس) | **صفر** |
| `gs` | ٢٤ مفتاح | ١٥ مفتاح | **صفر** — الباقي دمج (٣ مفاتيح بونص → `bonuses.manage`، ومفتاحان للتأخير، إلخ) |
| `gm` | ٢٠ مفتاح | ٢٠ مفتاح | **صفر** |
| `ops` | ٥٦ مفتاح | كل الكتالوج | **صفر** |

**اللي اتضاف عشان يفضل صفر:**
- `leave.decide` لسقف المشرف (`0089`).
- `attendance.rules.read` و`app.errors.read` مفتاحان جديدان محجوزان، للسقفين اللي كانوا بيملكوا القدرة (المشرف والمدير العام) + ops.
- `app.releases`, `audit.identity.read`, `devices.manage`, `weekly_rest.manage`, `permissions.read` لسقف المدير العام (`0090`) — القديم كان بيديهم له.
- **الحجب مالوش علاقة بالسقف:** المفتاح المحجوز بيمنع المنح الفردي، مش عضوية السقف. فالمدير العام بيقرا الإصدارات من سقفه، ومحدش يقدر يمنح المفتاح ده لحد تاني.
- **قدرات على النفس** (أجهزة الموظف، إشعاراته، الشات، أخطاء تطبيقه، تأكيد الاستلام): مفتوحة من غير مفتاح ومقصود كده — كل واحد بيشوف بتاعه.
- **قدرات بلا مسار في الجديد** (قايمة الموافقات للمشرف، تأكيد الاستلام): مسجّلة هنا كقرار محمد، مش مخترع لها مفتاح.

**تصحيح أثناء التنفيذ:** `audit.identity.read` اتشال من سقف المدير العام (`0091`). المفتاح ده بيكشف **مين عمل إيه** في سجل التدقيق، والمدير العام بيقرا السجل بأسماء محجوبة (`tests/permissions-audit.test.mjs`). اللي القديم كان بيديه له هو **قراءة الرقم القومي من ملف الموظف**، ودي قدرة تانية بتمشي مع `employees.read` على مسار الملف، مش مع ده.

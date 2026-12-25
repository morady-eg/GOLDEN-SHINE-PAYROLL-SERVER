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

# الأرقام المكتوبة في الكود: مين بيقرا من `settings` ومين لأ

**التاريخ:** 25 ديسمبر 2026 · الحالة: تقرير، مفيش تغيير سلوك ومفيش ميجريشن.

## الجزء الأول: الأرقام التشغيلية

| # | الاسم | القيمة | المكان | بيقرا من `settings`؟ | الافتراضي لو الصف مش موجود | لو الصف موجود بقيمة غلط |
|---|---|---|---|---|---|---|
| 1 | `attendance_grace_settings` (سماحية البصمة) | 20 عام / 15 لموقع في staging | `src/attendance.ts:43-47` | لأ — جدول مخصص، مش `settings` | 15 (كود) | مفيش تحقق من القيمة وقت القراءة؛ الميجريشن/الـAPI هو اللي بيرفض خارج 0–180 |
| 2 | `assignmentForDate` سماحية | 15 | `src/attendance.ts:67` (`15 AS grace_minutes`) | لأ | 15 | ثابت، مش إعداد أصلاً |
| 3 | الحضور اليدوي | 15 | `src/attendance.ts:492` (`??15`) | لأ | 15 | ثابت |
| 4 | `PAYROLL_GRACE_MINUTES` | 15 | `src/payroll-lateness.ts:8` | لأ | 15 | ثابت |
| 5 | `lateness_settings.grace_minutes` | اللي المستخدم كتبه | `src/lateness-settings.ts:33` | لأ — جدول `lateness_settings` | `null` → المحرك يفضل على 15 القديمة | `Number(...)` من غير مدى؛ قيمة سالبة أو غريبة بتعدّي |
| 6 | `expenses.edit_window_hours` | 24 | `src/expenses.ts:109-114` | **آه** | 24 | بره 0–720 أو مش رقم → 24 (استخدام، مش رفض) |
| 7 | `WINDOW_BEFORE_START_MIN` | 15 | `src/attendance.ts:37` | لأ | 15 | ثابت |
| 8 | `WINDOW_AFTER_START_MIN` | 180 | `src/attendance.ts:38` | لأ | 180 | ثابت |
| 9 | `AUTO_CHECKOUT_MINUTES` | 420 | `src/attendance.ts:39` و`src/scheduled.ts:9` | لأ | 420 | ثابت، ومكرر في ملفين |
| 10 | `GEOFENCE_TOLERANCE_M` / `ACCURACY_REVIEW_LIMIT_M` / نصف قطر افتراضي | 75 / 100 / 150 | `src/attendance.ts:35,36,182` | لأ | 75 / 100 / 150 | ثابت |
| 11 | جلسات الدخول | 30 يوم / 7 أيام / 60 دقيقة | `src/identity.ts:23-25` | لأ | ثابت | ثابت |

## الجزء الثاني: كل رقم بيحرّك فلوس موظف

دي اللي محتاجة قرار مين يملك تغييرها.

| الرقم | القيمة | المكان | بيحرّك فلوس إزاي |
|---|---|---|---|
| سماحية البصمة (المصادر 1–3 فوق) | 20/15 | `attendance.ts:47,67,492` | `late_minutes` → خصم التأخير |
| `PAYROLL_GRACE_MINUTES` | 15 | `payroll-lateness.ts:8` | بيتضاف على `late_minutes` المحفوظ قبل حساب الاستحقاق → الخصم |
| `lateness_settings.grace_minutes` + `lateness_bands` | من الداتابيز | `lateness-settings.ts:33`، `payroll-lateness-money.ts:51` | الشرائح هي مبلغ الخصم نفسه |
| معدل الدقيقة | `monthly / 30 / 480` (مقام 14400) | `payroll-lateness-money.ts:2-16` | سعر دقيقة التأخير |
| تقريب الخصم | `+7200 / 14400` نصف لفوق، ومقياس `72000` للشرائح | `payroll-lateness-money.ts:16,88` | فرق قرش في كل خصم |
| شرائح النسبة | `value% × monthly / 30` (مقياس 24/72000) | `payroll-lateness-money.ts:82` | خصم أيام بنسبة |
| أيام الشهر | **30** | `migrations/0027:117` (`(base*payable+15)/30`) و`payroll.ts` | أساس اليوم = المرتب/30، والتقريب +15 بيغيّر قروش |
| `AUTO_CHECKOUT_MINUTES` | 420 | `attendance.ts:39`، `scheduled.ts:9` | ساعات اليوم و`late_minutes` لو النط فتح وقفل لوحده |
| `WINDOW_AFTER_START_MIN` | 180 | `attendance.ts:38` | بصمة بعد النافذة بتترفض → اليوم يبقى غياب |
| `GEOFENCE_TOLERANCE_M` / `ACCURACY_REVIEW_LIMIT_M` / نصف القطر | 75 / 100 / 150 | `attendance.ts:35,36,182` | بصمة بره النط بتترفض → غياب |
| سقف المصروف | = الأساس (`base_salary_piasters`) | `expenses.ts:222-229` | أقصى خصم مصروف في الشهر |
| سقف الخصم | = الأساس | تريجرات `trg_deduction_cap_*` (0082 آخرها) | مفيش خصم أكتر من الأساس |
| `expenses.edit_window_hours` | 24 | `expenses.ts:109` | مدة قدرة الموظف يعدّل/يلغي طلبه (مش مبلغ، بس بتحدد هل الطلب يتحوّل لخصم) |

**اللي مش من الأرقام دي وبيحرّك فلوس:** مبالغ `deduction_ledger`، `payroll_earnings`، `employee_salary_history`، وحجوزات التأخير — كلها داتا مش ثوابت، وكلها محمية بتريجرات.

# فجوة معروفة: موقع التطبيقات مش موجود في الرد

**الحالة:** مفتوحة، مش بق — ميزة ناقصة في الموديل، مش خطأ في الحساب. متعمّد إنها تفضل كده لحد ما حد يطلبها.

## النص

التطبيقات بتتسجل على موقع في شغله الحقيقي («الأدمن بيختار موقع التطبيقات»)، لكن `extra_shift_requests` مفيهاش `site_id`، فسطر التطبيقات في `/me/movements` بييجي بـ`site: null`. لو الموقع مهم للموظف أو للتقارير، محتاج عمود + تمريره في مسار الطلبات + ميجريشن.

## الدليل

- `migrations/0033_extra_shift_and_bonus_earnings.sql:70-90` — جدول `extra_shift_requests`: `catalog_id`, `application_date`, `source_kind`, `status`, `created_by_user_id`, `created_by_role`, `confirmed_by_user_id`, `confirmation_mode`, `confirmed_at`, `price_version_id`, `amount_piasters`, `decided_by_user_id` … ومفيش `site_id` بينهم. `grep -rn "extra_shift_requests ADD COLUMN site_id" migrations/` مابيرجعش حاجة.
- `/me/movements` بيرجّع `site: null` في كل صف (`src/expenses.ts`, خرائط الحركات) لأن مفيش مصدر بيقول الموقع: المصاريف والمكافآت والجزاءات مفيهمش موقع في المواصفة أصلاً، والتأخير مصدره `payroll_lateness_reservations` ومفيهاش موقع.
- `/finance/extra-shifts` (شاشة الأوبس/المشرف) بتعرض الطلب من غير موقع برضه، لنفس السبب.

## اللي هيتعمل لو اتقرر

1. ميجريشن جديدة (مش تعديل `0033`) تضيف `site_id` على `extra_shift_requests` مع FK على `sites` و`effective` للصفوف القديمة (`NULL` مسموح).
2. تمريره في `POST /extra-shifts` (الموظف يختار، أو المشرف لما يسجل بالنيابة) وتحقّق إن الموقع ضمن نطاق الموظف.
3. `/me/movements` يقرا `s.site_id` ويعرض `site: {id, name}` على سطر التطبيقات بس.
4. اختبار على قاعدة فيها بيانات: طلب بموقع وطلب من غيره، والرد بيوري الموقع الأول و`null` للتاني.

مش هيتعمل قبل قرار صاحب الشغل: التطبيق مش بيرسم عمود موقع، ومحمد مش طلبه.

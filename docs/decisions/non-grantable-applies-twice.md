# `NON_GRANTABLE` بيتطبق في مكانين، مش مكان واحد

**التاريخ:** 25 ديسمبر 2026 · القرار: أي مفتاح جديد يدخل `NON_GRANTABLE` لازم يتشيك عليه قبل النشر.

## الحقيقة

`NON_GRANTABLE` (`src/authorization.ts:8`) بيتقرا في مكانين مختلفين تماماً في الأثر:

1. **وقت المنح** — `src/permissions.ts:60`: `if(effect==="grant"&&!isGrantable(permissionKey))return 403 PERMISSION_NOT_GRANTABLE`.
   الأثر: مفيش صف منح جديد لمفتاح محجوز. إجراء وقائي، مفيش حد بيتأثر بيه.

2. **وقت فحص الصلاحية** — `effectivePermissions` (`src/authorization.ts:10`): كل صف `grant` بيتفلتر بـ
   `isGrantable` قبل ما يتضاف للسقف. التعليق في الكود: «Non-grantable keys are ignored here as well,
   so an old row cannot leak money access».
   الأثر: **أي صف منح قائم لمفتاح بيتضاف للقايمة بيبطل مفعوله في لحظة نشر الكود.** يعني القدرة
   بتتسحب من اللي عنده المنح، مش بتتحجز.

## يعني إيه عملياً

«احجز المفتاح» **مش إجراء محايد**. هو تغيير سلوك لو فيه منح قائم. و`NON_GRANTABLE` ثابت في
TypeScript مش في الداتابيز، فالتغيير بيسري مع **نشر الكود**، مش مع ميجريشن.

## الفحص الإلزامي قبل أي مفتاح جديد يدخل القايمة

```sql
SELECT o.permission_key, o.effect, u.username, u.role, o.changed_by, o.reason, o.created_at
FROM user_permission_overrides o JOIN users u ON u.id = o.user_id
WHERE o.permission_key IN ('<المفاتيح الجديدة>')
ORDER BY o.permission_key, u.username;
```

- **مفيش صفوف:** الحجز نضيف، مفيش حد بيكسب أو يخسر.
- **صف `grant` لحد غير ops_manager:** الحجز هيسحب منه قدرة → قرار صاحب المنتج، مش قرار تقني.
- **صف `revoke` بس:** بيخصم من السقف؛ لو السقف أصلاً مش فيه المفتاح، مفيش أثر.

المنح كله في `user_permission_overrides` (ميجريشن 0003) — مفيش جدول `role_permissions` في الداتابيز.

## السبب الجذري للغلطة

الخطة كانت مكتوبة كأن «تحويل ترجر من دور لمفتاح + حجز المفتاح» = نفس السلطة. ده صحيح للترجر، غلط
للناس: الترجر مكانش بيقبل غير ops، لكن المفتاح ممكن يكون ممنوح لحد قبل كده. الفرق بين الاتنين هو
بالظبط اللي البوابة `tests/trigger-key-equivalence.test.mjs` بتقيسه.

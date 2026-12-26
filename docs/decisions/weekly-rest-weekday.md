# The server owns the rest date and the rest budget

Date: 26 December 2026.

## What was decided

The employee app sends a weekday, not a date, and reads its rest figures instead of counting them.
`POST /leave/weekly-rest` accepts `week_start` plus `weekday` and derives `rest_date`; `/leave/mine`
returns `fixed_day`, `month_used` and `month_limit`.

## Why

A date built on the phone is a date the phone can get wrong: a week start that is not a Monday, a
weekday that spills into the next month, a timezone that turns "tomorrow" into "yesterday". All three
produce a rest request for a day nobody chose, and an approved rest day is paid. Computing it on the
server from two small integers removes that whole class of mistake.

The counts belong to the server for the same reason: a second count in the app is a second answer.
`fixed_day` comes from the schedule the payroll engine reads (the frozen snapshot when the month has
one, the live schedule row otherwise), and `month_used` counts the approved requests the engine also
consumes.

## `week_start` is optional, and the fallback is the future

The screen picks a weekday and has no week in mind, so `week_start` may be left out. The server then
takes the **nearest upcoming** date for that weekday from today in Cairo, today included — a Saturday
asking for Tuesday gets the coming Tuesday, not the one that already went. "The current week" is
explicitly not the rule: it can land in the past, and then the honest answer would be a refusal to a
request the employee made in good faith. Choosing the next occurrence is what he meant, and it needs no
silent correction. An explicit `week_start` keeps every check it had.

## Refusals, not corrections

- `WEEK_START_NOT_MONDAY` (400) — the week start must be a Monday.
- `INVALID_WEEKDAY` (400) — 0-6, or a weekday name.
- `REST_DATE_OUTSIDE_MONTH` (400) — the weekday lands outside the week start's own month.
- `REST_DATE_PASSED` (409) — the computed date, or a directly sent `rest_date`, is before today in
  Cairo. This replaces `INVALID_REST_DATE` for that case on the direct path.

Each refusal carries the computed `rest_date` where one was computed, so the screen can say which day
it refused instead of only that something was wrong. Moving a request to the nearest valid day is a
decision nobody asked the server to make; the employee asks again for the day he wants.

## The month limit is the rule, not the calendar

`month_limit` is **4**. That is the owner's rule as the specification records it
(`/memory/knowledge/facts/golden-shine-app-spec/attendance-payroll.md`, 16 December: "a 30-day month
includes 4 paid weekly rest days, counted week by week"), and it is the reading he restated as "at
most one a week, and four in a month". A month that happens to hold five Fridays still has a limit of
four: the number comes from the rule, not from counting weekdays in the calendar.

An employee with no rest day on record gets `fixed_day: null` and `month_limit: null` — there is no
rest budget to report, and inventing one would put a number on the screen that nothing on his record
supports.

## مفتوح لمحمد: الحد ٤ مقابل دفع المحرك

المحرك بيدفع أيام الراحة الثابتة اللي وقعت فعلاً (٥ في شهر بخمس جمعات)، والشاشة بتعرض حد ٤. القرار لمحمد: هل الحد ٤ يتحكم في الدفع كمان، ولا الدفع يتبع التقويم؟

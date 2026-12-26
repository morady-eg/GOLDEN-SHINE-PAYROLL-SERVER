# Money rows: the server names them and signs them

Date: 26 December 2026.

## What was decided

Every money row the app reads carries `label_ar` and `group` from the server, and every deduction is
negative in `amount_piasters` and in the ready `amount_egp` string.

## Why

Two failures are cheap to prevent and expensive to find. A client that matches `earning_type ===
"bonus"` to print "مكافأة" breaks silently the day a type is renamed, and it puts the company's
vocabulary in the phone. A client that calls `abs()` on a deduction to make it "look right" turns a
charge into a payment the moment it is summed. The server already knows what a row is and which way
the money moves; it should say so once.

The words are the owner's own, recorded in the spec on 16 December: "مصاريف" not "سلفة", "الجزاءات"
not "العقوبات", extra shifts are "التطبيقات", bonuses are "المكافآت", and the lateness line is a
"خصم تأخير" that sits inside the penalties tab.

## What is positive on purpose

`/finance/penalty-rules` lists the price of a penalty rule — a configuration value, not money leaving
a payslip — so it stays positive. Everything that is a payslip movement is signed.

## The sign rule

Deduction negative, addition positive, in `_piasters` and in the ready EGP string together. Net is a
plain sum: `net = base + earnings + withheld`. A deduction of nothing is `0`, not `-0`.

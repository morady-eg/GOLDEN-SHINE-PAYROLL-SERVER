# Architecture v1

Cloudflare Worker (TypeScript) is the sole public API boundary; D1 is the initial relational store. Mobile clients only submit requests and display server responses. All authorization, business decisions and financial calculations remain server-side.

Modules: identity/sessions; authorization/scope; employees/organization; attendance/shifts; weekly rest/leave; expenses/penalties/bonuses/extra shifts; payroll; closing/adjustments; reports; audit/notifications.

Financial invariants:
- Daily rate = base salary / 30; every month is 30 days.
- Weekly rest is paid at most once.
- Rejected attendance is unpaid.
- Closed periods reject changes affecting that period.
- Deductions include penalties, lateness, expenses and carryovers; total cannot exceed monthly base salary.
- Money is integer piastres; rounding is centralized.
- Approved historical movements are corrected through reversal/adjustment events, not silent edits.

Payroll lifecycle: collect approved source events -> validate -> calculate draft -> reconcile -> approve -> immutable snapshot -> close. Store source IDs/versions and calculation version for deterministic reproduction.

Migration: keep old backend authoritative; run both engines in parallel on controlled fixtures; compare payroll results before switching clients.

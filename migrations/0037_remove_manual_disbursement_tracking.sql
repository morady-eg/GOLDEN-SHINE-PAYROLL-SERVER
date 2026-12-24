-- Payroll closes the system's responsibility for a month. Employee handover/payment happens outside this system.
-- Retire the previously introduced post-close disbursement tracking feature.
DROP TABLE IF EXISTS payroll_manual_disbursements;

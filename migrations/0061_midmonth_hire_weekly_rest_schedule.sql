-- A mid-month hire must be able to get his first weekly-rest schedule.
--
-- 0024 refused the first schedule whenever any attendance or rest request existed at or
-- after the effective date. An employee hired on the 1st who has punched in can never
-- satisfy that, so the snapshot guard then refused every payroll run for the month: the
-- employee could not be paid at all. The first schedule may start at the hire date; what
-- must stay blocked is a schedule that would actually contradict days already recorded,
-- meaning the new rest day is a day the employee already worked, or a rest day was
-- already requested on a different weekday. Every other guard in 0024 is kept unchanged:
-- an active Ops actor, an active employee, effective_from at or after the hire date, no
-- earlier-or-equal schedule, forward-only changes once a schedule exists, and no
-- schedule that would rewrite an existing payroll snapshot.

DROP TRIGGER IF EXISTS trg_employee_weekly_rest_schedule_insert_guard;

CREATE TRIGGER IF NOT EXISTS trg_employee_weekly_rest_schedule_insert_guard
BEFORE INSERT ON employee_weekly_rest_schedules
WHEN NOT EXISTS(
  SELECT 1 FROM users u
  WHERE u.id=NEW.created_by_user_id AND u.role='ops_manager' AND u.is_active=1
)
OR NOT EXISTS(
  SELECT 1 FROM employees e
  WHERE e.id=NEW.employee_id
    AND e.employment_status='active'
    AND e.hired_at IS NOT NULL
    AND NEW.effective_from>=substr(e.hired_at,1,10)
)
OR EXISTS(
  SELECT 1 FROM employee_weekly_rest_schedules s
  WHERE s.employee_id=NEW.employee_id
    AND NEW.effective_from<=s.effective_from
)
OR (
  EXISTS(SELECT 1 FROM employee_weekly_rest_schedules s WHERE s.employee_id=NEW.employee_id)
  AND NEW.effective_from<date('now')
)
OR EXISTS(
  SELECT 1
  FROM payroll_period_employees pe
  JOIN payroll_periods p ON p.id=pe.payroll_period_id
  WHERE pe.employee_id=NEW.employee_id
    AND NEW.effective_from<=date(p.month_key||'-01','+1 month','-1 day')
)
OR EXISTS(
  SELECT 1 FROM attendance_days a
  WHERE a.employee_id=NEW.employee_id
    AND a.work_date>=NEW.effective_from
    AND CAST(strftime('%w',a.work_date) AS INTEGER)=NEW.day_of_week
)
OR EXISTS(
  SELECT 1 FROM weekly_rest_requests w
  WHERE w.employee_id=NEW.employee_id
    AND w.rest_date>=NEW.effective_from
    AND w.status IN ('pending_ops','approved')
    AND CAST(strftime('%w',w.rest_date) AS INTEGER)<>NEW.day_of_week
)
BEGIN SELECT RAISE(ABORT,'WEEKLY_REST_SCHEDULE_ACTOR_DATE_OR_HISTORY_INVALID'); END;

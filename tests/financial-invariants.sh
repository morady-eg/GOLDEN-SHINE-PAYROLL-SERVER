#!/usr/bin/env bash
set -euo pipefail

if ! command -v sqlite3 >/dev/null 2>&1; then
  echo "sqlite3 is required" >&2
  exit 1
fi

db="${1:-$(mktemp "${RUNNER_TEMP:-/tmp}/golden-shine-financial.XXXXXX.sqlite")}"
cleanup=0
if [ "$#" -eq 0 ]; then cleanup=1; fi
trap 'if [ "$cleanup" -eq 1 ]; then rm -f "$db"; fi' EXIT
rm -f "$db"

{
  echo "PRAGMA foreign_keys = ON;"
  for migration in migrations/*.sql; do
    echo "-- Applying $migration"
    cat "$migration"
  done
} | sqlite3 -batch -bail "$db"

sql() {
  {
    echo "PRAGMA foreign_keys = ON;"
    printf '%s\n' "$1"
  } | sqlite3 -batch -bail "$db"
}

assert_eq() {
  local actual expected label
  actual="$(sql "$1")"
  expected="$2"
  label="$3"
  if [ "$actual" != "$expected" ]; then
    echo "FAIL: $label (expected '$expected', got '$actual')" >&2
    exit 1
  fi
  echo "PASS: $label"
}

expect_fail_any() {
  local statement output expected
  statement="$1"
  shift
  if output="$(sql "$statement" 2>&1)"; then
    echo "FAIL: statement unexpectedly succeeded: $statement" >&2
    exit 1
  fi
  for expected in "$@"; do
    if grep -Fq "$expected" <<<"$output"; then
      echo "PASS: rejected with $expected"
      return
    fi
  done
  echo "FAIL: statement failed for an unexpected reason: $output" >&2
  exit 1
}

add_penalty_source() {
  sql "INSERT INTO penalty_requests(
    id,payroll_period_employee_id,employee_id,rule_id,rule_code,rule_version,
    amount_piasters,incident_date,reason,created_by_user_id,request_id
  ) VALUES('$1','$2','$3','$4',upper('$4'),1,$5,'$6','$7','$8','$9');"
}

add_expense_source() {
  sql "INSERT INTO expense_requests(
    id,payroll_period_employee_id,employee_id,amount_piasters,description,created_by_user_id,request_id
  ) VALUES('$1','$2','$3',$4,'Test expense','$5','$6');"
}

expect_fail() {
  local expected_error statement output
  expected_error="$1"
  statement="$2"
  if output="$(sql "$statement" 2>&1)"; then
    echo "FAIL: statement unexpectedly succeeded: $statement" >&2
    exit 1
  fi
  if ! grep -Fq "$expected_error" <<<"$output"; then
    echo "FAIL: expected error '$expected_error', got: $output" >&2
    exit 1
  fi
  echo "PASS: rejected with $expected_error"
}

sql "
INSERT INTO users(id,username,password_hash,password_salt,role,is_active)
VALUES('ops','ops','x','x','ops_manager',1);
INSERT INTO users(id,username,password_hash,password_salt,role,is_active)
VALUES('ops_other','ops_other','x','x','ops_manager',1);
INSERT INTO users(id,username,password_hash,password_salt,role,is_active)
VALUES('deputy','deputy','x','x','deputy_accounts',1);
INSERT INTO sites(id,code,name) VALUES('site','S1','Site');
INSERT INTO jobs(id,code,title) VALUES('job','J1','Worker');
INSERT INTO employees(id,employee_code,full_name,job_id,site_id,hired_at)
VALUES('emp','E1','Employee','job','site','2025-12-01');
INSERT INTO employees(id,employee_code,full_name,job_id,site_id,hired_at) VALUES('cap_emp','E-CAP','Cap Test Employee','job','site','2026-03-01');
INSERT INTO users(id,username,password_hash,password_salt,role,employee_id,is_active) VALUES('cap_employee_user','cap_employee','x','x','employee','cap_emp',1);
INSERT INTO users(id,username,password_hash,password_salt,role,employee_id,is_active)
VALUES('employee_user','employee','x','x','employee','emp',1);
INSERT INTO users(id,username,password_hash,password_salt,role,is_active)
VALUES('gm_user','gm','x','x','gm',1);
INSERT INTO employees(id,employee_code,full_name,job_id,site_id)
VALUES('supemp','S1','Supervisor','job','site');
INSERT INTO employees(id,employee_code,full_name,job_id,site_id,hired_at)
VALUES('hire_test_emp','E-HIRE','Hire Date Test','job','site','2025-12-01');
INSERT INTO users(id,username,password_hash,password_salt,role,employee_id,is_active)
VALUES('sup_user','supervisor','x','x','general_supervisor','supemp',1);
UPDATE employees SET supervisor_employee_id='supemp' WHERE id IN ('emp','cap_emp');
INSERT INTO shifts(id,code,name,start_time,end_time,grace_minutes) VALUES('shift-1','DAY','Day shift','09:00','17:00',15);
INSERT INTO employee_shift_assignments(id,employee_id,shift_id,effective_from,effective_to,created_by,shift_code_snapshot,shift_name_snapshot,start_time_snapshot,end_time_snapshot,grace_minutes_snapshot,site_id_snapshot,timezone_snapshot,snapshot_provenance)
VALUES('assign-emp','emp','shift-1','2025-12-01',NULL,'ops','DAY','Day shift','09:00','17:00',15,'site','Africa/Cairo','captured_at_assignment');

-- Salary source history is ops-only, append-only and strictly chronological.
-- A first salary may be effective on the hire date, but never before it.
INSERT INTO employee_salary_history(
 id,employee_id,effective_from,monthly_salary_piasters,created_by_user_id,request_id
) VALUES('salary-1','emp','2025-12-01',10000,'ops','salary-create-0001');
INSERT INTO employee_salary_history(
 id,employee_id,effective_from,monthly_salary_piasters,created_by_user_id,request_id
) VALUES('salary-2','emp','2026-02-01',12000,'ops','salary-create-0002'),
 ('salary-cap','cap_emp','2026-03-01',10000,'ops','salary-cap-create-0001');
INSERT INTO employees(id,employee_code,full_name,job_id,site_id,supervisor_employee_id,hired_at)
VALUES('report_emp','E2','Report','job','site','supemp','2025-12-01');
INSERT INTO users(id,username,password_hash,password_salt,role,employee_id,is_active)
VALUES('report_user','report','x','x','employee','report_emp',1);
INSERT INTO employee_salary_history(id,employee_id,effective_from,monthly_salary_piasters,created_by_user_id,request_id)
VALUES('salary-report','report_emp','2025-12-01',10000,'ops','salary-report-create-0001');
INSERT INTO employees(id,employee_code,full_name,job_id,site_id,hired_at)
VALUES('mid_emp','E-MID','Midmonth Salary Test','job','site','2026-01-01');
INSERT INTO employee_salary_history(id,employee_id,effective_from,monthly_salary_piasters,created_by_user_id,request_id)
VALUES('mid-salary-1','mid_emp','2026-01-01',10000,'ops','mid-salary-create-0001');
INSERT INTO employee_salary_history(id,employee_id,effective_from,monthly_salary_piasters,created_by_user_id,request_id)
VALUES('mid-salary-2','mid_emp','2026-05-15',12000,'ops','mid-salary-create-0002');
INSERT INTO employees(id,employee_code,full_name,job_id,site_id,hired_at)
VALUES('new_hire_emp','E-NEW','New Hire Snapshot Test','job','site','2026-05-15');
INSERT INTO employee_salary_history(id,employee_id,effective_from,monthly_salary_piasters,created_by_user_id,request_id)
VALUES('new-hire-salary','new_hire_emp','2026-05-15',9000,'ops','new-hire-salary-create-0001');

-- Weekly rest schedule history for employees with payroll snapshots.
INSERT INTO employee_weekly_rest_schedules(id,employee_id,day_of_week,effective_from,created_by_user_id,request_id) VALUES
 ('rest-emp','emp',5,'2025-12-01','ops','rest-emp-create-0001'),
 ('rest-cap','cap_emp',5,'2026-03-01','ops','rest-cap-create-0001'),
 ('rest-report','report_emp',5,'2025-12-01','ops','rest-report-create-0001'),
 ('rest-mid','mid_emp',5,'2026-01-01','ops','rest-mid-create-0001'),
 ('rest-new-hire','new_hire_emp',5,'2026-05-15','ops','rest-new-hire-create-0001');

INSERT INTO payroll_periods(id,month_key,created_by_user_id,request_id)
VALUES('p1','2026-01','ops','period-create-p1-0001');
INSERT INTO payroll_period_employees(
 id,payroll_period_id,employee_id,base_salary_piasters,salary_snapshot_json,salary_source_version,created_by_user_id,request_id
) VALUES('pe1','p1','emp',10000,'{\"month_key\":\"2026-01\",\"salary_history_id\":\"salary-1\",\"monthly_salary_piasters\":10000,\"calculation_version\":\"salary-snapshot-v1\",\"proration\":\"none\"}','salary-1','ops','snapshot-pe1-0001');
INSERT INTO payroll_periods(id,month_key,created_by_user_id,request_id) VALUES('p-cap','2026-04','ops','period-create-cap-0001');
INSERT INTO payroll_period_employees(id,payroll_period_id,employee_id,base_salary_piasters,salary_snapshot_json,salary_source_version,created_by_user_id,request_id) VALUES('pe-cap','p-cap','cap_emp',10000,'{\"month_key\":\"2026-04\",\"salary_history_id\":\"salary-cap\",\"monthly_salary_piasters\":10000,\"calculation_version\":\"salary-snapshot-v1\",\"proration\":\"none\"}','salary-cap','ops','snapshot-cap-0001');
"
expect_fail "EMPLOYEE_LINK_NOT_FOUND" "
INSERT INTO users(id,username,password_hash,password_salt,role,employee_id,is_active)
VALUES('bad-linked-user','bad-linked','x','x','employee','missing-employee',1);
"
expect_fail "EMPLOYEE_LINK_NOT_FOUND" "UPDATE users SET employee_id='missing-employee' WHERE id='gm_user';"
sql "
INSERT INTO payroll_period_employees(
 id,payroll_period_id,employee_id,base_salary_piasters,salary_snapshot_json,salary_source_version,created_by_user_id,request_id
) VALUES('pe-report','p1','report_emp',10000,'{\"month_key\":\"2026-01\",\"salary_history_id\":\"salary-report\",\"monthly_salary_piasters\":10000,\"calculation_version\":\"salary-snapshot-v1\",\"proration\":\"none\"}','salary-report','ops','snapshot-report-0001');
"
expect_fail "EMPLOYEE_HIRE_DATE_IMMUTABLE" "
UPDATE employees SET hired_at='2025-12-02' WHERE id='emp';
"
expect_fail "EMPLOYEE_HIRE_DATE_INVALID" "
UPDATE employees SET hired_at='2025-02-30' WHERE id='hire_test_emp';
"
expect_fail "EMPLOYEE_HIRE_DATE_INVALID" "
INSERT INTO employees(id,employee_code,full_name,job_id,site_id,hired_at)
VALUES('bad-hire','E-BAD','Invalid Hire Date','job','site','2025-02-30');
"
expect_fail "SALARY_HISTORY_PERIOD_IMMUTABLE" "
INSERT INTO employee_salary_history(id,employee_id,effective_from,monthly_salary_piasters,created_by_user_id,request_id)
VALUES('salary-rewrite-snapshot','emp','2025-12-15',11000,'ops','salary-rewrite-snapshot-0001');
"
expect_fail "SALARY_HISTORY_HIRE_DATE_REQUIRED" "
INSERT INTO employee_salary_history(id,employee_id,effective_from,monthly_salary_piasters,created_by_user_id,request_id)
VALUES('salary-before-hire','hire_test_emp','2025-11-30',9000,'ops','salary-before-hire-0001');
"
expect_fail "SALARY_HISTORY_HIRE_DATE_REQUIRED" "
INSERT INTO employee_salary_history(id,employee_id,effective_from,monthly_salary_piasters,created_by_user_id,request_id)
VALUES('salary-no-hire-date','supemp','2026-01-01',9000,'ops','salary-no-hire-date-0001');
"
add_expense_source 'x' 'pe1' 'emp' 100 'ops' 'test-request-0001'
add_expense_source 'sup-exp' 'pe-report' 'report_emp' 100 'report_user' 'supervisor-create-0001'
add_expense_source 'skip-supervisor' 'pe1' 'emp' 100 'employee_user' 'test-skip-supervisor-0001'
add_expense_source 'exp-1' 'pe-cap' 'cap_emp' 7000 'cap_employee_user' 'test-request-0004'
sql "
INSERT INTO penalty_rules(id,rule_code,version,label,amount_piasters,effective_from,created_by_user_id,request_id)
VALUES
 ('rule-1','RULE-1',1,'Test one piastre rule',1,'2026-01-01','ops','rule-create-0001'),
 ('rule-100','RULE-100',1,'Test 100 piastre rule',100,'2026-01-01','ops','rule-create-0002'),
 ('rule-2999','RULE-2999',1,'Test 2999 piastre rule',2999,'2026-01-01','ops','rule-create-0003'),
 ('rule-3001','RULE-3001',1,'Test 3001 piastre rule',3001,'2026-01-01','ops','rule-create-0004'),
 ('rule-1-v2','RULE-1',2,'Test second rule version',2,'2026-05-01','ops','rule-create-0005');
"
add_penalty_source 'pen-1' 'pe-cap' 'cap_emp' 'rule-3001' 3001 '2026-04-05' 'Test cap penalty' 'sup_user' 'penalty-source-pen-1'
add_penalty_source 'unique-penalty-source' 'pe-cap' 'cap_emp' 'rule-1' 1 '2026-04-06' 'Test unique penalty' 'sup_user' 'penalty-source-unique'
add_penalty_source 'pen-2' 'pe-cap' 'cap_emp' 'rule-2999' 2999 '2026-04-07' 'Test penalty two' 'sup_user' 'penalty-source-pen-2'
add_penalty_source 'pen-3' 'pe-cap' 'cap_emp' 'rule-1' 1 '2026-04-08' 'Test penalty three' 'sup_user' 'penalty-source-pen-3'
add_penalty_source 'pen-4' 'pe-cap' 'cap_emp' 'rule-2999' 2999 '2026-04-09' 'Test penalty four' 'sup_user' 'penalty-source-pen-4'
expect_fail "EXPENSE_SOURCE_ACTOR_SCOPE_OR_OPEN_PERIOD_INVALID" "
INSERT INTO expense_requests(id,payroll_period_employee_id,employee_id,amount_piasters,description,created_by_user_id,request_id)
VALUES('gm-expense','pe1','emp',100,'Unauthorized source','gm_user','gm-expense-request-01');
"
expect_fail "EXPENSE_SOURCE_ACTOR_SCOPE_OR_OPEN_PERIOD_INVALID" "
INSERT INTO expense_requests(id,payroll_period_employee_id,employee_id,amount_piasters,description,created_by_user_id,request_id)
VALUES('gs-expense','pe1','emp',100,'Unauthorized source','sup_user','gs-expense-request-01');
"
expect_fail "EXPENSE_SOURCE_IMMUTABLE" "UPDATE expense_requests SET amount_piasters=1 WHERE id='exp-1';"
expect_fail "EXPENSE_SOURCE_IMMUTABLE" "DELETE FROM expense_requests WHERE id='exp-1';"
expect_fail "PENALTY_RULE_OPS_OR_VERSION_INVALID" "
INSERT INTO penalty_rules(id,rule_code,version,label,amount_piasters,effective_from,created_by_user_id,request_id)
VALUES('rule-gs','RULE-GS',1,'Unauthorized rule',100,'2026-01-01','sup_user','rule-gs-create-0001');
"
expect_fail "PENALTY_RULE_OPS_OR_VERSION_INVALID" "
INSERT INTO penalty_rules(id,rule_code,version,label,amount_piasters,effective_from,created_by_user_id,request_id)
VALUES('rule-out-of-order','RULE-1',3,'Out of order rule',3,'2026-04-15','ops','rule-out-of-order-0001');
"
expect_fail "PENALTY_RULE_IMMUTABLE" "UPDATE penalty_rules SET amount_piasters=2 WHERE id='rule-1';"
expect_fail "PENALTY_RULE_IMMUTABLE" "DELETE FROM penalty_rules WHERE id='rule-1';"
expect_fail "PENALTY_SOURCE_ACTOR_SCOPE_RULE_OR_PERIOD_INVALID" "
INSERT INTO penalty_requests(id,payroll_period_employee_id,employee_id,rule_id,rule_code,rule_version,amount_piasters,incident_date,reason,created_by_user_id,request_id)
VALUES('employee-penalty','pe1','emp','rule-100','RULE-100',1,100,'2026-01-10','Employee cannot propose penalty','employee_user','employee-penalty-0001');
"
expect_fail "PENALTY_SOURCE_ACTOR_SCOPE_RULE_OR_PERIOD_INVALID" "
INSERT INTO penalty_requests(id,payroll_period_employee_id,employee_id,rule_id,rule_code,rule_version,amount_piasters,incident_date,reason,created_by_user_id,request_id)
VALUES('wrong-employee-penalty','pe1','report_emp','rule-100','RULE-100',1,100,'2026-01-10','Not a direct report','sup_user','wrong-employee-penalty-0001');
"
expect_fail "PENALTY_SOURCE_ACTOR_SCOPE_RULE_OR_PERIOD_INVALID" "
INSERT INTO penalty_requests(id,payroll_period_employee_id,employee_id,rule_id,rule_code,rule_version,amount_piasters,incident_date,reason,created_by_user_id,request_id)
VALUES('forged-penalty-amount','pe1','emp','rule-100','RULE-100',1,999,'2026-01-10','Forged amount','sup_user','forged-penalty-amount-0001');
"
expect_fail "PENALTY_SOURCE_ACTOR_SCOPE_RULE_OR_PERIOD_INVALID" "
INSERT INTO penalty_requests(id,payroll_period_employee_id,employee_id,rule_id,rule_code,rule_version,amount_piasters,incident_date,reason,created_by_user_id,request_id)
VALUES('wrong-month-penalty','pe1','emp','rule-100','RULE-100',1,100,'2026-02-10','Wrong payroll month','sup_user','wrong-month-penalty-0001');
"
expect_fail "PENALTY_SOURCE_IMMUTABLE" "UPDATE penalty_requests SET amount_piasters=1 WHERE id='pen-1';"
expect_fail "PENALTY_SOURCE_IMMUTABLE" "DELETE FROM penalty_requests WHERE id='pen-1';"
assert_eq "SELECT COUNT(*) FROM audit_events WHERE target_type='penalty_rules';" "5" "penalty rule versions are audited"
assert_eq "SELECT COUNT(*) FROM audit_events WHERE target_type='penalty_requests';" "5" "penalty proposals are audited"

expect_fail "SALARY_HISTORY_OPS_ONLY_OR_NON_MONOTONIC" "
INSERT INTO employee_salary_history(
 id,employee_id,effective_from,monthly_salary_piasters,created_by_user_id,request_id
) VALUES('salary-employee','mid_emp','2026-02-01',9000,'report_user','salary-employee-0001');
"
expect_fail "SALARY_HISTORY_OPS_ONLY_OR_NON_MONOTONIC" "
INSERT INTO employee_salary_history(
 id,employee_id,effective_from,monthly_salary_piasters,created_by_user_id,request_id
) VALUES('salary-backdated','mid_emp','2026-04-01',11000,'ops','salary-backdated-0001');
"
expect_fail "SALARY_HISTORY_IMMUTABLE" "
UPDATE employee_salary_history SET monthly_salary_piasters=1 WHERE id='salary-1';
"
expect_fail "SALARY_HISTORY_IMMUTABLE" "DELETE FROM employee_salary_history WHERE id='salary-1';"
assert_eq "SELECT COUNT(*) FROM audit_events WHERE target_type='employee_salary_history' AND target_id IN ('salary-1','salary-2');" "2" "salary changes are audited atomically"
assert_eq "SELECT COUNT(*) FROM audit_events WHERE target_type='expense_requests';" "4" "expense source creation is audited"


expect_fail "DEDUCTION_MUST_START_PENDING_ACTIVE_ACTOR" "
INSERT INTO deduction_ledger(
 id,payroll_period_id,payroll_period_employee_id,employee_id,category,source_type,source_id,
 amount_piasters,status,created_by_user_id,last_request_id
) VALUES('bad-approved','p1','pe1','emp','expense','expense','x',100,'approved','ops','test-request-0001');
"
sql "
INSERT INTO deduction_ledger(
 id,payroll_period_id,payroll_period_employee_id,employee_id,category,source_type,source_id,
 amount_piasters,status,created_by_user_id,last_request_id
) VALUES('supervisor-flow','p1','pe-report','report_emp','expense','expense','sup-exp',100,'pending_supervisor','report_user','supervisor-create-0001');
"
expect_fail "DEDUCTION_MUST_START_PENDING_ACTIVE_ACTOR" "
INSERT INTO deduction_ledger(
 id,payroll_period_id,payroll_period_employee_id,employee_id,category,source_type,source_id,
 amount_piasters,status,created_by_user_id,last_request_id
) VALUES('employee-skip-supervisor','p1','pe1','emp','expense','expense','skip-supervisor',100,'pending_ops','employee_user','test-skip-supervisor-0001');
"
expect_fail "DEDUCTION_DECISION_ACTOR_OR_REASON_INVALID" "
UPDATE deduction_ledger SET status='pending_ops',last_actor_user_id='ops',last_request_id='wrong-supervisor-0001'
WHERE id='supervisor-flow';
"
expect_fail "DEDUCTION_DECISION_ACTOR_OR_REASON_INVALID" "
UPDATE deduction_ledger SET status='rejected',last_actor_user_id='sup_user',last_request_id='gs-reject-0001',decision_reason='Rejected by GS'
WHERE id='supervisor-flow';
"
expect_fail "DEDUCTION_DECISION_ACTOR_OR_REASON_INVALID" "
UPDATE deduction_ledger SET status='approved',last_actor_user_id='ops',last_request_id='ops-early-approve-0001'
WHERE id='supervisor-flow';
"
sql "UPDATE deduction_ledger SET status='pending_ops',last_actor_user_id='sup_user',last_request_id='supervisor-handoff-0001',updated_at=CURRENT_TIMESTAMP WHERE id='supervisor-flow';"
sql "UPDATE deduction_ledger SET status='approved',last_actor_user_id='ops',last_request_id='supervisor-approve-0001',updated_at=CURRENT_TIMESTAMP WHERE id='supervisor-flow';"
assert_eq "SELECT COUNT(*) FROM deduction_approval_events WHERE deduction_id='supervisor-flow';" "3" "supervisor handoff and ops approval are both audited"


expect_fail "CHECK constraint failed" "
INSERT INTO deduction_ledger(
 id,payroll_period_id,payroll_period_employee_id,employee_id,category,source_type,source_id,
 amount_piasters,status,created_by_user_id,last_request_id
) VALUES('zero','p1','pe1','emp','lateness','attendance','zero',0,'pending_supervisor','employee_user','test-request-0002');
"
expect_fail "CHECK constraint failed" "
INSERT INTO deduction_ledger(
 id,payroll_period_id,payroll_period_employee_id,employee_id,category,source_type,source_id,
 amount_piasters,status,created_by_user_id,last_request_id
) VALUES('fraction','p1','pe1','emp','lateness','attendance','fraction',1.5,'pending_supervisor','employee_user','test-request-0003');
"

sql "
INSERT INTO deduction_ledger(
 id,payroll_period_id,payroll_period_employee_id,employee_id,category,source_type,source_id,
 amount_piasters,status,created_by_user_id,last_request_id
) VALUES('d1','p-cap','pe-cap','cap_emp','expense','expense','exp-1',7000,'pending_supervisor','cap_employee_user','test-request-0004');
"
assert_eq "SELECT SUM(amount_piasters) FROM deduction_ledger WHERE payroll_period_employee_id='pe-cap' AND status IN ('pending_supervisor','pending_ops','approved','applied');" "7000" "pending reservation consumes cap"
# Keep actor and employee scope valid so the source amount mismatch guard is reached.
add_expense_source 'exp-forged' 'pe1' 'emp' 100 'employee_user' 'forged-source-create-0001'
expect_fail "EXPENSE_LEDGER_SOURCE_MISMATCH" "
INSERT INTO deduction_ledger(
 id,payroll_period_id,payroll_period_employee_id,employee_id,category,source_type,source_id,
 amount_piasters,status,created_by_user_id,last_request_id
) VALUES('forged-expense','p1','pe1','emp','expense','expense','exp-forged',7001,'pending_supervisor','employee_user','forged-ledger-create-0001');
"
expect_fail "PENALTY_LEDGER_SOURCE_MISMATCH" "
INSERT INTO deduction_ledger(
 id,payroll_period_id,payroll_period_employee_id,employee_id,category,source_type,source_id,
 amount_piasters,status,created_by_user_id,last_request_id
) VALUES('forged-penalty','p-cap','pe-cap','cap_emp','penalty','penalty','pen-1',3000,'pending_ops','sup_user','penalty-source-pen-1');
"

sql "
INSERT INTO deduction_ledger(
 id,payroll_period_id,payroll_period_employee_id,employee_id,category,source_type,source_id,
 amount_piasters,status,created_by_user_id,last_request_id
) VALUES('over-cap','p-cap','pe-cap','cap_emp','penalty','penalty','pen-1',3001,'pending_ops','sup_user','penalty-source-pen-1');
"
assert_eq "SELECT amount_piasters FROM deduction_ledger WHERE id='over-cap';" "3001" "deduction request above base salary is retained for earned-pay allocation"
sql "
INSERT INTO deduction_ledger(
 id,payroll_period_id,payroll_period_employee_id,employee_id,category,source_type,source_id,
 amount_piasters,status,created_by_user_id,last_request_id
) VALUES('unique-penalty','p-cap','pe-cap','cap_emp','penalty','penalty','unique-penalty-source',1,'pending_ops','sup_user','penalty-source-unique');
"
expect_fail "DEDUCTION_LEDGER_IMMUTABLE" "
INSERT INTO deduction_ledger(
 id,payroll_period_id,payroll_period_employee_id,employee_id,category,source_type,source_id,
 amount_piasters,status,created_by_user_id,last_request_id
) VALUES('duplicate','p-cap','pe-cap','cap_emp','penalty','penalty','unique-penalty-source',1,'pending_ops','sup_user','penalty-source-unique');
"

sql "UPDATE deduction_ledger SET status='pending_ops',last_actor_user_id='sup_user',last_request_id='handoff-d1-0001',updated_at=CURRENT_TIMESTAMP WHERE id='d1';"
sql "UPDATE deduction_ledger SET status='approved',last_actor_user_id='ops',last_request_id='approve-d1-0001',decision_reason=NULL,updated_at=CURRENT_TIMESTAMP WHERE id='d1';"
sql "UPDATE deduction_ledger SET status='applied',last_actor_user_id='ops',last_request_id='apply-d1-0001',decision_reason=NULL,updated_at=CURRENT_TIMESTAMP WHERE id='d1';"

expect_fail "DEDUCTION_DECISION_ACTOR_OR_REASON_INVALID" "
UPDATE deduction_ledger SET status='approved',last_actor_user_id='ops',last_request_id='invalid-reopen-0001' WHERE id='d1';
"
expect_fail "DEDUCTION_IMMUTABLE_OR_CAP_OR_PERIOD_CLOSED" "
UPDATE deduction_ledger SET amount_piasters=1 WHERE id='d1';
"
expect_fail "DEDUCTION_IMMUTABLE_OR_CAP_OR_PERIOD_CLOSED" "
UPDATE deduction_ledger SET id='renamed-d1' WHERE id='d1';
"
expect_fail "DEDUCTION_IMMUTABLE_OR_CAP_OR_PERIOD_CLOSED" "
UPDATE deduction_ledger SET created_at='2000-01-01 00:00:00' WHERE id='d1';
"
expect_fail "DEDUCTION_LEDGER_IMMUTABLE" "DELETE FROM deduction_ledger WHERE id='d1';"
# Self-approval is rejected even for an active ops_manager, on an isolated period.
sql "
INSERT INTO payroll_periods(id,month_key,created_by_user_id,request_id) VALUES('p3','2026-03','ops','period-create-p3-0001');
INSERT INTO payroll_period_employees(
 id,payroll_period_id,employee_id,base_salary_piasters,salary_snapshot_json,salary_source_version,created_by_user_id,request_id
) VALUES('pe3','p3','emp',12000,'{\"month_key\":\"2026-03\",\"salary_history_id\":\"salary-2\",\"monthly_salary_piasters\":12000,\"calculation_version\":\"salary-snapshot-v1\",\"proration\":\"none\"}','salary-2','ops','snapshot-pe3-0001');
"
add_expense_source 'self-exp' 'pe3' 'emp' 100 'ops' 'self-create-0001'
sql "
INSERT INTO deduction_ledger(
 id,payroll_period_id,payroll_period_employee_id,employee_id,category,source_type,source_id,
 amount_piasters,status,created_by_user_id,last_request_id
) VALUES('self-approval','p3','pe3','emp','expense','expense','self-exp',100,'pending_ops','ops','self-create-0001');
"
# A beneficiary-linked Ops decision must fail closed. The transition allowlist
# may reject the attempted edge before the beneficiary guard, so assert the
# persisted state as well as the failed write rather than depending on trigger order.
expect_fail_any "
UPDATE deduction_ledger
SET status='approved',last_actor_user_id='ops',last_request_id='self-approve-0001',updated_at=CURRENT_TIMESTAMP
WHERE id='self-approval';
" "SELF_APPROVAL_FORBIDDEN" "DEDUCTION_DECISION_ACTOR_OR_REASON_INVALID"
assert_eq "SELECT status FROM deduction_ledger WHERE id='self-approval';" "pending_ops" "self-approval attempt leaves deduction pending"
expect_fail "DEDUCTION_TRANSITION_NOT_ALLOWED" "
UPDATE deduction_ledger
SET status='applied',last_actor_user_id='ops',last_request_id='skip-approval-0001',updated_at=CURRENT_TIMESTAMP
WHERE id='self-approval';
"

assert_eq "SELECT COUNT(*) FROM deduction_approval_events WHERE deduction_id='d1';" "4" "creation, supervisor handoff, approval and application have immutable decision history"
assert_eq "SELECT COUNT(*) FROM audit_events WHERE target_type='deduction_ledger' AND target_id='d1';" "4" "financial lifecycle writes general audit events"
expect_fail "DEDUCTION_APPROVAL_AUDIT_IMMUTABLE" "DELETE FROM deduction_approval_events WHERE deduction_id='d1';"
expect_fail "DEDUCTION_APPROVAL_AUDIT_IMMUTABLE" "UPDATE deduction_approval_events SET reason='tampered' WHERE deduction_id='d1';"
expect_fail "AUDIT_EVENTS_IMMUTABLE" "DELETE FROM audit_events WHERE target_type='deduction_ledger' AND target_id='d1';"
expect_fail "AUDIT_EVENTS_IMMUTABLE" "UPDATE audit_events SET reason='tampered' WHERE target_type='deduction_ledger' AND target_id='d1';"
expect_fail "DEDUCTION_APPROVAL_AUDIT_IMMUTABLE" "
INSERT OR REPLACE INTO deduction_approval_events(id,deduction_id,event_type,from_status,to_status,actor_user_id,actor_role,request_id,reason,before_json,after_json,created_at)
SELECT id,deduction_id,event_type,from_status,to_status,actor_user_id,actor_role,request_id,reason,before_json,after_json,created_at
FROM deduction_approval_events WHERE deduction_id='d1' LIMIT 1;
"
expect_fail "AUDIT_EVENTS_IMMUTABLE" "
INSERT OR REPLACE INTO audit_events(id,actor_user_id,actor_role,action,target_type,target_id,before_json,after_json,reason,request_id,created_at)
SELECT id,actor_user_id,actor_role,action,target_type,target_id,before_json,after_json,reason,request_id,created_at
FROM audit_events WHERE target_type='deduction_ledger' AND target_id='d1' LIMIT 1;
"


sql "
INSERT INTO deduction_ledger(
 id,payroll_period_id,payroll_period_employee_id,employee_id,category,source_type,source_id,
 amount_piasters,status,created_by_user_id,last_request_id
) VALUES('d2','p-cap','pe-cap','cap_emp','penalty','penalty','pen-2',2999,'pending_ops','sup_user','penalty-source-pen-2');
"
sql "
INSERT INTO deduction_ledger(
 id,payroll_period_id,payroll_period_employee_id,employee_id,category,source_type,source_id,
 amount_piasters,status,created_by_user_id,last_request_id
) VALUES('d3','p-cap','pe-cap','cap_emp','penalty','penalty','pen-3',1,'pending_ops','sup_user','penalty-source-pen-3');
"
assert_eq "SELECT COUNT(*) FROM deduction_ledger WHERE payroll_period_employee_id='pe-cap' AND status IN ('pending_supervisor','pending_ops','approved','applied');" "5" "multiple requests may exceed salary until final earned-pay allocation"
sql "UPDATE deduction_ledger SET status='rejected',last_actor_user_id='ops',last_request_id='reject-d2-0001',decision_reason='Invalid request',updated_at=CURRENT_TIMESTAMP WHERE id='d2';"
sql "
INSERT INTO deduction_ledger(
 id,payroll_period_id,payroll_period_employee_id,employee_id,category,source_type,source_id,
 amount_piasters,status,created_by_user_id,last_request_id
) VALUES('d4','p-cap','pe-cap','cap_emp','penalty','penalty','pen-4',2999,'pending_ops','sup_user','penalty-source-pen-4');
"
assert_eq "SELECT SUM(amount_piasters) FROM deduction_ledger WHERE payroll_period_employee_id='pe-cap' AND status IN ('pending_supervisor','pending_ops','approved','applied');" "13002" "rejected reservation released while over-entitlement requests remain recorded"

# Employee-origin expenses have their own monthly cap, separate from final-pay allocation.
# The exact base-salary boundary is allowed; the next piastre is rejected.
add_expense_source 'exp-cap-boundary' 'pe-cap' 'cap_emp' 3000 'cap_employee_user' 'employee-expense-cap-boundary-0001'
sql "
INSERT INTO deduction_ledger(
 id,payroll_period_id,payroll_period_employee_id,employee_id,category,source_type,source_id,
 amount_piasters,status,created_by_user_id,last_request_id
) VALUES('d-cap-boundary','p-cap','pe-cap','cap_emp','expense','expense','exp-cap-boundary',3000,'pending_supervisor','cap_employee_user','employee-expense-cap-boundary-0001');
UPDATE deduction_ledger SET status='pending_ops',last_actor_user_id='sup_user',last_request_id='employee-expense-cap-handoff-0001',updated_at=CURRENT_TIMESTAMP WHERE id='d-cap-boundary';
UPDATE deduction_ledger SET status='approved',last_actor_user_id='ops',last_request_id='employee-expense-cap-approve-0001',updated_at=CURRENT_TIMESTAMP WHERE id='d-cap-boundary';
"
assert_eq "SELECT SUM(d.amount_piasters) FROM deduction_ledger d JOIN expense_request_origin_roles o ON o.expense_request_id=d.source_id WHERE d.payroll_period_employee_id='pe-cap' AND d.category='expense' AND d.status IN ('approved','applied') AND o.created_by_role='employee';" "10000" "employee-origin approved expense cap allows exact base salary"
add_expense_source 'exp-cap-over' 'pe-cap' 'cap_emp' 1 'cap_employee_user' 'employee-expense-cap-over-0001'
sql "
INSERT INTO deduction_ledger(
 id,payroll_period_id,payroll_period_employee_id,employee_id,category,source_type,source_id,
 amount_piasters,status,created_by_user_id,last_request_id
) VALUES('d-cap-over','p-cap','pe-cap','cap_emp','expense','expense','exp-cap-over',1,'pending_supervisor','cap_employee_user','employee-expense-cap-over-0001');
UPDATE deduction_ledger SET status='pending_ops',last_actor_user_id='sup_user',last_request_id='employee-expense-over-handoff-0001',updated_at=CURRENT_TIMESTAMP WHERE id='d-cap-over';
"
expect_fail "EMPLOYEE_MONTHLY_APPROVED_EXPENSE_CAP_EXCEEDED" "
UPDATE deduction_ledger SET status='approved',last_actor_user_id='ops',last_request_id='employee-expense-over-approve-0001',updated_at=CURRENT_TIMESTAMP WHERE id='d-cap-over';
"
assert_eq "SELECT status FROM deduction_ledger WHERE id='d-cap-over';" "pending_ops" "employee expense over monthly cap stays pending"
# Ops-origin admin expenses do not consume the employee-origin request cap.
add_expense_source 'exp-admin-outside-cap' 'pe-cap' 'cap_emp' 4000 'ops' 'admin-expense-outside-cap-0001'
sql "
INSERT INTO deduction_ledger(
 id,payroll_period_id,payroll_period_employee_id,employee_id,category,source_type,source_id,
 amount_piasters,status,created_by_user_id,last_request_id
) VALUES('d-admin-outside-cap','p-cap','pe-cap','cap_emp','expense','expense','exp-admin-outside-cap',4000,'pending_ops','ops','admin-expense-outside-cap-0001');
UPDATE deduction_ledger SET status='approved',last_actor_user_id='ops_other',last_request_id='admin-expense-outside-cap-approve-0001',updated_at=CURRENT_TIMESTAMP WHERE id='d-admin-outside-cap';
"
assert_eq "SELECT created_by_role FROM expense_request_origin_roles WHERE expense_request_id='exp-admin-outside-cap';" "ops_manager" "admin expense origin role is snapshotted and excluded from employee cap"
expect_fail "DEDUCTION_LEDGER_IMMUTABLE" "INSERT OR REPLACE INTO deduction_ledger(id,payroll_period_id,payroll_period_employee_id,employee_id,category,source_type,source_id,amount_piasters,status,created_by_user_id,last_request_id,updated_at) VALUES('d-admin-outside-cap','p-cap','pe-cap','cap_emp','expense','expense','exp-admin-outside-cap',4000,'pending_ops','ops','admin-expense-replace-unique-0001',CURRENT_TIMESTAMP);"
assert_eq "SELECT status FROM deduction_ledger WHERE id='d-admin-outside-cap';" "approved" "REPLACE cannot reset an approved deduction"


expect_fail "PAYROLL_SNAPSHOT_IMMUTABLE" "
INSERT INTO payroll_period_employees(
 id,payroll_period_id,employee_id,base_salary_piasters,salary_snapshot_json,salary_source_version,created_by_user_id,request_id
) VALUES('bad-snapshot','p1','emp',999999,'{}','forged','employee_user','snapshot-bad-0001');
"
assert_eq "SELECT COUNT(*) FROM audit_events WHERE target_type='payroll_period_employees' AND target_id IN ('pe1','pe-report','pe-cap');" "3" "payroll snapshots are audited with their creating ops actor"
sql "
INSERT INTO payroll_periods(id,month_key,created_by_user_id,request_id)
VALUES('p-mid','2026-05','ops','period-create-mid-0001');
"
sql "
INSERT INTO payroll_period_employees(
 id,payroll_period_id,employee_id,base_salary_piasters,salary_snapshot_json,salary_source_version,created_by_user_id,request_id
) VALUES('pe-cap-may','p-mid','cap_emp',10000,'{\"month_key\":\"2026-05\",\"salary_history_id\":\"salary-cap\",\"monthly_salary_piasters\":10000,\"calculation_version\":\"salary-snapshot-v1\",\"proration\":\"none\"}','salary-cap','ops','snapshot-cap-may-0001');
"
sql "
INSERT INTO payroll_period_employees(
 id,payroll_period_id,employee_id,base_salary_piasters,salary_snapshot_json,salary_source_version,created_by_user_id,request_id
) VALUES('pe-new-hire','p-mid','new_hire_emp',9000,'{\"month_key\":\"2026-05\",\"salary_history_id\":\"new-hire-salary\",\"monthly_salary_piasters\":9000,\"calculation_version\":\"salary-snapshot-v1\",\"proration\":\"none\"}','new-hire-salary','ops','snapshot-new-hire-0001');
"
assert_eq "SELECT COUNT(*) FROM payroll_period_employees WHERE id='pe-new-hire' AND salary_source_version='new-hire-salary';" "1" "new hire may snapshot first salary effective on hire date"
expect_fail "PENALTY_SOURCE_ACTOR_SCOPE_RULE_OR_PERIOD_INVALID" "
INSERT INTO penalty_requests(id,payroll_period_employee_id,employee_id,rule_id,rule_code,rule_version,amount_piasters,incident_date,reason,created_by_user_id,request_id)
VALUES('penalty-old-version','pe-cap-may','cap_emp','rule-1','RULE-1',1,1,'2026-05-05','Superseded rule version','sup_user','penalty-old-version-0001');
"
expect_fail "PENALTY_SOURCE_ACTOR_SCOPE_RULE_OR_PERIOD_INVALID" "
INSERT INTO penalty_requests(id,payroll_period_employee_id,employee_id,rule_id,rule_code,rule_version,amount_piasters,incident_date,reason,created_by_user_id,request_id)
VALUES('penalty-before-hire','pe-new-hire','new_hire_emp','rule-1-v2','RULE-1',2,2,'2026-05-14','Incident before hire','sup_user','penalty-before-hire-0001');
"
sql "
INSERT INTO penalty_requests(id,payroll_period_employee_id,employee_id,rule_id,rule_code,rule_version,amount_piasters,incident_date,reason,created_by_user_id,request_id)
VALUES('penalty-v2-valid','pe-cap-may','cap_emp','rule-1-v2','RULE-1',2,2,'2026-05-05','Current rule version','sup_user','penalty-v2-valid-0001');
INSERT INTO deduction_ledger(id,payroll_period_id,payroll_period_employee_id,employee_id,category,source_type,source_id,amount_piasters,status,created_by_user_id,last_request_id)
VALUES('penalty-v2-ledger','p-mid','pe-cap-may','cap_emp','penalty','penalty','penalty-v2-valid',2,'pending_ops','sup_user','penalty-v2-valid-0001');
"
assert_eq "SELECT COUNT(*) FROM audit_events WHERE target_type='penalty_requests';" "6" "latest-version penalty proposal is audited"
assert_eq "SELECT COUNT(*) FROM deduction_ledger WHERE id='penalty-v2-ledger' AND amount_piasters=2 AND status='pending_ops';" "1" "latest effective penalty rule creates a matching ops queue item"
expect_fail "PAYROLL_SALARY_PRORATION_RULE_REQUIRED" "
INSERT INTO payroll_period_employees(
 id,payroll_period_id,employee_id,base_salary_piasters,salary_snapshot_json,salary_source_version,created_by_user_id,request_id
) VALUES('pe-mid','p-mid','mid_emp',12000,'{\"month_key\":\"2026-05\",\"salary_history_id\":\"mid-salary-2\",\"monthly_salary_piasters\":12000,\"calculation_version\":\"salary-snapshot-v1\",\"proration\":\"none\"}','mid-salary-2','ops','snapshot-mid-0001');
"
sql "
INSERT INTO payroll_periods(id,month_key,created_by_user_id,request_id)
VALUES('p-invalid','2026-06','ops','period-create-invalid-0001');
"
expect_fail "PAYROLL_SNAPSHOT_SALARY_SOURCE_INVALID" "
INSERT INTO payroll_period_employees(
 id,payroll_period_id,employee_id,base_salary_piasters,salary_snapshot_json,salary_source_version,created_by_user_id,request_id
) VALUES('pe-invalid','p-invalid','mid_emp',10000,'{\"month_key\":\"2026-06\",\"salary_history_id\":\"mid-salary-1\",\"monthly_salary_piasters\":10000,\"calculation_version\":\"salary-snapshot-v1\",\"proration\":\"none\"}','mid-salary-1','ops','snapshot-invalid-0001');
"
expect_fail "PAYROLL_SALARY_SNAPSHOT_IMMUTABLE" "UPDATE payroll_period_employees SET base_salary_piasters=1 WHERE id='pe1';"
expect_fail "PAYROLL_SALARY_SNAPSHOT_IMMUTABLE" "DELETE FROM payroll_period_employees WHERE id='pe1';"
expect_fail "PAYROLL_PERIOD_IMMUTABLE" "DELETE FROM payroll_periods WHERE id='p1';"

sql "
INSERT INTO payroll_periods(id,month_key,created_by_user_id,request_id)
VALUES('p2','2026-02','ops','period-create-p2-0001');
INSERT INTO payroll_period_employees(
 id,payroll_period_id,employee_id,base_salary_piasters,salary_snapshot_json,salary_source_version,created_by_user_id,request_id
) VALUES('pe2','p2','emp',12000,'{\"month_key\":\"2026-02\",\"salary_history_id\":\"salary-2\",\"monthly_salary_piasters\":12000,\"calculation_version\":\"salary-snapshot-v1\",\"proration\":\"none\"}','salary-2','ops','snapshot-pe2-0001');
INSERT INTO payroll_period_roster(payroll_period_id,employee_id,hired_at_snapshot,terminated_at_snapshot,employment_status_snapshot)
VALUES('p2','emp','2025-12-01',NULL,'active');
INSERT INTO payroll_period_roster_manifests(payroll_period_id,roster_frozen_at,roster_employee_count,roster_request_id,created_by_user_id)
VALUES('p2',CURRENT_TIMESTAMP,1,'roster-freeze-p2-0001','ops');
"
expect_fail "PAYROLL_PERIOD_IMMUTABLE" "
INSERT OR REPLACE INTO payroll_periods(id,month_key,created_by_user_id,request_id)
SELECT 'p2-replacement',month_key,created_by_user_id,'payroll-period-replace-0001'
FROM payroll_periods WHERE id='p2';
"
assert_eq "SELECT COUNT(*) FROM payroll_periods WHERE month_key='2026-02';" "1" "REPLACE cannot recreate an existing payroll month"
sql "UPDATE employees SET employment_status='suspended' WHERE id='emp'; UPDATE employees SET employment_status='active' WHERE id='emp';"
expect_fail "PAYROLL_ROSTER_EMPLOYEE_SET_FROZEN" "UPDATE employees SET employment_status='terminated',terminated_at='2026-02-28' WHERE id='emp';"
expect_fail "PAYROLL_ROSTER_IMMUTABLE" "DELETE FROM payroll_period_roster WHERE payroll_period_id='p2' AND employee_id='emp';"
expect_fail "PAYROLL_ROSTER_IMMUTABLE" "UPDATE payroll_period_roster_manifests SET roster_employee_count=2 WHERE payroll_period_id='p2';"
expect_fail "PAYROLL_ROSTER_IMMUTABLE" "
INSERT OR REPLACE INTO payroll_period_roster_manifests(payroll_period_id,roster_frozen_at,roster_employee_count,roster_request_id,created_by_user_id)
SELECT payroll_period_id,roster_frozen_at,roster_employee_count,roster_request_id,created_by_user_id
FROM payroll_period_roster_manifests WHERE payroll_period_id='p2';
"
expect_fail "PAYROLL_ROSTER_REQUIRED_OR_EMPLOYEE_NOT_IN_ROSTER" "
INSERT INTO payroll_period_employees(
 id,payroll_period_id,employee_id,base_salary_piasters,salary_snapshot_json,salary_source_version,created_by_user_id,request_id
) VALUES('pe-outside-roster','p2','report_emp',10000,'{\\"month_key\\":\\"2026-02\\",\\"salary_history_id\\":\\"salary-report\\",\\"monthly_salary_piasters\\":10000,\\"weekly_rest_schedule\\":[{\\"id\\":\\"rest-report\\",\\"day_of_week\\":5,\\"effective_from\\":\\"2025-12-01\\"}],\\"calculation_version\\":\\"salary-snapshot-v1\\",\\"proration\\":\\"none\\"}','salary-report','ops','snapshot-outside-roster-0001');
"
add_expense_source 'exp-5' 'pe2' 'emp' 100 'employee_user' 'test-request-0010'
# Prepare the matching immutable source while the period is still open.
# The later d6 insert must reach the closed-period guard, not fail earlier on source mismatch.
add_expense_source 'exp-6' 'pe2' 'emp' 1 'ops' 'test-request-0011'
add_expense_source 'exp-7' 'pe2' 'emp' 1 'employee_user' 'test-request-0012'
sql "
INSERT INTO deduction_ledger(
 id,payroll_period_id,payroll_period_employee_id,employee_id,category,source_type,source_id,
 amount_piasters,status,created_by_user_id,last_request_id
) VALUES('d5','p2','pe2','emp','expense','expense','exp-5',100,'pending_supervisor','employee_user','test-request-0010');
"
expect_fail "PAYROLL_PERIOD_CLOSE_REQUEST_REQUIRED" "
UPDATE payroll_periods SET status='closed',closed_by_user_id='employee_user',closed_at=CURRENT_TIMESTAMP,close_request_id='period-close-bad-0001' WHERE id='p2';
"
expect_fail "PAYROLL_CLOSE_OPS_ONLY_PENDING_ITEMS_OR_ALREADY_CLOSED" "
UPDATE payroll_periods SET status='closed',closed_by_user_id='ops',closed_at=CURRENT_TIMESTAMP,close_request_id='period-close-p2-0001' WHERE id='p2';
"
expect_fail "PAYROLL_PERIOD_CLOSE_REQUEST_REQUIRED" "
UPDATE payroll_periods SET status='closed',closed_by_user_id='ops',closed_at=CURRENT_TIMESTAMP,close_request_id=NULL WHERE id='p2';
"
sql "UPDATE deduction_ledger SET status='pending_ops',last_actor_user_id='sup_user',last_request_id='handoff-d5-0001',updated_at=CURRENT_TIMESTAMP WHERE id='d5';"
sql "UPDATE deduction_ledger SET status='rejected',last_actor_user_id='ops',last_request_id='reject-d5-0001',decision_reason='Invalid request',updated_at=CURRENT_TIMESTAMP WHERE id='d5';"
sql "INSERT INTO deduction_ledger(id,payroll_period_id,payroll_period_employee_id,employee_id,category,source_type,source_id,amount_piasters,status,created_by_user_id,last_request_id) VALUES('d7','p2','pe2','emp','expense','expense','exp-7',1,'pending_supervisor','employee_user','test-request-0012');"
sql "UPDATE deduction_ledger SET status='pending_ops',last_actor_user_id='sup_user',last_request_id='handoff-d7-0001',updated_at=CURRENT_TIMESTAMP WHERE id='d7';"
sql "UPDATE deduction_ledger SET status='approved',last_actor_user_id='ops',last_request_id='approve-d7-0001',updated_at=CURRENT_TIMESTAMP WHERE id='d7';"
# Shift assignment snapshots are immutable and survive later shift edits.
assert_eq "SELECT start_time_snapshot||'|'||end_time_snapshot||'|'||grace_minutes_snapshot FROM employee_shift_assignments WHERE id='assign-emp';" "09:00|17:00|15" "shift assignment captures the original shift definition"
sql "UPDATE shifts SET start_time='10:00',end_time='18:00',grace_minutes=30 WHERE id='shift-1';"
assert_eq "SELECT start_time_snapshot||'|'||end_time_snapshot||'|'||grace_minutes_snapshot FROM employee_shift_assignments WHERE id='assign-emp';" "09:00|17:00|15" "later shift edits do not rewrite historical assignment"
assert_eq "SELECT site_id_snapshot||'|'||timezone_snapshot FROM employee_shift_assignments WHERE id='assign-emp';" "site|Africa/Cairo" "assignment captures historical site and timezone"
assert_eq "SELECT snapshot_provenance FROM employee_shift_assignments WHERE id='assign-emp';" "captured_at_assignment" "new shift assignment has verifiable capture provenance"
assert_eq "SELECT dflt_value FROM pragma_table_info('employee_shift_assignments') WHERE name='snapshot_provenance';" "'legacy_backfill'" "pre-migration assignments are explicitly marked unverified"
sql "UPDATE sites SET timezone='Asia/Riyadh' WHERE id='site';"
assert_eq "SELECT timezone_snapshot FROM employee_shift_assignments WHERE id='assign-emp';" "Africa/Cairo" "later site timezone edits do not rewrite assignment timezone"
sql "UPDATE sites SET timezone='Africa/Cairo' WHERE id='site';"
expect_fail "SHIFT_ASSIGNMENT_IMMUTABLE" "UPDATE employee_shift_assignments SET end_time_snapshot='19:00' WHERE id='assign-emp';"
expect_fail "SHIFT_ASSIGNMENT_IMMUTABLE" "DELETE FROM employee_shift_assignments WHERE id='assign-emp';"
sql "
INSERT INTO employee_shift_assignment_closures(assignment_id,employee_id,effective_to,created_by_user_id,request_id)
VALUES('assign-emp','emp','2026-01-31','ops','close-assign-emp-0001');
INSERT INTO employee_shift_assignments(id,employee_id,shift_id,effective_from,effective_to,created_by,shift_code_snapshot,shift_name_snapshot,start_time_snapshot,end_time_snapshot,grace_minutes_snapshot,site_id_snapshot,timezone_snapshot,snapshot_provenance)
VALUES('assign-emp-feb','emp','shift-1','2026-02-01',NULL,'ops','DAY','Day shift','10:00','18:00',30,'site','Africa/Cairo','captured_at_assignment');
"
assert_eq "SELECT COALESCE(cl.effective_to,a.effective_to) FROM employee_shift_assignments a LEFT JOIN employee_shift_assignment_closures cl ON cl.assignment_id=a.id WHERE a.id='assign-emp';" "2026-01-31" "assignment closure event ends prior open-ended assignment"
assert_eq "SELECT start_time_snapshot||'|'||end_time_snapshot||'|'||grace_minutes_snapshot FROM employee_shift_assignments WHERE id='assign-emp-feb';" "10:00|18:00|30" "replacement assignment captures the new shift definition"
assert_eq "SELECT a.id FROM employee_shift_assignments a LEFT JOIN employee_shift_assignment_closures cl ON cl.assignment_id=a.id WHERE a.employee_id='emp' AND a.effective_from<='2026-01-31' AND COALESCE(cl.effective_to,a.effective_to)>='2026-01-31' ORDER BY a.effective_from DESC LIMIT 1;" "assign-emp" "historical assignment lookup resolves closure end date"
assert_eq "SELECT a.id FROM employee_shift_assignments a LEFT JOIN employee_shift_assignment_closures cl ON cl.assignment_id=a.id WHERE a.employee_id='emp' AND a.effective_from<='2026-02-01' AND (COALESCE(cl.effective_to,a.effective_to) IS NULL OR COALESCE(cl.effective_to,a.effective_to)>='2026-02-01') ORDER BY a.effective_from DESC LIMIT 1;" "assign-emp-feb" "new assignment starts on the closure boundary successor"
expect_fail "SHIFT_ASSIGNMENT_CLOSURE_IMMUTABLE" "UPDATE employee_shift_assignment_closures SET effective_to='2026-02-01' WHERE assignment_id='assign-emp';"
expect_fail "SHIFT_ASSIGNMENT_OVERLAP" "
INSERT INTO employee_shift_assignments(id,employee_id,shift_id,effective_from,effective_to,created_by,shift_code_snapshot,shift_name_snapshot,start_time_snapshot,end_time_snapshot,grace_minutes_snapshot,site_id_snapshot,timezone_snapshot,snapshot_provenance)
VALUES('assign-overlap','emp','shift-1','2026-01-15',NULL,'ops','DAY','Day shift','10:00','18:00',30,'site','Africa/Cairo','captured_at_assignment');
"
expect_fail "SHIFT_ASSIGNMENT_SOURCE_OR_ACTOR_INVALID" "
INSERT INTO employee_shift_assignments(id,employee_id,shift_id,effective_from,effective_to,created_by,shift_code_snapshot,shift_name_snapshot,start_time_snapshot,end_time_snapshot,grace_minutes_snapshot,site_id_snapshot,timezone_snapshot,snapshot_provenance)
VALUES('assign-gm','cap_emp','shift-1','2099-01-01',NULL,'gm_user','DAY','Day shift','10:00','18:00',30,'site','Africa/Cairo','captured_at_assignment');
"


# Persist an immutable, source-linked day calculation before closing this test period.
sql "
INSERT INTO attendance_days(id,employee_id,work_date,shift_id,shift_start_snapshot,shift_end_snapshot,grace_minutes_snapshot,site_id,status,late_minutes)
VALUES('calc-att','emp','2026-02-10','shift-1','10:00','18:00',15,'site','accepted',1);
INSERT INTO payroll_calculation_locks(payroll_period_employee_id,payroll_period_id,employee_id,status,lease_until_ms,actor_user_id,request_id)
VALUES('pe2','p2','emp','processing',CAST(strftime('%s','now') AS INTEGER)*1000+60000,'ops','payroll-calc-pe2-0001');
INSERT INTO payroll_day_calculations(
 id,payroll_period_id,payroll_period_employee_id,employee_id,payable_days,absence_days,base_pay_piasters,
 source_hash,source_snapshot_json,calculation_version,created_by_user_id,request_id
) VALUES(
 'calc-pe2','p2','pe2','emp',30,0,12000,lower(printf('%064d',0)),
 json_object('employee_id','emp','month_key','2026-02','salary_history_id','salary-2','payable_days',30,'absence_days',0,'base_pay_piasters',12000,'monthly_salary_piasters',12000,
  'attendance',json_array(json_object('id','calc-att','status','accepted','late_minutes',1,'grace_minutes_snapshot',15)),
  'lateness_reservation',json_object('status','ready','chargeable_late_minutes',16,'deduction_piasters','13'),
  'derivation',json_object('absence_dates',json_array(),'excluded_calendar_dates',json_array())),
 'payable-days-v3','ops','payroll-calc-pe2-0001'
);
INSERT INTO payroll_lateness_reservations(
 id,payroll_period_id,payroll_period_employee_id,employee_id,payroll_day_calculation_id,status,
 chargeable_late_minutes,amount_piasters,blocker_code,source_hash,created_by_user_id,request_id
) VALUES('late-res-pe2','p2','pe2','emp','calc-pe2','ready',16,13,NULL,lower(printf('%064d',0)),'ops','late-reserve-pe2-0001');
UPDATE payroll_calculation_locks SET status='completed',lease_until_ms=0,updated_at=CURRENT_TIMESTAMP
WHERE payroll_period_employee_id='pe2' AND request_id='payroll-calc-pe2-0001';
"
expect_fail "PAYROLL_CALCULATION_SOURCE_FROZEN" "UPDATE attendance_days SET status='rejected' WHERE id='calc-att';"
add_expense_source 'expense-late-cap' 'pe2' 'emp' 11987 'employee_user' 'expense-late-cap-0001'
sql "
INSERT INTO deduction_ledger(id,payroll_period_id,payroll_period_employee_id,employee_id,category,source_type,source_id,amount_piasters,status,created_by_user_id,last_request_id)
VALUES('expense-late-cap-ledger','p2','pe2','emp','expense','expense','expense-late-cap',11987,'pending_supervisor','employee_user','expense-late-cap-0001');
"
assert_eq "SELECT amount_piasters FROM deduction_ledger WHERE id='expense-late-cap-ledger';" "11987" "expense request may exceed base pay before final allocation"
sql "UPDATE deduction_ledger SET status='pending_ops',last_actor_user_id='sup_user',last_request_id='forward-late-cap-0001',decision_reason=NULL,updated_at=CURRENT_TIMESTAMP WHERE id='expense-late-cap-ledger';"
sql "UPDATE users SET role='ops_manager' WHERE id='cap_employee_user';"
sql "INSERT INTO attendance_days(id,employee_id,work_date,shift_id,shift_start_snapshot,shift_end_snapshot,grace_minutes_snapshot,site_id,clock_in_at,clock_out_at,status,late_minutes) VALUES('self-review-att','cap_emp','2098-01-01','shift-1','09:00','17:00',15,'site','2098-01-01T09:00:00Z','2098-01-01T17:00:00Z','pending_review',0);"
expect_fail "ATTENDANCE_REVIEW_METADATA_FORBIDDEN" "UPDATE attendance_days SET reviewed_by='ops',reviewed_at=CURRENT_TIMESTAMP WHERE id='self-review-att';"
expect_fail "SELF_APPROVAL_FORBIDDEN" "UPDATE attendance_days SET status='accepted',reviewed_by='cap_employee_user',reviewed_at='2099-01-01T00:00:00.000Z',updated_at='2099-01-01T00:00:00.000Z' WHERE id='self-review-att';"
expect_fail "ATTENDANCE_REVIEW_METADATA_FORBIDDEN" "INSERT INTO attendance_days(id,employee_id,work_date,shift_id,shift_start_snapshot,shift_end_snapshot,grace_minutes_snapshot,site_id,status,late_minutes,reviewed_by,reviewed_at) VALUES('forged-review-att','cap_emp','2098-01-02','shift-1','09:00','17:00',15,'site','accepted',0,'ops',CURRENT_TIMESTAMP);"
sql "INSERT INTO attendance_days(id,employee_id,work_date,shift_id,shift_start_snapshot,shift_end_snapshot,grace_minutes_snapshot,site_id,clock_in_at,clock_out_at,status,late_minutes) VALUES('reviewed-att','cap_emp','2098-01-03','shift-1','09:00','17:00',15,'site','2098-01-03T09:00:00Z','2098-01-03T17:00:00Z','pending_review',0);"
sql "UPDATE attendance_days SET status='accepted',reviewed_by='ops',reviewed_at='2099-01-01T00:00:00.000Z',updated_at='2099-01-01T00:00:00.000Z' WHERE id='reviewed-att';"
expect_fail "ATTENDANCE_REVIEW_IMMUTABLE" "UPDATE attendance_days SET status='rejected' WHERE id='reviewed-att';"
expect_fail "ATTENDANCE_REVIEW_IMMUTABLE" "UPDATE attendance_days SET reviewed_by='cap_employee_user' WHERE id='reviewed-att';"
expect_fail "ATTENDANCE_REVIEW_IMMUTABLE" "DELETE FROM attendance_days WHERE id='reviewed-att';"
expect_fail_any "INSERT OR REPLACE INTO attendance_days(id,employee_id,work_date,shift_id,shift_start_snapshot,shift_end_snapshot,grace_minutes_snapshot,site_id,clock_in_at,clock_out_at,status,late_minutes) VALUES('reviewed-att','cap_emp','2098-01-03','shift-1','09:00','17:00',15,'site','2098-01-03T09:00:00Z','2098-01-03T17:00:00Z','pending_review',0);" "ATTENDANCE_REVIEW_IMMUTABLE" "ATTENDANCE_REVIEW_METADATA_FORBIDDEN" "ATTENDANCE_RECORD_IMMUTABLE"
assert_eq "SELECT status||'|'||reviewed_by FROM attendance_days WHERE id='reviewed-att';" "accepted|ops" "REPLACE cannot reopen reviewed attendance"
assert_eq "SELECT COUNT(*) FROM audit_events WHERE target_type='attendance' AND target_id='reviewed-att' AND action='attendance.accept';" "1" "attendance review decision is audited by D1 trigger"
sql "INSERT INTO attendance_days(id,employee_id,work_date,shift_id,shift_start_snapshot,shift_end_snapshot,grace_minutes_snapshot,site_id,clock_in_at,clock_out_at,status,late_minutes) VALUES('rejected-att','cap_emp','2098-01-04','shift-1','09:00','17:00',15,'site','2098-01-04T09:00:00Z','2098-01-04T17:00:00Z','pending_review',0);"
expect_fail "ATTENDANCE_REVIEW_METADATA_INVALID" "UPDATE attendance_days SET status='rejected',reviewed_by='ops',reviewed_at='2099-01-01T00:00:00.000Z',updated_at='2099-01-01T00:00:00.000Z',review_reason=NULL WHERE id='rejected-att';"
expect_fail_any "UPDATE deduction_ledger SET status='rejected',last_actor_user_id='cap_employee_user',last_request_id='self-beneficiary-deduction-0001',decision_reason='Ops self beneficiary test',updated_at=CURRENT_TIMESTAMP WHERE id='penalty-v2-ledger';" "SELF_APPROVAL_FORBIDDEN" "DEDUCTION_DECISION_ACTOR_OR_REASON_INVALID"
assert_eq "SELECT status FROM deduction_ledger WHERE id='penalty-v2-ledger';" "pending_ops" "beneficiary-linked Ops cannot decide their own deduction"
sql "UPDATE deduction_ledger SET status='rejected',last_actor_user_id='ops',last_request_id='reject-late-cap-0002',decision_reason='Ops rejected test request',updated_at=CURRENT_TIMESTAMP WHERE id='expense-late-cap-ledger';"
sql "INSERT INTO weekly_rest_requests(id,employee_id,rest_date,week_start,requested_by_user_id,requested_by_role,status) VALUES('self-rest','cap_emp','2026-12-28','2026-12-28','sup_user','general_supervisor','pending_ops');"
expect_fail "SELF_APPROVAL_FORBIDDEN" "UPDATE weekly_rest_requests SET status='approved',decided_by_user_id='cap_employee_user',decided_at='2099-01-01T00:00:00.000Z',updated_at='2099-01-01T00:00:00.000Z' WHERE id='self-rest';"
# Weekly-rest requests keep their identity from creation and become immutable after Ops decides.
sql "INSERT INTO weekly_rest_requests(id,employee_id,rest_date,week_start,requested_by_user_id,requested_by_role,status) VALUES('immutable-rest','emp','2026-12-29','2026-12-28','employee_user','employee','pending_ops');"
expect_fail "WEEKLY_REST_PENDING_METADATA_IMMUTABLE" "UPDATE weekly_rest_requests SET decision_reason='forged while pending' WHERE id='immutable-rest';"
expect_fail "WEEKLY_REST_PENDING_METADATA_IMMUTABLE" "UPDATE weekly_rest_requests SET updated_at='2099-01-01T00:00:00.000Z' WHERE id='immutable-rest';"
expect_fail "WEEKLY_REST_REQUEST_METADATA_INVALID" "INSERT INTO weekly_rest_requests(id,employee_id,rest_date,week_start,requested_by_user_id,requested_by_role,status,decision_reason) VALUES('forged-rest-reason','emp','2027-01-07','2027-01-04','employee_user','employee','pending_ops','fake decision');"
sql "INSERT INTO weekly_rest_requests(id,employee_id,rest_date,week_start,requested_by_user_id,requested_by_role,status) VALUES('bad-rest-reject','emp','2027-01-06','2027-01-04','employee_user','employee','pending_ops');"
expect_fail "WEEKLY_REST_DECISION_METADATA_INVALID" "UPDATE weekly_rest_requests SET status='rejected',decision_reason=NULL,decided_by_user_id='ops',decided_at='2099-01-01T00:00:00.000Z',updated_at='2099-01-01T00:00:00.000Z' WHERE id='bad-rest-reject';"
expect_fail "WEEKLY_REST_REQUEST_IDENTITY_IMMUTABLE" "UPDATE weekly_rest_requests SET employee_id='cap_emp' WHERE id='immutable-rest';"
sql "UPDATE weekly_rest_requests SET status='approved',decided_by_user_id='ops',decided_at='2099-01-01T00:00:00.000Z',updated_at='2099-01-01T00:00:00.000Z' WHERE id='immutable-rest';"
expect_fail "WEEKLY_REST_REQUEST_IMMUTABLE" "UPDATE weekly_rest_requests SET rest_date='2026-12-30' WHERE id='immutable-rest';"
expect_fail "WEEKLY_REST_REQUEST_IMMUTABLE" "UPDATE weekly_rest_requests SET decision_reason='rewritten after approval' WHERE id='immutable-rest';"
expect_fail "WEEKLY_REST_REQUEST_IMMUTABLE" "DELETE FROM weekly_rest_requests WHERE id='immutable-rest';"
expect_fail_any "INSERT OR REPLACE INTO weekly_rest_requests(id,employee_id,rest_date,week_start,requested_by_user_id,requested_by_role,status) VALUES('immutable-rest','emp','2026-12-29','2026-12-28','employee_user','employee','pending_ops');" "WEEKLY_REST_REQUEST_IMMUTABLE" "INVALID_WEEKLY_REST_REQUESTER"
assert_eq "SELECT status||'|'||decided_by_user_id FROM weekly_rest_requests WHERE id='immutable-rest';" "approved|ops" "REPLACE cannot reopen an approved weekly-rest request"
assert_eq "SELECT COUNT(*) FROM audit_events WHERE target_type='weekly_rest' AND target_id='immutable-rest';" "2" "weekly rest request and Ops decision are audited by D1 triggers"

sql "INSERT INTO devices(id,user_id,device_fingerprint_hash,status) VALUES('audit-device','employee_user',lower(hex(randomblob(32))),'pending');"
sql "UPDATE devices SET status='approved',approved_by='ops',approved_at='2099-01-01T00:00:00.000Z' WHERE id='audit-device';"
assert_eq "SELECT COUNT(*) FROM audit_events WHERE target_type='device' AND target_id='audit-device' AND action='device.approve';" "1" "device approval is audited by D1 trigger"
sql "UPDATE devices SET status='blocked',blocked_by='ops',blocked_at='2099-01-02T00:00:00.000Z' WHERE id='audit-device';"
assert_eq "SELECT COUNT(*) FROM audit_events WHERE target_type='device' AND target_id='audit-device' AND action='device.block';" "1" "device block is audited by D1 trigger"
sql "UPDATE devices SET status='approved',approved_by='ops',approved_at='2099-01-03T00:00:00.000Z',blocked_by=NULL,blocked_at=NULL WHERE id='audit-device';"
assert_eq "SELECT COUNT(*) FROM audit_events WHERE target_type='device' AND target_id='audit-device' AND action='device.unblock';" "1" "device unblock is audited by D1 trigger"
expect_fail "DEVICE_TRANSITION_ACTOR_OR_STATE_INVALID" "UPDATE devices SET device_fingerprint_hash=lower(hex(randomblob(32))) WHERE id='audit-device';"
sql "INSERT INTO devices(id,user_id,device_fingerprint_hash,status) VALUES('self-device','cap_employee_user',lower(hex(randomblob(32))),'pending');"
expect_fail "SELF_APPROVAL_FORBIDDEN" "UPDATE devices SET status='approved',approved_by='cap_employee_user',approved_at=CURRENT_TIMESTAMP WHERE id='self-device';"
sql "UPDATE users SET role='employee' WHERE id='cap_employee_user';"
expect_fail "PAYROLL_LATENESS_RESERVATION_IMMUTABLE" "UPDATE payroll_lateness_reservations SET amount_piasters=0 WHERE id='late-res-pe2';"
assert_eq "SELECT COUNT(*) FROM audit_events WHERE target_type='payroll_lateness_reservations' AND target_id='late-res-pe2';" "1" "lateness reservation is audited"
expect_fail "PAYROLL_CALCULATION_SOURCE_FROZEN" "
INSERT INTO weekly_rest_requests(id,employee_id,rest_date,week_start,requested_by_user_id,requested_by_role,status)
VALUES('rest-after-calc','emp','2026-02-11','2026-02-09','employee_user','employee','pending_ops');
"
expect_fail "SHIFT_ASSIGNMENT_CLOSURE_INVALID_OR_FROZEN" "
INSERT INTO employee_shift_assignment_closures(assignment_id,employee_id,effective_to,created_by_user_id,request_id)
VALUES('assign-emp-feb','emp','2026-02-15','ops','close-after-calc-0001');
"
expect_fail "PAYROLL_ROSTER_COVERAGE_INCOMPLETE" "UPDATE payroll_periods SET status='closed',closed_by_user_id='ops',closed_at=CURRENT_TIMESTAMP,close_request_id='period-close-p1-0002' WHERE id='p1';"
expect_fail "PAYROLL_APPROVED_DEDUCTIONS_NOT_APPLIED" "UPDATE payroll_periods SET status='closed',closed_by_user_id='ops',closed_at=CURRENT_TIMESTAMP,close_request_id='period-close-approved-0001' WHERE id='p2';"
sql "UPDATE deduction_ledger SET status='applied',last_actor_user_id='ops',last_request_id='apply-d7-0001',updated_at=CURRENT_TIMESTAMP WHERE id='d7';"
expect_fail "PAYROLL_FINAL_PAY_SNAPSHOTS_INCOMPLETE" "UPDATE payroll_periods SET status='closed',closed_by_user_id='ops',closed_at=CURRENT_TIMESTAMP,close_request_id='period-close-p2-0002' WHERE id='p2';"
expect_fail "FINAL_PAY_SOURCE_OR_TOTAL_MISMATCH" "
INSERT INTO payroll_final_pay_snapshots(
 id,payroll_period_id,payroll_period_employee_id,employee_id,base_pay_piasters,earnings_total_piasters,
 gross_entitlement_piasters,deductions_requested_piasters,deductions_withheld_piasters,
 deductions_uncollected_piasters,net_pay_piasters,source_hash,calculation_json,created_by_user_id,request_id
) VALUES('bad-final-pe2','p2','pe2','emp',11999,0,11999,14,14,0,11985,lower(printf('%064d',0)),
 json_object(
 'base_pay_piasters','12000','monthly_salary_piasters','12000','deduction_limit_piasters','12000','earnings_total_piasters','0','gross_entitlement_piasters','12000',
 'deductions_requested_piasters','14','deductions_withheld_piasters','14',
 'deductions_uncollected_piasters','0','net_pay_piasters','11986',
 'allocation_policy','penalty_then_lateness_then_expense',
 'uncollected_policy','informational_only_no_debt_no_carry_forward',
 'source_snapshot',json_object(
  'calculation_id','calc-pe2','calculation_source_hash',lower(printf('%064d',0)),
  'lateness_reservation_id','late-res-pe2','lateness_source_hash',lower(printf('%064d',0)),
  'earnings',json_array(),
  'deductions',json_array(
   json_object('id','late-res-pe2','category','lateness','source_type','attendance','source_id','late-res-pe2',
    'requested_piasters','13','deducted_piasters','13','uncollected_piasters','0'),
   json_object('id','d7','category','expense','source_type','expense','source_id','exp-7',
    'requested_piasters','1','deducted_piasters','1','uncollected_piasters','0')
  )
 )
),'ops','bad-final-pay-pe2-0001');
"
expect_fail "FINAL_PAY_SOURCE_OR_TOTAL_MISMATCH" "
INSERT INTO payroll_final_pay_snapshots(
 id,payroll_period_id,payroll_period_employee_id,employee_id,base_pay_piasters,earnings_total_piasters,
 gross_entitlement_piasters,deductions_requested_piasters,deductions_withheld_piasters,
 deductions_uncollected_piasters,net_pay_piasters,source_hash,calculation_json,created_by_user_id,request_id
) VALUES('bad-allocation-pe2','p2','pe2','emp',12000,0,12000,14,0,14,12000,lower(printf('%064d',0)),
 json_set(
  json_object(
 'base_pay_piasters','12000','monthly_salary_piasters','12000','deduction_limit_piasters','12000','earnings_total_piasters','0','gross_entitlement_piasters','12000',
 'deductions_requested_piasters','14','deductions_withheld_piasters','14',
 'deductions_uncollected_piasters','0','net_pay_piasters','11986',
 'allocation_policy','penalty_then_lateness_then_expense',
 'uncollected_policy','informational_only_no_debt_no_carry_forward',
 'source_snapshot',json_object(
  'calculation_id','calc-pe2','calculation_source_hash',lower(printf('%064d',0)),
  'lateness_reservation_id','late-res-pe2','lateness_source_hash',lower(printf('%064d',0)),
  'earnings',json_array(),
  'deductions',json_array(
   json_object('id','late-res-pe2','category','lateness','source_type','attendance','source_id','late-res-pe2',
    'requested_piasters','13','deducted_piasters','13','uncollected_piasters','0'),
   json_object('id','d7','category','expense','source_type','expense','source_id','exp-7',
    'requested_piasters','1','deducted_piasters','1','uncollected_piasters','0')
  )
 )
),'$.deductions_withheld_piasters','0',
  '$.deductions_uncollected_piasters','14','$.net_pay_piasters','12000',
  '$.source_snapshot.deductions[0].deducted_piasters','0',
  '$.source_snapshot.deductions[0].uncollected_piasters','13',
  '$.source_snapshot.deductions[1].deducted_piasters','0',
  '$.source_snapshot.deductions[1].uncollected_piasters','1'
 ),'ops','bad-allocation-final-pay-0001');
"
sql "
INSERT INTO payroll_final_pay_snapshots(
 id,payroll_period_id,payroll_period_employee_id,employee_id,base_pay_piasters,earnings_total_piasters,
 gross_entitlement_piasters,deductions_requested_piasters,deductions_withheld_piasters,
 deductions_uncollected_piasters,net_pay_piasters,source_hash,calculation_json,created_by_user_id,request_id
) VALUES('final-pe2','p2','pe2','emp',12000,0,12000,14,14,0,11986,lower(printf('%064d',0)),
 json_object(
 'base_pay_piasters','12000','monthly_salary_piasters','12000','deduction_limit_piasters','12000','earnings_total_piasters','0','gross_entitlement_piasters','12000',
 'deductions_requested_piasters','14','deductions_withheld_piasters','14',
 'deductions_uncollected_piasters','0','net_pay_piasters','11986',
 'allocation_policy','penalty_then_lateness_then_expense',
 'uncollected_policy','informational_only_no_debt_no_carry_forward',
 'source_snapshot',json_object(
  'calculation_id','calc-pe2','calculation_source_hash',lower(printf('%064d',0)),
  'lateness_reservation_id','late-res-pe2','lateness_source_hash',lower(printf('%064d',0)),
  'earnings',json_array(),
  'deductions',json_array(
   json_object('id','late-res-pe2','category','lateness','source_type','attendance','source_id','late-res-pe2',
    'requested_piasters','13','deducted_piasters','13','uncollected_piasters','0'),
   json_object('id','d7','category','expense','source_type','expense','source_id','exp-7',
    'requested_piasters','1','deducted_piasters','1','uncollected_piasters','0')
  )
 )
),'ops','final-pay-pe2-0001');
"
expect_fail "PAYROLL_DEPUTY_APPROVAL_REQUIRED" "
UPDATE payroll_periods SET status='closed',closed_by_user_id='ops',closed_at=CURRENT_TIMESTAMP,close_request_id='period-close-p2-no-approval-0001' WHERE id='p2';
"
sql "UPDATE users SET role='deputy_accounts' WHERE id='employee_user';"
expect_fail "PAYROLL_SELF_APPROVAL_FORBIDDEN" "
INSERT INTO payroll_period_approvals(id,payroll_period_id,approved_by_user_id,approved_at,approval_hash,request_id)
VALUES('approval-p2-self','p2','employee_user',CURRENT_TIMESTAMP,lower(printf('%064d',1)),'deputy-self-approval-0001');
"
sql "UPDATE users SET role='employee' WHERE id='employee_user';"
sql "
INSERT INTO payroll_period_approvals(id,payroll_period_id,approved_by_user_id,approved_at,approval_hash,request_id)
VALUES('approval-p2','p2','deputy',CURRENT_TIMESTAMP,lower(printf('%064d',1)),'deputy-approval-p2-0001');
"
expect_fail "PAYROLL_APPROVAL_IMMUTABLE" "
INSERT OR REPLACE INTO payroll_period_approvals(id,payroll_period_id,approved_by_user_id,approved_at,approval_hash,request_id)
VALUES('approval-p2-replacement','p2','deputy',CURRENT_TIMESTAMP,lower(printf('%064d',2)),'deputy-approval-replace-0001');
"
assert_eq "SELECT COUNT(*) FROM payroll_period_approvals WHERE payroll_period_id='p2';" "1" "deputy approval cannot be replaced"
sql "UPDATE payroll_periods SET status='closed',closed_by_user_id='ops',closed_at=CURRENT_TIMESTAMP,close_request_id='period-close-p2-test-0001' WHERE id='p2';"
expect_fail "SALARY_HISTORY_PERIOD_IMMUTABLE" "
INSERT INTO employee_salary_history(id,employee_id,effective_from,monthly_salary_piasters,created_by_user_id,request_id)
VALUES('salary-rewrite-closed','emp','2026-02-15',13000,'ops','salary-rewrite-closed-0001');
"
sql "
INSERT INTO employee_salary_history(id,employee_id,effective_from,monthly_salary_piasters,created_by_user_id,request_id)
VALUES('salary-future','emp','2026-07-01',13000,'ops','salary-future-create-0001');
"
assert_eq "SELECT COUNT(*) FROM audit_events WHERE target_type='payroll_periods' AND target_id='p2';" "3" "payroll period creation and close are audited"
assert_eq "SELECT COUNT(*) FROM audit_events WHERE target_type='payroll_day_calculations' AND target_id='calc-pe2';" "1" "saved payroll day calculation is audited"
expect_fail "PAYROLL_APPROVED_IMMUTABLE" "UPDATE payroll_day_calculations SET payable_days=1 WHERE id='calc-pe2';"
expect_fail "PAYROLL_APPROVED_IMMUTABLE" "DELETE FROM payroll_day_calculations WHERE id='calc-pe2';"
expect_fail "PAYROLL_APPROVED_IMMUTABLE" "
INSERT INTO deduction_ledger(
 id,payroll_period_id,payroll_period_employee_id,employee_id,category,source_type,source_id,
 amount_piasters,status,created_by_user_id,last_request_id
) VALUES('d6','p2','pe2','emp','expense','expense','exp-6',1,'pending_ops','ops','test-request-0011');
"
expect_fail "PAYROLL_APPROVED_IMMUTABLE" "UPDATE deduction_ledger SET amount_piasters=2 WHERE id='d7';"
expect_fail "PAYROLL_APPROVED_IMMUTABLE" "
UPDATE payroll_periods SET status='open',closed_by_user_id=NULL,closed_at=NULL WHERE id='p2';
"
expect_fail "PAYROLL_APPROVED_IMMUTABLE" "
INSERT INTO payroll_period_employees(
 id,payroll_period_id,employee_id,base_salary_piasters,salary_snapshot_json,salary_source_version,created_by_user_id,request_id
) VALUES('pe3-closed','p2','hire_test_emp',5000,'{}','salary-v1','ops','snapshot-pe3-closed-0001');
"

# Weekly rest schedules are append-only, audited and cannot rewrite payroll snapshots.
assert_eq "SELECT COUNT(*) FROM employee_weekly_rest_schedules;" "5" "weekly rest schedules seeded for payroll employees"
expect_fail "WEEKLY_REST_SCHEDULE_IMMUTABLE" "UPDATE employee_weekly_rest_schedules SET day_of_week=1 WHERE id='rest-emp';"
expect_fail "WEEKLY_REST_SCHEDULE_IMMUTABLE" "DELETE FROM employee_weekly_rest_schedules WHERE id='rest-emp';"
expect_fail "WEEKLY_REST_SCHEDULE_ACTOR_DATE_OR_HISTORY_INVALID" "
INSERT INTO employee_weekly_rest_schedules(id,employee_id,day_of_week,effective_from,created_by_user_id,request_id)
VALUES('rest-rewrite','emp',1,'2026-01-15','ops','rest-rewrite-0001');
"
sql "INSERT INTO employee_weekly_rest_schedules(id,employee_id,day_of_week,effective_from,created_by_user_id,request_id) VALUES('rest-future','emp',0,'2099-01-01','ops','rest-future-0001');"
assert_eq "SELECT COUNT(*) FROM audit_events WHERE target_type='employee_weekly_rest_schedule';" "6" "weekly rest schedule changes are audited"
expect_fail "WEEKLY_REST_SCHEDULE_IMMUTABLE" "UPDATE employee_weekly_rest_schedules SET effective_from='2099-01-02' WHERE id='rest-future';"

# Payroll snapshots fail closed when no weekly rest schedule covers the first eligible day.
sql "
INSERT INTO employee_salary_history(id,employee_id,effective_from,monthly_salary_piasters,created_by_user_id,request_id)
VALUES('salary-hire-test','hire_test_emp','2026-07-01',10000,'ops','salary-hire-test-0001');
INSERT INTO payroll_periods(id,month_key,created_by_user_id,request_id)
VALUES('p-no-rest','2026-07','ops','period-create-no-rest-0001');
"
expect_fail "PAYROLL_WEEKLY_REST_SCHEDULE_REQUIRED" "
INSERT INTO payroll_period_employees(
 id,payroll_period_id,employee_id,base_salary_piasters,salary_snapshot_json,salary_source_version,created_by_user_id,request_id
) VALUES('pe-no-rest','p-no-rest','hire_test_emp',10000,'{\\\"month_key\\\":\\\"2026-07\\\",\\\"salary_history_id\\\":\\\"salary-hire-test\\\",\\\"monthly_salary_piasters\\\":10000,\\\"calculation_version\\\":\\\"salary-snapshot-v1\\\",\\\"proration\\\":\\\"none\\\"}','salary-hire-test','ops','snapshot-no-rest-0001');
"

# Exercise the exact TypeScript base-pay implementation (integer piastres, 30-day month, half-up once).
pay_math_tmp="$(mktemp -d)"
trap 'rm -rf "$pay_math_tmp"' EXIT
./node_modules/.bin/tsc src/payroll-math.ts --target ES2022 --module commonjs --strict --outDir "$pay_math_tmp"
node - "$pay_math_tmp/payroll-math.js" <<'NODE'
const assert = require("node:assert/strict");
const { calculateBasePayPiasters } = require(process.argv[2]);
assert.equal(calculateBasePayPiasters(500000, 17), 283333); // EGP 2,833.33
assert.equal(calculateBasePayPiasters(600000, 17), 340000); // EGP 3,400.00
assert.equal(calculateBasePayPiasters(1, 15), 1); // exact half-piastre rounds up
assert.equal(calculateBasePayPiasters(1, 14), 0);
assert.equal(calculateBasePayPiasters(Number.MAX_SAFE_INTEGER, 30), Number.MAX_SAFE_INTEGER);
assert.throws(() => calculateBasePayPiasters(0, 10), /INVALID_MONTHLY_SALARY/);
assert.throws(() => calculateBasePayPiasters(100, 31), /INVALID_PAYABLE_DAYS/);
assert.throws(() => calculateBasePayPiasters(100, 1.5), /INVALID_PAYABLE_DAYS/);
console.log("PASS: integer-safe base-pay rounding tests");
NODE
rm -rf "$pay_math_tmp"
trap - EXIT



# Extra-shift applications: employee request -> GS confirmation -> Ops financial approval.
sql "
INSERT INTO extra_shift_catalog(id,code,label,created_by_user_id,request_id)
VALUES('app-clean','APP-CLEAN','تطبيق تنظيف','ops','app-catalog-create-0001');
INSERT INTO extra_shift_prices(id,catalog_id,price_piasters,effective_from,created_by_user_id,request_id)
VALUES('app-clean-price','app-clean',500,date('now'),'ops','app-price-create-0001');
"
expect_fail "EXTRA_SHIFT_CATALOG_OPS_ONLY" "
INSERT INTO extra_shift_catalog(id,code,label,created_by_user_id,request_id)
VALUES('app-gm','APP-GM','Unauthorized catalog','gm_user','app-gm-create-0001');
"
expect_fail "EXTRA_SHIFT_PRICE_IMMUTABLE" "UPDATE extra_shift_prices SET price_piasters=1 WHERE id='app-clean-price';"
sql "
INSERT INTO extra_shift_requests(id,payroll_period_id,payroll_period_employee_id,employee_id,catalog_id,application_date,
 source_kind,status,created_by_user_id,created_by_role,request_id)
VALUES('app-req-employee','p1','pe1','emp','app-clean','2026-01-10',
 'employee','pending_gs','employee_user','employee','app-employee-create-0001');
"
expect_fail_any "EXTRA_SHIFT_REQUEST_ACTOR_SCOPE_OR_PERIOD_INVALID" " "EXTRA_SHIFT_REQUEST_IMMUTABLE"
INSERT INTO extra_shift_requests(id,payroll_period_id,payroll_period_employee_id,employee_id,catalog_id,application_date,
 source_kind,status,created_by_user_id,created_by_role,request_id)
VALUES('app-forged-employee','p1','pe1','emp','app-clean','2026-01-10',
 'employee','pending_gs','report_user','employee','app-forged-create-0001');
"
expect_fail "EXTRA_SHIFT_TRANSITION_ACTOR_OR_PRICE_INVALID" "
UPDATE extra_shift_requests SET status='approved',decided_by_user_id='sup_user',decided_at=CURRENT_TIMESTAMP,
 price_version_id='app-clean-price',amount_piasters=500 WHERE id='app-req-employee';
"
sql "
UPDATE extra_shift_requests SET status='pending_ops',confirmed_by_user_id='sup_user',
 confirmation_mode='gs_manual',confirmed_at=CURRENT_TIMESTAMP
WHERE id='app-req-employee';
UPDATE extra_shift_requests SET status='approved',decided_by_user_id='ops',decided_at=CURRENT_TIMESTAMP,
 price_version_id='app-clean-price',amount_piasters=500
WHERE id='app-req-employee';
"
assert_eq "SELECT status||'|'||amount_piasters FROM extra_shift_requests WHERE id='app-req-employee';" "approved|500" "Ops approval snapshots the fixed application price"
assert_eq "SELECT earning_type||'|'||amount_piasters FROM payroll_earnings WHERE earning_type='extra_shift' AND source_id='app-req-employee';" "extra_shift|500" "approved application creates one positive payroll earning"
expect_fail "PAYROLL_EARNINGS_IMMUTABLE" "
INSERT INTO payroll_earnings(id,payroll_period_id,payroll_period_employee_id,employee_id,earning_type,source_id,
 amount_piasters,description,created_by_user_id,request_id)
VALUES('app-duplicate-earning','p1','pe1','emp','extra_shift','app-req-employee',500,'Duplicate','ops','app-duplicate-earning-0001');
"
expect_fail "EXTRA_SHIFT_TRANSITION_ACTOR_OR_PRICE_INVALID" "
UPDATE extra_shift_requests SET amount_piasters=900 WHERE id='app-req-employee';
"
expect_fail "EXTRA_SHIFT_REQUEST_IMMUTABLE" "DELETE FROM extra_shift_requests WHERE id='app-req-employee';"
expect_fail_any "INSERT OR REPLACE INTO extra_shift_requests(id,payroll_period_id,payroll_period_employee_id,employee_id,catalog_id,application_date,source_kind,status,created_by_user_id,created_by_role,request_id) VALUES('app-req-employee','p1','pe1','emp','app-clean','2026-01-10','employee','pending_gs','employee_user','employee','app-replace-request-0001');" "EXTRA_SHIFT_REQUEST_IMMUTABLE" "EXTRA_SHIFT_REQUEST_ACTOR_SCOPE_OR_PERIOD_INVALID"
assert_eq "SELECT status||'|'||amount_piasters FROM extra_shift_requests WHERE id='app-req-employee';" "approved|500" "REPLACE cannot reopen an approved extra-shift request"
assert_eq "SELECT COUNT(*) FROM payroll_earnings WHERE earning_type='extra_shift' AND source_id='app-req-employee';" "1" "approved application earning remains after source deletion is rejected"

# GS-created-on-behalf requests carry automatic administrative confirmation, but still need Ops approval.
sql "
INSERT INTO extra_shift_requests(id,payroll_period_id,payroll_period_employee_id,employee_id,catalog_id,application_date,
 source_kind,status,created_by_user_id,created_by_role,confirmed_by_user_id,confirmation_mode,confirmed_at,request_id)
VALUES('app-req-gs','p1','pe1','emp','app-clean','2026-01-11',
 'gs_on_behalf','pending_ops','sup_user','general_supervisor','sup_user','gs_creator_auto',CURRENT_TIMESTAMP,'app-gs-create-0001');
"
assert_eq "SELECT status||'|'||confirmation_mode||'|'||confirmed_by_user_id FROM extra_shift_requests WHERE id='app-req-gs';" "pending_ops|gs_creator_auto|sup_user" "GS on-behalf request is automatically confirmed but not financially approved"
sql "
UPDATE extra_shift_requests SET status='approved',decided_by_user_id='ops',decided_at=CURRENT_TIMESTAMP,
 price_version_id='app-clean-price',amount_piasters=500
WHERE id='app-req-gs';
"
assert_eq "SELECT COUNT(*) FROM payroll_earnings WHERE earning_type='extra_shift' AND source_id='app-req-gs';" "1" "GS on-behalf application earns only after Ops approval"

# Ops sets the bonus amount directly; source and resulting earning are immutable and audited.
sql "
INSERT INTO bonus_awards(id,payroll_period_id,payroll_period_employee_id,employee_id,amount_piasters,reason,created_by_user_id,request_id)
VALUES('bonus-1','p1','pe1','emp',2500,'مكافأة أداء','ops','bonus-award-create-0001');
"
assert_eq "SELECT earning_type||'|'||amount_piasters FROM payroll_earnings WHERE earning_type='bonus' AND source_id='bonus-1';" "bonus|2500" "Ops bonus creates a single positive earning"
expect_fail "BONUS_AWARD_OPS_OR_PERIOD_INVALID" "
INSERT INTO bonus_awards(id,payroll_period_id,payroll_period_employee_id,employee_id,amount_piasters,reason,created_by_user_id,request_id)
VALUES('bonus-gm','p1','pe1','emp',2500,'Unauthorized bonus','gm_user','bonus-gm-create-0001');
"
expect_fail "BONUS_AWARD_IMMUTABLE" "UPDATE bonus_awards SET amount_piasters=1 WHERE id='bonus-1';"
expect_fail "PAYROLL_EARNINGS_IMMUTABLE" "UPDATE payroll_earnings SET amount_piasters=1 WHERE earning_type='bonus' AND source_id='bonus-1';"
assert_eq "SELECT COUNT(*) FROM audit_events WHERE target_type='payroll_earnings' AND target_id IN (SELECT id FROM payroll_earnings WHERE source_id IN ('app-req-employee','app-req-gs','bonus-1'));" "3" "application and bonus earnings are audited"
assert_eq "SELECT COUNT(*) FROM audit_events WHERE target_type='extra_shift_requests' AND target_id IN ('app-req-employee','app-req-gs');" "5" "application creation, GS confirmation and Ops decisions are audited"




# Price changes are forward-only; prior approved earnings keep their captured amount/version.
expect_fail "EXTRA_SHIFT_PRICE_OPS_OR_CHRONOLOGY_INVALID" "
INSERT INTO extra_shift_prices(id,catalog_id,price_piasters,effective_from,created_by_user_id,request_id)
VALUES('app-price-backdated','app-clean',700,date('now','-1 day'),'ops','app-price-backdated-0001');
"
sql "
INSERT INTO extra_shift_prices(id,catalog_id,price_piasters,effective_from,created_by_user_id,request_id)
VALUES('app-clean-price-future','app-clean',700,'2099-01-01','ops','app-price-future-0001');
"
assert_eq "SELECT amount_piasters||'|'||(SELECT price_version_id FROM extra_shift_requests WHERE id='app-req-employee') FROM payroll_earnings WHERE earning_type='extra_shift' AND source_id='app-req-employee';" "500|app-clean-price" "future price changes do not rewrite approved historical earnings"
expect_fail "PAYROLL_APPROVED_IMMUTABLE" "
INSERT INTO bonus_awards(id,payroll_period_id,payroll_period_employee_id,employee_id,amount_piasters,reason,created_by_user_id,request_id)
VALUES('bonus-closed-period','p2','pe2','emp',100,'Closed period bonus','ops','bonus-closed-period-0001');
"




expect_fail "CHECK constraint failed" "
INSERT INTO extra_shift_prices(id,catalog_id,price_piasters,effective_from,created_by_user_id,request_id)
VALUES('app-price-overflow','app-clean',9007199254740992,'2100-01-01','ops','app-price-overflow-0001');
"
expect_fail "CHECK constraint failed" "
INSERT INTO bonus_awards(id,payroll_period_id,payroll_period_employee_id,employee_id,amount_piasters,reason,created_by_user_id,request_id)
VALUES('bonus-overflow','p1','pe1','emp',9007199254740992,'Overflow bonus','ops','bonus-overflow-0001');
"





# An Ops account linked to the target employee cannot approve that employee's application or award them a bonus.
sql "
UPDATE users SET role='ops_manager' WHERE id='employee_user';
INSERT INTO extra_shift_requests(id,payroll_period_id,payroll_period_employee_id,employee_id,catalog_id,application_date,
 source_kind,status,created_by_user_id,created_by_role,confirmed_by_user_id,confirmation_mode,confirmed_at,request_id)
VALUES('app-req-self-approval','p1','pe1','emp','app-clean','2026-01-12',
 'gs_on_behalf','pending_ops','sup_user','general_supervisor','sup_user','gs_creator_auto',CURRENT_TIMESTAMP,'app-self-approval-create-0001');
"
expect_fail "EXTRA_SHIFT_TRANSITION_ACTOR_OR_PRICE_INVALID" "
UPDATE extra_shift_requests SET status='approved',decided_by_user_id='employee_user',decided_at=CURRENT_TIMESTAMP,
 price_version_id='app-clean-price',amount_piasters=500 WHERE id='app-req-self-approval';
"
sql "
UPDATE extra_shift_requests SET status='approved',decided_by_user_id='ops',decided_at=CURRENT_TIMESTAMP,
 price_version_id='app-clean-price',amount_piasters=500 WHERE id='app-req-self-approval';
"
expect_fail "BONUS_AWARD_OPS_OR_PERIOD_INVALID" "
INSERT INTO bonus_awards(id,payroll_period_id,payroll_period_employee_id,employee_id,amount_piasters,reason,created_by_user_id,request_id)
VALUES('bonus-self','p1','pe1','emp',100,'Self award','employee_user','bonus-self-award-0001');
"
sql "UPDATE users SET role='employee' WHERE id='employee_user';"

# Closed payroll has no post-close payment/receipt tracking surface.
assert_eq "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='payroll_manual_disbursements';" "0" "post-close payment tracking table is retired"

# Applying an Ops-created admin expense is finalization, not self-approval.
# Ops-other already approved it; the original creator may run final-pay application.
sql "UPDATE deduction_ledger SET status='applied',last_actor_user_id='ops',last_request_id='admin-expense-finalize-by-creator-0001',updated_at=CURRENT_TIMESTAMP WHERE id='d-admin-outside-cap' AND status='approved';"
assert_eq "SELECT status||'|'||last_actor_user_id FROM deduction_ledger WHERE id='d-admin-outside-cap';" "applied|ops" "Ops creator may finalize an expense approved by a different Ops actor"

# INSERT OR REPLACE must not rewrite append-only source ledgers.
expect_fail "SALARY_HISTORY_IMMUTABLE" "
INSERT OR REPLACE INTO employee_salary_history(id,employee_id,effective_from,monthly_salary_piasters,created_by_user_id,request_id)
VALUES('salary-1','emp','2025-12-01',1,'ops','salary-replace-0001');
"
expect_fail "SHIFT_ASSIGNMENT_IMMUTABLE" "
INSERT OR REPLACE INTO employee_shift_assignments(id,employee_id,shift_id,effective_from,effective_to,created_by,shift_code_snapshot,shift_name_snapshot,start_time_snapshot,end_time_snapshot,grace_minutes_snapshot,site_id_snapshot,timezone_snapshot,snapshot_provenance)
VALUES('assign-emp','emp','shift-1','2025-12-01',NULL,'ops','DAY','Day shift','09:00','17:00',15,'site','Africa/Cairo','captured_at_assignment');
"
expect_fail "WEEKLY_REST_SCHEDULE_IMMUTABLE" "
INSERT OR REPLACE INTO employee_weekly_rest_schedules(id,employee_id,day_of_week,effective_from,created_by_user_id,request_id)
VALUES('rest-emp','emp',1,'2025-12-01','ops','rest-schedule-replace-0001');
"
expect_fail "EXPENSE_SOURCE_IMMUTABLE" "
INSERT OR REPLACE INTO expense_requests(id,payroll_period_employee_id,employee_id,amount_piasters,description,created_by_user_id,request_id)
VALUES('exp-1','pe-cap','cap_emp',1,'replace source','ops','expense-replace-0001');
"
expect_fail "EXPENSE_ORIGIN_ROLE_IMMUTABLE" "
INSERT OR REPLACE INTO expense_request_origin_roles(expense_request_id,created_by_role)
VALUES('exp-1','ops_manager');
"
assert_eq "SELECT created_by_role FROM expense_request_origin_roles WHERE expense_request_id='exp-1';" "employee" "REPLACE cannot change immutable expense creator role snapshot"
expect_fail "PENALTY_RULE_IMMUTABLE" "
INSERT OR REPLACE INTO penalty_rules(id,rule_code,version,label,amount_piasters,effective_from,created_by_user_id,request_id)
VALUES('rule-1','RULE-1',1,'Replace rule',1,'2026-01-01','ops','rule-replace-0001');
"
expect_fail "EXTRA_SHIFT_CATALOG_IMMUTABLE" "
INSERT OR REPLACE INTO extra_shift_catalog(id,code,label,created_by_user_id,request_id)
VALUES('app-clean','REPLACED','Replaced','ops','catalog-replace-0001');
"
expect_fail "EXTRA_SHIFT_PRICE_IMMUTABLE" "
INSERT OR REPLACE INTO extra_shift_prices(id,catalog_id,price_piasters,effective_from,created_by_user_id,request_id)
VALUES('app-clean-price','app-clean',1,'2026-01-01','ops','price-replace-0001');
"
expect_fail "BONUS_AWARD_IMMUTABLE" "
INSERT OR REPLACE INTO bonus_awards(id,payroll_period_id,payroll_period_employee_id,employee_id,amount_piasters,reason,created_by_user_id,request_id)
VALUES('bonus-1','p1','pe1','emp',1,'Replace bonus','ops','bonus-replace-0001');
"

# A different row ID must not replace a workflow row through a partial unique key.
expect_fail "WEEKLY_REST_REQUEST_IMMUTABLE" "
INSERT OR REPLACE INTO weekly_rest_requests(id,employee_id,rest_date,week_start,requested_by_user_id,requested_by_role,status)
VALUES('rest-replace-natural-key','emp','2026-12-30','2026-12-28','employee_user','employee','pending_ops');
"
expect_fail "EXTRA_SHIFT_REQUEST_IMMUTABLE" "
INSERT OR REPLACE INTO extra_shift_requests(id,payroll_period_id,payroll_period_employee_id,employee_id,catalog_id,application_date,
 source_kind,status,created_by_user_id,created_by_role,request_id)
VALUES('app-replace-natural-key','p1','pe1','emp','app-clean','2026-01-10',
 'employee','pending_gs','employee_user','employee','app-replace-natural-0001');
"
expect_fail "PENALTY_SOURCE_IMMUTABLE" "
INSERT OR REPLACE INTO penalty_requests(id,payroll_period_employee_id,employee_id,rule_id,rule_code,rule_version,
 amount_piasters,incident_date,reason,created_by_user_id,request_id)
VALUES('pen-replace-request-key','pe-cap','cap_emp','rule-3001','RULE-3001',1,3001,'2026-04-05',
 'Duplicate request identity','sup_user','penalty-source-pen-1');
"

if [ -n "$(sql "PRAGMA foreign_key_check;")" ]; then
  echo "FAIL: foreign-key violations after financial behavior tests" >&2
  exit 1
fi
echo "PASS: foreign_key_check"
echo "All financial database invariant tests passed."

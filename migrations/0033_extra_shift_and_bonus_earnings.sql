-- Extra-shift applications and bonus earnings. Positive earnings are kept
-- separate from deduction_ledger; every amount is an integer number of piastres.
PRAGMA foreign_keys = ON;

CREATE TABLE extra_shift_catalog (
 id TEXT PRIMARY KEY,
 code TEXT NOT NULL UNIQUE CHECK(length(trim(code)) BETWEEN 2 AND 64),
 label TEXT NOT NULL CHECK(length(trim(label)) BETWEEN 2 AND 160),
 is_active INTEGER NOT NULL DEFAULT 1 CHECK(is_active IN (0,1)),
 created_by_user_id TEXT NOT NULL REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 request_id TEXT NOT NULL CHECK(length(trim(request_id))>=8),
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE extra_shift_prices (
 id TEXT PRIMARY KEY,
 catalog_id TEXT NOT NULL REFERENCES extra_shift_catalog(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 price_piasters INTEGER NOT NULL CHECK(typeof(price_piasters)='integer' AND price_piasters>0 AND price_piasters<=9007199254740991),
 effective_from TEXT NOT NULL CHECK(length(effective_from)=10 AND date(effective_from)=effective_from),
 created_by_user_id TEXT NOT NULL REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 request_id TEXT NOT NULL CHECK(length(trim(request_id))>=8),
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 UNIQUE(catalog_id,effective_from)
);
CREATE INDEX idx_extra_shift_prices_active ON extra_shift_prices(catalog_id,effective_from DESC);

CREATE TRIGGER trg_extra_shift_catalog_insert_guard
BEFORE INSERT ON extra_shift_catalog
WHEN NOT EXISTS(SELECT 1 FROM users WHERE id=NEW.created_by_user_id AND role='ops_manager' AND is_active=1)
BEGIN SELECT RAISE(ABORT,'EXTRA_SHIFT_CATALOG_OPS_ONLY'); END;
CREATE TRIGGER trg_extra_shift_catalog_audit
AFTER INSERT ON extra_shift_catalog
BEGIN
 INSERT INTO audit_events(id,actor_user_id,actor_role,action,target_type,target_id,after_json,request_id)
 SELECT lower(hex(randomblob(16))),NEW.created_by_user_id,u.role,'extra_shift_catalog.created',
  'extra_shift_catalog',NEW.id,json_object('code',NEW.code,'label',NEW.label,'is_active',NEW.is_active),NEW.request_id
 FROM users u WHERE u.id=NEW.created_by_user_id;
END;
CREATE TRIGGER trg_extra_shift_catalog_no_update
BEFORE UPDATE ON extra_shift_catalog
BEGIN SELECT RAISE(ABORT,'EXTRA_SHIFT_CATALOG_IMMUTABLE'); END;
CREATE TRIGGER trg_extra_shift_catalog_no_delete
BEFORE DELETE ON extra_shift_catalog
BEGIN SELECT RAISE(ABORT,'EXTRA_SHIFT_CATALOG_IMMUTABLE'); END;

CREATE TRIGGER trg_extra_shift_price_insert_guard
BEFORE INSERT ON extra_shift_prices
WHEN NOT EXISTS(
 SELECT 1 FROM users u JOIN extra_shift_catalog c ON c.id=NEW.catalog_id
 WHERE u.id=NEW.created_by_user_id AND u.role='ops_manager' AND u.is_active=1 AND c.is_active=1
)
OR NEW.effective_from<date('now')
OR EXISTS(SELECT 1 FROM extra_shift_prices p WHERE p.catalog_id=NEW.catalog_id AND p.effective_from>=NEW.effective_from)
BEGIN SELECT RAISE(ABORT,'EXTRA_SHIFT_PRICE_OPS_OR_CHRONOLOGY_INVALID'); END;
CREATE TRIGGER trg_extra_shift_price_audit
AFTER INSERT ON extra_shift_prices
BEGIN
 INSERT INTO audit_events(id,actor_user_id,actor_role,action,target_type,target_id,after_json,request_id)
 SELECT lower(hex(randomblob(16))),NEW.created_by_user_id,u.role,'extra_shift_price.created',
  'extra_shift_prices',NEW.id,json_object('catalog_id',NEW.catalog_id,'price_piasters',NEW.price_piasters,
  'effective_from',NEW.effective_from),NEW.request_id
 FROM users u WHERE u.id=NEW.created_by_user_id;
END;
CREATE TRIGGER trg_extra_shift_price_no_update
BEFORE UPDATE ON extra_shift_prices
BEGIN SELECT RAISE(ABORT,'EXTRA_SHIFT_PRICE_IMMUTABLE'); END;
CREATE TRIGGER trg_extra_shift_price_no_delete
BEFORE DELETE ON extra_shift_prices
BEGIN SELECT RAISE(ABORT,'EXTRA_SHIFT_PRICE_IMMUTABLE'); END;

CREATE TABLE extra_shift_requests (
 id TEXT PRIMARY KEY,
 payroll_period_id TEXT NOT NULL,
 payroll_period_employee_id TEXT NOT NULL,
 employee_id TEXT NOT NULL,
 catalog_id TEXT NOT NULL REFERENCES extra_shift_catalog(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 application_date TEXT NOT NULL CHECK(length(application_date)=10 AND date(application_date)=application_date),
 source_kind TEXT NOT NULL CHECK(source_kind IN ('employee','gs_on_behalf')),
 status TEXT NOT NULL CHECK(status IN ('pending_gs','pending_ops','rejected_gs','approved','rejected_ops')),
 created_by_user_id TEXT NOT NULL REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 created_by_role TEXT NOT NULL CHECK(created_by_role IN ('employee','general_supervisor')),
 confirmed_by_user_id TEXT REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 confirmation_mode TEXT CHECK(confirmation_mode IN ('gs_manual','gs_creator_auto')),
 confirmed_at TEXT,
 price_version_id TEXT REFERENCES extra_shift_prices(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 amount_piasters INTEGER CHECK(amount_piasters IS NULL OR (typeof(amount_piasters)='integer' AND amount_piasters>0 AND amount_piasters<=9007199254740991)),
 decided_by_user_id TEXT REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 decided_at TEXT,
 decision_reason TEXT,
 request_id TEXT NOT NULL CHECK(length(trim(request_id))>=8),
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 FOREIGN KEY(payroll_period_employee_id,employee_id,payroll_period_id)
  REFERENCES payroll_period_employees(id,employee_id,payroll_period_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 CHECK(
  (source_kind='employee' AND created_by_role='employee' AND (
    (status='pending_gs' AND confirmed_by_user_id IS NULL AND confirmation_mode IS NULL AND confirmed_at IS NULL)
    OR (status IN ('pending_ops','rejected_gs','approved','rejected_ops') AND confirmed_by_user_id IS NOT NULL
      AND confirmation_mode='gs_manual' AND confirmed_at IS NOT NULL)
   ))
  OR
  (source_kind='gs_on_behalf' AND created_by_role='general_supervisor' AND status IN ('pending_ops','approved','rejected_ops')
   AND confirmed_by_user_id=created_by_user_id AND confirmation_mode='gs_creator_auto' AND confirmed_at IS NOT NULL)
 )
);
CREATE UNIQUE INDEX idx_extra_shift_request_dedup
 ON extra_shift_requests(employee_id,catalog_id,application_date)
 WHERE status IN ('pending_gs','pending_ops','approved');
CREATE INDEX idx_extra_shift_requests_queue ON extra_shift_requests(status,created_at);
CREATE INDEX idx_extra_shift_requests_employee ON extra_shift_requests(employee_id,application_date);

CREATE TRIGGER trg_extra_shift_request_insert_guard
BEFORE INSERT ON extra_shift_requests
WHEN NOT EXISTS(
 SELECT 1
 FROM payroll_periods p
 JOIN payroll_period_employees pe ON pe.payroll_period_id=p.id
 JOIN employees e ON e.id=NEW.employee_id
 JOIN users actor ON actor.id=NEW.created_by_user_id AND actor.is_active=1
 JOIN extra_shift_catalog c ON c.id=NEW.catalog_id AND c.is_active=1
 WHERE p.id=NEW.payroll_period_id AND p.status='open'
  AND p.month_key=substr(NEW.application_date,1,7)
  AND pe.id=NEW.payroll_period_employee_id AND pe.employee_id=e.id
  AND e.employment_status='active'
  AND (
   (NEW.source_kind='employee' AND actor.role='employee' AND actor.employee_id=e.id
    AND NEW.created_by_role='employee' AND NEW.status='pending_gs'
    AND NEW.confirmed_by_user_id IS NULL AND NEW.confirmation_mode IS NULL AND NEW.confirmed_at IS NULL)
   OR
   (NEW.source_kind='gs_on_behalf' AND actor.role='general_supervisor'
    AND NEW.created_by_role='general_supervisor' AND NEW.status='pending_ops'
    AND NEW.confirmed_by_user_id=actor.id AND NEW.confirmation_mode='gs_creator_auto'
    AND NEW.confirmed_at IS NOT NULL
    AND EXISTS(SELECT 1 FROM employees sup WHERE sup.id=actor.employee_id
      AND sup.employment_status='active' AND sup.id=e.supervisor_employee_id AND sup.site_id=e.site_id))
  )
)
BEGIN SELECT RAISE(ABORT,'EXTRA_SHIFT_REQUEST_ACTOR_SCOPE_OR_PERIOD_INVALID'); END;

CREATE TRIGGER trg_extra_shift_request_audit_create
AFTER INSERT ON extra_shift_requests
BEGIN
 INSERT INTO audit_events(id,actor_user_id,actor_role,action,target_type,target_id,after_json,request_id)
 SELECT lower(hex(randomblob(16))),NEW.created_by_user_id,u.role,'extra_shift_request.created',
  'extra_shift_requests',NEW.id,json_object('employee_id',NEW.employee_id,'catalog_id',NEW.catalog_id,
  'application_date',NEW.application_date,'source_kind',NEW.source_kind,'status',NEW.status,
  'confirmation_mode',NEW.confirmation_mode),NEW.request_id
 FROM users u WHERE u.id=NEW.created_by_user_id;
END;

CREATE TRIGGER trg_extra_shift_request_transition_guard
BEFORE UPDATE ON extra_shift_requests
WHEN NEW.id<>OLD.id OR NEW.payroll_period_id<>OLD.payroll_period_id
 OR NEW.payroll_period_employee_id<>OLD.payroll_period_employee_id OR NEW.employee_id<>OLD.employee_id
 OR NEW.catalog_id<>OLD.catalog_id OR NEW.application_date<>OLD.application_date
 OR NEW.source_kind<>OLD.source_kind OR NEW.created_by_user_id<>OLD.created_by_user_id
 OR NEW.created_by_role<>OLD.created_by_role OR NEW.request_id<>OLD.request_id OR NEW.created_at<>OLD.created_at
 OR NOT (
  (OLD.status='pending_gs' AND NEW.status IN ('pending_ops','rejected_gs')
   AND NEW.confirmed_by_user_id IS NOT NULL AND NEW.confirmation_mode='gs_manual' AND NEW.confirmed_at IS NOT NULL
   AND NEW.decided_by_user_id IS NULL AND NEW.price_version_id IS NULL AND NEW.amount_piasters IS NULL
   AND EXISTS(SELECT 1 FROM users u JOIN employees sup ON sup.id=u.employee_id
    JOIN employees e ON e.id=OLD.employee_id
    WHERE u.id=NEW.confirmed_by_user_id AND u.role='general_supervisor' AND u.is_active=1
     AND sup.employment_status='active' AND sup.id=e.supervisor_employee_id AND sup.site_id=e.site_id)
   AND (NEW.status='pending_ops' OR length(trim(COALESCE(NEW.decision_reason,'')))>=3))
  OR
  (OLD.status='pending_ops' AND NEW.status IN ('approved','rejected_ops')
   AND NEW.confirmed_by_user_id=OLD.confirmed_by_user_id AND NEW.confirmation_mode=OLD.confirmation_mode
   AND NEW.confirmed_at=OLD.confirmed_at
   AND NEW.decided_by_user_id IS NOT NULL AND NEW.decided_at IS NOT NULL
   AND NEW.decided_by_user_id<>OLD.created_by_user_id
   AND EXISTS(SELECT 1 FROM users u WHERE u.id=NEW.decided_by_user_id AND u.role='ops_manager' AND u.is_active=1
     AND (u.employee_id IS NULL OR u.employee_id<>OLD.employee_id))
   AND (NEW.status='approved'
    AND NEW.price_version_id IS NOT NULL AND NEW.amount_piasters>0
    AND EXISTS(SELECT 1 FROM extra_shift_prices ep
      WHERE ep.id=NEW.price_version_id AND ep.catalog_id=NEW.catalog_id
       AND ep.effective_from<=date(NEW.decided_at)
       AND ep.id=(SELECT ep2.id FROM extra_shift_prices ep2
         WHERE ep2.catalog_id=NEW.catalog_id AND ep2.effective_from<=date(NEW.decided_at)
         ORDER BY ep2.effective_from DESC LIMIT 1)
       AND ep.price_piasters=NEW.amount_piasters)
    OR NEW.status='rejected_ops' AND NEW.price_version_id IS NULL AND NEW.amount_piasters IS NULL
     AND length(trim(COALESCE(NEW.decision_reason,'')))>=3)
  )
 )
BEGIN SELECT RAISE(ABORT,'EXTRA_SHIFT_TRANSITION_ACTOR_OR_PRICE_INVALID'); END;

CREATE TABLE payroll_earnings (
 id TEXT PRIMARY KEY,
 payroll_period_id TEXT NOT NULL,
 payroll_period_employee_id TEXT NOT NULL,
 employee_id TEXT NOT NULL,
 earning_type TEXT NOT NULL CHECK(earning_type IN ('extra_shift','bonus')),
 source_id TEXT NOT NULL,
 amount_piasters INTEGER NOT NULL CHECK(typeof(amount_piasters)='integer' AND amount_piasters>0 AND amount_piasters<=9007199254740991),
 description TEXT NOT NULL CHECK(length(trim(description)) BETWEEN 2 AND 500),
 created_by_user_id TEXT NOT NULL REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 request_id TEXT NOT NULL CHECK(length(trim(request_id))>=8),
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 FOREIGN KEY(payroll_period_employee_id,employee_id,payroll_period_id)
  REFERENCES payroll_period_employees(id,employee_id,payroll_period_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 UNIQUE(earning_type,source_id)
);
CREATE INDEX idx_payroll_earnings_period_employee ON payroll_earnings(payroll_period_id,employee_id);

CREATE TRIGGER trg_extra_shift_request_earning
AFTER UPDATE OF status ON extra_shift_requests
WHEN OLD.status='pending_ops' AND NEW.status='approved'
BEGIN
 INSERT INTO payroll_earnings(id,payroll_period_id,payroll_period_employee_id,employee_id,
  earning_type,source_id,amount_piasters,description,created_by_user_id,request_id)
 VALUES(lower(hex(randomblob(16))),NEW.payroll_period_id,NEW.payroll_period_employee_id,NEW.employee_id,
  'extra_shift',NEW.id,NEW.amount_piasters,
  (SELECT label FROM extra_shift_catalog WHERE id=NEW.catalog_id),
  NEW.decided_by_user_id,NEW.request_id);
END;
CREATE TRIGGER trg_extra_shift_request_audit_decision
AFTER UPDATE OF status ON extra_shift_requests
WHEN OLD.status<>NEW.status
BEGIN
 INSERT INTO audit_events(id,actor_user_id,actor_role,action,target_type,target_id,before_json,after_json,reason,request_id)
 SELECT lower(hex(randomblob(16))),COALESCE(NEW.decided_by_user_id,NEW.confirmed_by_user_id),u.role,
  'extra_shift_request.'||NEW.status,'extra_shift_requests',NEW.id,
  json_object('status',OLD.status,'amount_piasters',OLD.amount_piasters),
  json_object('status',NEW.status,'amount_piasters',NEW.amount_piasters,'price_version_id',NEW.price_version_id),
  NEW.decision_reason,NEW.request_id
 FROM users u WHERE u.id=COALESCE(NEW.decided_by_user_id,NEW.confirmed_by_user_id);
END;

CREATE TRIGGER trg_payroll_earnings_insert_guard
BEFORE INSERT ON payroll_earnings
WHEN NOT EXISTS(
 SELECT 1 FROM payroll_periods p
 JOIN payroll_period_employees pe ON pe.id=NEW.payroll_period_employee_id
 JOIN users actor ON actor.id=NEW.created_by_user_id AND actor.role='ops_manager' AND actor.is_active=1
 WHERE p.id=NEW.payroll_period_id AND p.status='open'
  AND pe.payroll_period_id=p.id AND pe.employee_id=NEW.employee_id
  AND (
   (NEW.earning_type='extra_shift' AND EXISTS(SELECT 1 FROM extra_shift_requests x
    WHERE x.id=NEW.source_id AND x.status='approved' AND x.payroll_period_id=p.id
     AND x.payroll_period_employee_id=pe.id AND x.employee_id=NEW.employee_id
     AND x.amount_piasters=NEW.amount_piasters AND x.decided_by_user_id=NEW.created_by_user_id))
   OR
   (NEW.earning_type='bonus' AND EXISTS(SELECT 1 FROM bonus_awards b
    WHERE b.id=NEW.source_id AND b.payroll_period_id=p.id AND b.payroll_period_employee_id=pe.id
     AND b.employee_id=NEW.employee_id AND b.amount_piasters=NEW.amount_piasters
     AND b.created_by_user_id=NEW.created_by_user_id))
  )
)
BEGIN SELECT RAISE(ABORT,'PAYROLL_EARNING_SOURCE_OR_PERIOD_INVALID'); END;
CREATE TRIGGER trg_payroll_earnings_audit
AFTER INSERT ON payroll_earnings
BEGIN
 INSERT INTO audit_events(id,actor_user_id,actor_role,action,target_type,target_id,after_json,request_id)
 SELECT lower(hex(randomblob(16))),NEW.created_by_user_id,u.role,'payroll_earning.created',
  'payroll_earnings',NEW.id,json_object('employee_id',NEW.employee_id,'earning_type',NEW.earning_type,
  'source_id',NEW.source_id,'amount_piasters',NEW.amount_piasters,'payroll_period_id',NEW.payroll_period_id),NEW.request_id
 FROM users u WHERE u.id=NEW.created_by_user_id;
END;
CREATE TRIGGER trg_payroll_earnings_no_update
BEFORE UPDATE ON payroll_earnings
BEGIN SELECT RAISE(ABORT,'PAYROLL_EARNINGS_IMMUTABLE'); END;
CREATE TRIGGER trg_payroll_earnings_no_delete
BEFORE DELETE ON payroll_earnings
BEGIN SELECT RAISE(ABORT,'PAYROLL_EARNINGS_IMMUTABLE'); END;

CREATE TABLE bonus_awards (
 id TEXT PRIMARY KEY,
 payroll_period_id TEXT NOT NULL,
 payroll_period_employee_id TEXT NOT NULL,
 employee_id TEXT NOT NULL,
 amount_piasters INTEGER NOT NULL CHECK(typeof(amount_piasters)='integer' AND amount_piasters>0 AND amount_piasters<=9007199254740991),
 reason TEXT NOT NULL CHECK(length(trim(reason)) BETWEEN 3 AND 500),
 created_by_user_id TEXT NOT NULL REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 request_id TEXT NOT NULL CHECK(length(trim(request_id))>=8),
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 FOREIGN KEY(payroll_period_employee_id,employee_id,payroll_period_id)
  REFERENCES payroll_period_employees(id,employee_id,payroll_period_id) ON UPDATE RESTRICT ON DELETE RESTRICT
);
CREATE TRIGGER trg_bonus_award_insert_guard
BEFORE INSERT ON bonus_awards
WHEN NOT EXISTS(
 SELECT 1 FROM payroll_periods p
 JOIN payroll_period_employees pe ON pe.id=NEW.payroll_period_employee_id
 JOIN users u ON u.id=NEW.created_by_user_id AND u.role='ops_manager' AND u.is_active=1
  AND (u.employee_id IS NULL OR u.employee_id<>NEW.employee_id)
 WHERE p.id=NEW.payroll_period_id AND p.status='open'
  AND pe.payroll_period_id=p.id AND pe.employee_id=NEW.employee_id
)
BEGIN SELECT RAISE(ABORT,'BONUS_AWARD_OPS_OR_PERIOD_INVALID'); END;
CREATE TRIGGER trg_bonus_award_to_earning
AFTER INSERT ON bonus_awards
BEGIN
 INSERT INTO payroll_earnings(id,payroll_period_id,payroll_period_employee_id,employee_id,
  earning_type,source_id,amount_piasters,description,created_by_user_id,request_id)
 VALUES(lower(hex(randomblob(16))),NEW.payroll_period_id,NEW.payroll_period_employee_id,NEW.employee_id,
  'bonus',NEW.id,NEW.amount_piasters,NEW.reason,NEW.created_by_user_id,NEW.request_id);
END;
CREATE TRIGGER trg_bonus_award_audit
AFTER INSERT ON bonus_awards
BEGIN
 INSERT INTO audit_events(id,actor_user_id,actor_role,action,target_type,target_id,after_json,request_id)
 SELECT lower(hex(randomblob(16))),NEW.created_by_user_id,u.role,'bonus_awarded',
  'bonus_awards',NEW.id,json_object('employee_id',NEW.employee_id,'payroll_period_id',NEW.payroll_period_id,
  'amount_piasters',NEW.amount_piasters,'reason',NEW.reason),NEW.request_id
 FROM users u WHERE u.id=NEW.created_by_user_id;
END;
CREATE TRIGGER trg_bonus_award_no_update
BEFORE UPDATE ON bonus_awards
BEGIN SELECT RAISE(ABORT,'BONUS_AWARD_IMMUTABLE'); END;
CREATE TRIGGER trg_bonus_award_no_delete
BEFORE DELETE ON bonus_awards
BEGIN SELECT RAISE(ABORT,'BONUS_AWARD_IMMUTABLE'); END;

CREATE TRIGGER trg_payroll_period_close_requires_earnings_resolved
BEFORE UPDATE OF status ON payroll_periods
WHEN NEW.status='closed'
 AND EXISTS(SELECT 1 FROM extra_shift_requests x WHERE x.payroll_period_id=OLD.id AND x.status IN ('pending_gs','pending_ops'))
BEGIN SELECT RAISE(ABORT,'PAYROLL_EXTRA_SHIFT_REQUESTS_PENDING'); END;

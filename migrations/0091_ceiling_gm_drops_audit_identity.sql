-- The gm does not unmask audit actors. `audit.identity.read` is the key that shows who did what in
-- the audit log, and the gm reads that log with the actor masked (tests/permissions-audit.test.mjs).
-- The old server let the gm read an employee's national id from the employee file, which is a
-- different capability and is not this key: it travels with `employees.read` on the file route.
DELETE FROM permission_ceilings WHERE role='gm' AND permission_key='audit.identity.read';

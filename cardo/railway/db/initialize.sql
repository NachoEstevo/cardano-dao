\set ON_ERROR_STOP on
BEGIN;
\i /opt/cardo/accounts.sql

-- Keep the existing identity and membership rules. The web login has no
-- permission to create or read card data, issuer records or money movements.
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM kado_app;
REVOKE EXECUTE ON FUNCTION pending_work(),purge_expired_offers() FROM kado_app;
GRANT SELECT,INSERT ON people,commands,audit,notices TO kado_app;
GRANT SELECT,INSERT,UPDATE ON passkeys,workspaces,members,invites,requests TO kado_app;
GRANT SELECT,INSERT,DELETE ON sessions,challenges TO kado_app;
ALTER TABLE people ADD CONSTRAINT no_test_users CHECK(family IS NULL);
ALTER TABLE requests ADD CONSTRAINT planning_only CHECK(
  kind='budget' AND route='balance' AND card IS NULL AND amount>0 AND fee=0 AND actor=holder
  AND reviewer IS DISTINCT FROM actor AND amount<=1000000
);
CREATE INDEX planning_month ON requests(workspace,period,holder,state);
CREATE INDEX sessions_expiry ON sessions(expires);
CREATE INDEX challenges_expiry ON challenges(expires);
CREATE UNIQUE INDEX owner_team_names ON workspaces(owner,lower(name)) WHERE kind='company';

CREATE TABLE expenses (
  workspace uuid NOT NULL, id uuid NOT NULL DEFAULT gen_random_uuid(),
  request uuid NOT NULL, amount int NOT NULL CHECK(amount BETWEEN 1 AND 1000000),
  merchant text NOT NULL CHECK(length(merchant) BETWEEN 1 AND 100),
  created timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(workspace,id), UNIQUE(workspace,request),
  FOREIGN KEY(workspace,request) REFERENCES requests
);
ALTER TABLE expenses ENABLE ROW LEVEL SECURITY;
CREATE POLICY isolate ON expenses USING (workspace=current_space()) WITH CHECK (workspace=current_space());
GRANT SELECT,INSERT ON expenses TO kado_app;

REVOKE CONNECT, TEMP ON DATABASE cardo FROM PUBLIC;
GRANT CONNECT ON DATABASE cardo TO kado_app;
\getenv runtime_password CARDO_DB_PASSWORD
ALTER ROLE kado_app LOGIN PASSWORD :'runtime_password' CONNECTION LIMIT 24;
COMMIT;

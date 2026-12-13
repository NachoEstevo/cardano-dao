-- One immutable local emulator trace per workspace and UTC month.
CREATE TABLE budget_steps (
  workspace uuid NOT NULL REFERENCES workspaces,
  period date NOT NULL, revision int NOT NULL CHECK (revision>=0),
  operation uuid, action text NOT NULL CHECK(action IN ('open','release','toggle')),
  cap int NOT NULL CHECK(cap>0), used int NOT NULL CHECK(used>=0 AND used<=cap),
  paused boolean NOT NULL, unit text NOT NULL, hash text UNIQUE NOT NULL,
  previous text, signed_tx text NOT NULL, height int NOT NULL CHECK(height>0),
  intent text, created timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(workspace,period,revision),
  UNIQUE(workspace,operation), UNIQUE(workspace,period,hash),
  FOREIGN KEY(workspace,operation) REFERENCES operations(workspace,id),
  FOREIGN KEY(workspace,period,previous) REFERENCES budget_steps(workspace,period,hash),
  CHECK((action='release')=(operation IS NOT NULL)),
  CHECK((action='release')=(intent IS NOT NULL)),
  CHECK((revision=0)=(previous IS NULL) AND (revision=0)=(action='open'))
);
ALTER TABLE budget_steps ENABLE ROW LEVEL SECURITY;
CREATE POLICY isolate ON budget_steps USING (workspace=current_space()) WITH CHECK(workspace=current_space());
GRANT SELECT,INSERT ON budget_steps TO kado_app;

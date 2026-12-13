-- Isolated rehearsal database. No customer, issuer or wallet secrets.
CREATE ROLE kado_app NOSUPERUSER NOINHERIT NOBYPASSRLS;
REVOKE CREATE ON SCHEMA public FROM public;
SET LOCAL search_path TO public;

CREATE TABLE people (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text NOT NULL,
  handle text UNIQUE NOT NULL, family uuid, created timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE passkeys (
  id text PRIMARY KEY, person uuid NOT NULL REFERENCES people, key_bytes bytea NOT NULL,
  counter bigint NOT NULL, transports text[] NOT NULL, created timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE challenges (
  digest text PRIMARY KEY, ceremony text NOT NULL, challenge text NOT NULL, identity jsonb NOT NULL,
  expires timestamptz NOT NULL
);
CREATE TABLE sessions (
  digest text PRIMARY KEY, person uuid NOT NULL REFERENCES people, expires timestamptz NOT NULL,
  created timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE workspaces (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text NOT NULL,
  owner uuid NOT NULL REFERENCES people, kind text NOT NULL CHECK (kind IN ('personal','company')),
  status text NOT NULL CHECK (status IN ('draft','eligible','review','restricted','closed')),
  eligible_until timestamptz NOT NULL DEFAULT now() + interval '90 days',
  cap int NOT NULL DEFAULT 100000 CHECK(cap>=0), version int NOT NULL DEFAULT 1,
  paused boolean NOT NULL DEFAULT false, created timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX one_personal ON workspaces (owner) WHERE kind='personal';
CREATE TABLE members (
  workspace uuid NOT NULL REFERENCES workspaces, person uuid NOT NULL REFERENCES people,
  roles text[] NOT NULL CHECK(cardinality(roles)>0 AND roles <@ ARRAY['owner','admin','finance','approver','employee','auditor']
    AND (NOT roles @> ARRAY['auditor'] OR cardinality(roles)=1)),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','removed')),
  eligible_until timestamptz NOT NULL DEFAULT now() + interval '90 days',
  cap int NOT NULL CHECK(cap>=0), version int NOT NULL DEFAULT 1,
  PRIMARY KEY (workspace,person)
);
CREATE TABLE invites (
  workspace uuid NOT NULL REFERENCES workspaces, id uuid NOT NULL DEFAULT gen_random_uuid(),
  recipient uuid NOT NULL REFERENCES people, creator uuid NOT NULL, roles text[] NOT NULL, cap int NOT NULL,
  state text NOT NULL DEFAULT 'open' CHECK(state IN ('open','accepted','withdrawn','expired')),
  expires timestamptz NOT NULL DEFAULT now() + interval '2 days',
  accepted timestamptz, disclosure int,
  PRIMARY KEY (workspace,id), FOREIGN KEY (workspace,creator) REFERENCES members
);
CREATE UNIQUE INDEX one_invitation ON invites(workspace,recipient) WHERE state='open';
CREATE TABLE commands (
  workspace uuid NOT NULL, actor uuid NOT NULL, command_key text NOT NULL,
  digest text NOT NULL, result jsonb NOT NULL, created timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(workspace,actor,command_key), FOREIGN KEY (workspace,actor) REFERENCES members
);
CREATE TABLE audit (
  workspace uuid NOT NULL REFERENCES workspaces, actor uuid, id bigint GENERATED ALWAYS AS IDENTITY,
  action text NOT NULL, object_id uuid NOT NULL, note text NOT NULL DEFAULT '',
  created timestamptz NOT NULL DEFAULT clock_timestamp(), PRIMARY KEY(workspace,id)
);
CREATE TABLE cards (
  workspace uuid NOT NULL REFERENCES workspaces, id uuid NOT NULL DEFAULT gen_random_uuid(),
  holder uuid NOT NULL, ref text NOT NULL UNIQUE, tail text NOT NULL CHECK(tail ~ '^[0-9]{4}$'),
  state text NOT NULL CHECK (state IN ('active','frozen','retired')),
  desired text NOT NULL CHECK (desired IN ('active','frozen','retired')),
  version int NOT NULL DEFAULT 1, blocked boolean NOT NULL DEFAULT false,
  created timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace,id), FOREIGN KEY(workspace,holder) REFERENCES members
);
CREATE UNIQUE INDEX one_card ON cards(workspace, holder) WHERE state <> 'retired';
CREATE TABLE requests (
  workspace uuid NOT NULL REFERENCES workspaces, id uuid NOT NULL DEFAULT gen_random_uuid(),
  actor uuid NOT NULL, holder uuid NOT NULL, reviewer uuid, card uuid,
  kind text NOT NULL CHECK(kind IN ('issue','load','budget','fund','unfreeze','return','retire','withdraw','roles')),
  route text NOT NULL CHECK (route IN ('balance','direct','deposit')),
  amount int NOT NULL CHECK(amount>=0), fee int NOT NULL CHECK(fee>=0), purpose text NOT NULL,
  terms jsonb NOT NULL, period date NOT NULL, expires timestamptz NOT NULL,
  state text NOT NULL CHECK(state IN ('pending','approved','declined','void','expired')),
  created timestamptz NOT NULL DEFAULT clock_timestamp(), decided timestamptz,
  PRIMARY KEY(workspace,id), FOREIGN KEY(workspace,actor) REFERENCES members,
  FOREIGN KEY(workspace,holder) REFERENCES members, FOREIGN KEY(workspace,reviewer) REFERENCES members,
  FOREIGN KEY(workspace,card) REFERENCES cards
);
CREATE INDEX request_period ON requests(workspace,period,holder);
CREATE TABLE offers (
  workspace uuid NOT NULL, id uuid NOT NULL DEFAULT gen_random_uuid(), actor uuid NOT NULL,
  card uuid, route text NOT NULL CHECK(route IN ('direct','deposit')), gross int NOT NULL CHECK(gross>=500),
  quote jsonb NOT NULL, expires timestamptz NOT NULL, consumed boolean NOT NULL DEFAULT false,
  PRIMARY KEY(workspace,id), FOREIGN KEY(workspace,actor) REFERENCES members,
  FOREIGN KEY(workspace,card) REFERENCES cards
);
CREATE TABLE operations (
  workspace uuid NOT NULL REFERENCES workspaces, id uuid NOT NULL DEFAULT gen_random_uuid(),
  request uuid, card uuid, kind text NOT NULL, holder uuid NOT NULL,
  state text NOT NULL CHECK(state IN ('queued','sent','review','done','failed','void')),
  ref text UNIQUE NOT NULL, stage text NOT NULL DEFAULT 'reserved',
  created timestamptz NOT NULL DEFAULT clock_timestamp(), updated timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(workspace,id), UNIQUE (workspace,request),
  FOREIGN KEY(workspace,request) REFERENCES requests, FOREIGN KEY(workspace,card) REFERENCES cards,
  FOREIGN KEY(workspace,holder) REFERENCES members
);
CREATE INDEX operation_job ON operations(state,created) WHERE state IN ('queued','sent');
CREATE TABLE funding (
  workspace uuid NOT NULL, operation uuid NOT NULL, intent_hash text NOT NULL UNIQUE,
  destination text NOT NULL UNIQUE, amount bigint NOT NULL CHECK(amount>0), token text NOT NULL,
  evidence_hashes jsonb NOT NULL DEFAULT '{}', treasury_proof jsonb,
  expires timestamptz NOT NULL, release_id text UNIQUE, swap_id text UNIQUE, transfer_id text UNIQUE,
  credit_id text UNIQUE, refund_id text UNIQUE, dex_id text UNIQUE, PRIMARY KEY(workspace,operation),
  FOREIGN KEY(workspace,operation) REFERENCES operations
);
-- Every row is a balanced debit and credit of the same asset. No balance column.
CREATE TABLE entries (
  workspace uuid NOT NULL REFERENCES workspaces, ref text NOT NULL, asset text NOT NULL CHECK(asset IN ('USD','USDT_POL','LOVELACE','USDCX')),
  debit text NOT NULL, credit text NOT NULL, units bigint NOT NULL CHECK(units>0),
  memo text NOT NULL, created timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(workspace,ref), CHECK (debit<>credit)
);
CREATE INDEX entries_debit ON entries(workspace,asset,debit);
CREATE INDEX entries_credit ON entries(workspace,asset,credit);
CREATE TABLE purchases (
  workspace uuid NOT NULL, id uuid NOT NULL DEFAULT gen_random_uuid(), card uuid NOT NULL,
  ref text NOT NULL UNIQUE, parent uuid, kind text NOT NULL CHECK(kind IN ('purchase','refund','fee')),
  merchant text NOT NULL, category text, amount int NOT NULL CHECK(amount>0),
  state text NOT NULL CHECK(state IN ('pending','settled','reversed','declined')),
  happened timestamptz NOT NULL, posted timestamptz, created timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(workspace,id), FOREIGN KEY(workspace,card) REFERENCES cards,
  FOREIGN KEY(workspace,parent) REFERENCES purchases
);
CREATE INDEX card_activity ON purchases(workspace,card,happened DESC,id DESC);
CREATE TABLE evidence (
  workspace uuid NOT NULL, purchase uuid NOT NULL, author uuid NOT NULL,
  note text NOT NULL, attachment bytea, digest text, created timestamptz NOT NULL DEFAULT now(),
  status text NOT NULL DEFAULT 'submitted' CHECK(status IN ('submitted','reviewed','changes')),
  reviewer uuid, decision text, FOREIGN KEY(workspace,reviewer) REFERENCES members,
  PRIMARY KEY(workspace,purchase), FOREIGN KEY(workspace,purchase) REFERENCES purchases,
  FOREIGN KEY(workspace,author) REFERENCES members
);
CREATE TABLE cases (
  workspace uuid NOT NULL REFERENCES workspaces, id uuid NOT NULL DEFAULT gen_random_uuid(),
  author uuid REFERENCES people, topic text NOT NULL, reason text NOT NULL, target uuid,
  state text NOT NULL DEFAULT 'open' CHECK(state IN ('open','investigating','resolved')),
  created timestamptz NOT NULL DEFAULT now(), due timestamptz NOT NULL DEFAULT now()+interval '1 day',
  resolution text, PRIMARY KEY(workspace,id)
);
CREATE TABLE events (
  workspace uuid NOT NULL REFERENCES workspaces, id text PRIMARY KEY, digest text NOT NULL,
  kind text NOT NULL, result text NOT NULL, created timestamptz NOT NULL DEFAULT clock_timestamp()
);
-- Independent simulated processor. No raw card credentials or verification codes.
CREATE TABLE issuer_movements (
  workspace uuid NOT NULL REFERENCES workspaces, ref text NOT NULL, kind text NOT NULL, snapshot jsonb NOT NULL,
  created timestamptz NOT NULL DEFAULT clock_timestamp(), PRIMARY KEY(workspace,ref)
);
CREATE TABLE issuer_accounts (
  workspace uuid NOT NULL REFERENCES workspaces, account text NOT NULL, amount bigint NOT NULL,
  PRIMARY KEY(workspace,account)
);
CREATE TABLE notices (
  workspace uuid NOT NULL, person uuid NOT NULL, id uuid NOT NULL DEFAULT gen_random_uuid(),
  ref text NOT NULL, message text NOT NULL, seen boolean NOT NULL DEFAULT false,
  created timestamptz NOT NULL DEFAULT clock_timestamp(), PRIMARY KEY(workspace,id),
  UNIQUE(workspace,person,ref), FOREIGN KEY(workspace,person) REFERENCES members
);

-- No table owner or superuser connections in the app. Scope is SET LOCAL.
CREATE FUNCTION current_space() RETURNS uuid LANGUAGE sql STABLE AS
  $$ SELECT nullif(current_setting('kado.scope',true),'')::uuid $$;
ALTER TABLE workspaces ENABLE ROW LEVEL SECURITY;
CREATE POLICY isolate ON workspaces USING (id=current_space()) WITH CHECK (id=current_space());
DO $$
DECLARE tab text;
BEGIN
  FOREACH tab IN ARRAY ARRAY['members','invites','commands','audit','cards','requests','operations','funding',
      'entries','purchases','evidence','cases','events','issuer_movements','issuer_accounts','notices','offers']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', tab);
    EXECUTE format('CREATE POLICY isolate ON %I USING (workspace=current_space()) WITH CHECK (workspace=current_space())', tab);
  END LOOP;
END $$;

-- Bootstrap lookups expose only the signed-in person's scopes, not directories.
CREATE FUNCTION memberships() RETURNS TABLE(id uuid,name text,kind text,roles text[],status text)
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT w.id,w.name,w.kind,m.roles,w.status FROM workspaces w JOIN members m ON m.workspace=w.id
    WHERE m.person=nullif(current_setting('kado.actor',true),'')::uuid AND m.status='active'
    ORDER BY w.kind,w.name
$$;
CREATE FUNCTION invitations() RETURNS TABLE(id uuid,workspace uuid,name text,roles text[],cap int,expires timestamptz)
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT i.id,w.id,w.name,i.roles,i.cap,i.expires FROM invites i JOIN workspaces w ON w.id=i.workspace
    WHERE i.recipient=nullif(current_setting('kado.actor',true),'')::uuid AND i.state='open' AND i.expires>now()
$$;
CREATE FUNCTION pending_work() RETURNS TABLE(workspace uuid,id uuid,observer boolean)
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT workspace,id,state='sent' FROM operations
  WHERE state='queued' OR (state='sent' AND updated<now()-interval '3 minutes')
  ORDER BY (kind='freeze') DESC,created LIMIT 64
$$;
-- Price previews are disposable. Approved requests store only their agreed terms.
CREATE INDEX offers_expiry ON offers(expires);
CREATE FUNCTION purge_expired_offers() RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  DELETE FROM offers WHERE expires<=now()
$$;

GRANT SELECT,INSERT,UPDATE ON people,passkeys,workspaces,members,invites,cards,requests,offers,
  operations,funding,purchases,cases,notices,issuer_accounts TO kado_app;
GRANT SELECT,INSERT,DELETE ON sessions,challenges TO kado_app;
GRANT SELECT,INSERT ON evidence TO kado_app;
GRANT UPDATE ON evidence TO kado_app;
GRANT SELECT,INSERT ON commands,audit,entries,events,issuer_movements TO kado_app;
REVOKE EXECUTE ON FUNCTION memberships(),invitations(),pending_work(),purge_expired_offers() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION memberships(),invitations(),pending_work(),purge_expired_offers() TO kado_app;

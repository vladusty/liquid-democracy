PRAGMA foreign_keys = ON;

CREATE TABLE users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  active INTEGER NOT NULL DEFAULT 1,
  pin_salt TEXT,
  pin_hash TEXT,
  pin_iterations INTEGER,
  created_at TEXT NOT NULL
);

CREATE TABLE trusted_devices (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE INDEX idx_trusted_devices_user ON trusted_devices(user_id);

CREATE TABLE organizations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  organization_type TEXT NOT NULL DEFAULT 'CUSTOM',
  preset TEXT NOT NULL DEFAULT 'CUSTOM',
  created_by INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  FOREIGN KEY(created_by) REFERENCES users(id)
);

CREATE TABLE organization_members (
  organization_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  joined_at TEXT NOT NULL,
  PRIMARY KEY(organization_id, user_id),
  FOREIGN KEY(organization_id) REFERENCES organizations(id) ON DELETE CASCADE,
  FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE constitutions (
  organization_id INTEGER PRIMARY KEY,
  open_votes INTEGER NOT NULL DEFAULT 1,
  transitive_delegation INTEGER NOT NULL DEFAULT 1,
  standing_enabled INTEGER NOT NULL DEFAULT 1,
  one_time_enabled INTEGER NOT NULL DEFAULT 1,
  endorsements_enabled INTEGER NOT NULL DEFAULT 0,
  endorsement_fraction REAL NOT NULL DEFAULT 0.01,
  endorsement_min INTEGER NOT NULL DEFAULT 2,
  endorsement_bypass_under INTEGER NOT NULL DEFAULT 7,
  enact_mode TEXT NOT NULL DEFAULT 'TWO_THIRDS' CHECK(enact_mode IN ('MAJORITY','TWO_THIRDS','FRACTION')),
  enact_fraction REAL NOT NULL DEFAULT 0.5,
  revoke_fraction REAL NOT NULL DEFAULT 0.6666667,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY(organization_id) REFERENCES organizations(id) ON DELETE CASCADE
);

CREATE TABLE spaces (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  organization_id INTEGER NOT NULL,
  name TEXT NOT NULL,
  parent_id INTEGER,
  space_type TEXT NOT NULL DEFAULT 'GROUP',
  created_at TEXT NOT NULL,
  UNIQUE(organization_id, name),
  FOREIGN KEY(organization_id) REFERENCES organizations(id) ON DELETE CASCADE,
  FOREIGN KEY(parent_id) REFERENCES spaces(id) ON DELETE SET NULL
);

CREATE TABLE space_members (
  space_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  joined_at TEXT NOT NULL,
  PRIMARY KEY(space_id, user_id),
  FOREIGN KEY(space_id) REFERENCES spaces(id) ON DELETE CASCADE,
  FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE topics (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  organization_id INTEGER NOT NULL,
  name TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE(organization_id, name),
  FOREIGN KEY(organization_id) REFERENCES organizations(id) ON DELETE CASCADE
);

CREATE TABLE decisions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  organization_id INTEGER NOT NULL,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  space_id INTEGER,
  topic_id INTEGER,
  creator_id INTEGER NOT NULL,
  decision_type TEXT NOT NULL DEFAULT 'STANDING' CHECK(decision_type IN ('STANDING','ONE_TIME')),
  effective_at TEXT,
  finalized_at TEXT,
  status TEXT NOT NULL DEFAULT 'PROPOSED',
  ever_activated INTEGER NOT NULL DEFAULT 0,
  endorsement_threshold INTEGER NOT NULL DEFAULT 0,
  voting_started_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY(organization_id) REFERENCES organizations(id) ON DELETE CASCADE,
  FOREIGN KEY(space_id) REFERENCES spaces(id) ON DELETE SET NULL,
  FOREIGN KEY(topic_id) REFERENCES topics(id) ON DELETE SET NULL,
  FOREIGN KEY(creator_id) REFERENCES users(id)
);
CREATE INDEX idx_decisions_org_status ON decisions(organization_id, status);

CREATE TABLE endorsements (
  decision_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY(decision_id, user_id),
  FOREIGN KEY(decision_id) REFERENCES decisions(id) ON DELETE CASCADE,
  FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE direct_votes (
  decision_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  position TEXT NOT NULL CHECK(position IN ('SUPPORT','OPPOSE')),
  reason TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL,
  PRIMARY KEY(decision_id, user_id),
  FOREIGN KEY(decision_id) REFERENCES decisions(id) ON DELETE CASCADE,
  FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE delegations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  organization_id INTEGER NOT NULL,
  from_user_id INTEGER NOT NULL,
  to_user_id INTEGER NOT NULL,
  scope_type TEXT NOT NULL CHECK(scope_type IN ('ORG','SPACE','TOPIC','SPACE_TOPIC')),
  space_id INTEGER,
  topic_id INTEGER,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  revoked_at TEXT,
  FOREIGN KEY(organization_id) REFERENCES organizations(id) ON DELETE CASCADE,
  FOREIGN KEY(from_user_id) REFERENCES users(id),
  FOREIGN KEY(to_user_id) REFERENCES users(id),
  FOREIGN KEY(space_id) REFERENCES spaces(id) ON DELETE CASCADE,
  FOREIGN KEY(topic_id) REFERENCES topics(id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX idx_active_delegation_scope
ON delegations(organization_id, from_user_id, scope_type, COALESCE(space_id, -1), COALESCE(topic_id, -1))
WHERE active = 1;

CREATE TABLE decision_snapshots (
  decision_id INTEGER PRIMARY KEY,
  captured_at TEXT NOT NULL,
  tally_json TEXT NOT NULL,
  FOREIGN KEY(decision_id) REFERENCES decisions(id) ON DELETE CASCADE
);

CREATE TABLE activity (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  organization_id INTEGER,
  created_at TEXT NOT NULL,
  actor_id INTEGER,
  decision_id INTEGER,
  kind TEXT NOT NULL,
  payload TEXT NOT NULL DEFAULT '{}',
  FOREIGN KEY(organization_id) REFERENCES organizations(id) ON DELETE CASCADE,
  FOREIGN KEY(actor_id) REFERENCES users(id),
  FOREIGN KEY(decision_id) REFERENCES decisions(id) ON DELETE CASCADE
);
CREATE INDEX idx_activity_org_id ON activity(organization_id, id DESC);

CREATE TABLE decision_delegations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  decision_id INTEGER NOT NULL,
  from_user_id INTEGER NOT NULL,
  to_user_id INTEGER NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  revoked_at TEXT,
  FOREIGN KEY(decision_id) REFERENCES decisions(id) ON DELETE CASCADE,
  FOREIGN KEY(from_user_id) REFERENCES users(id),
  FOREIGN KEY(to_user_id) REFERENCES users(id)
);

CREATE UNIQUE INDEX idx_active_decision_delegation
ON decision_delegations(decision_id, from_user_id)
WHERE active = 1;

CREATE INDEX idx_decision_delegations_decision
ON decision_delegations(decision_id, active);

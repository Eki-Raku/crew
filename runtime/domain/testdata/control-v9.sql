-- Frozen control database schema from the v9 writer.

PRAGMA application_id=1129469745;

CREATE TABLE settings (
    singleton INTEGER PRIMARY KEY CHECK(singleton = 1),
    quota_policy TEXT NOT NULL CHECK(quota_policy IN ('wait', 'find_employee')),
    allow_upload INTEGER NOT NULL CHECK(allow_upload IN (0, 1))
);
INSERT INTO settings VALUES (1, 'wait', 0);

CREATE TABLE channels (
    id TEXT PRIMARY KEY NOT NULL,
    app_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    credential_ref TEXT NOT NULL,
    enabled INTEGER NOT NULL,
    auth_method TEXT,
    models TEXT NOT NULL,
    verified_at TEXT NOT NULL
);
CREATE TABLE projects (
    id TEXT PRIMARY KEY NOT NULL,
    kind TEXT NOT NULL,
    name TEXT NOT NULL,
    work_mode TEXT NOT NULL,
    roots TEXT NOT NULL,
    material_root TEXT UNIQUE NOT NULL,
    confirmation TEXT NOT NULL
);
CREATE UNIQUE INDEX one_daily ON projects(kind) WHERE kind = 'daily';
CREATE TABLE positions (
    id TEXT PRIMARY KEY NOT NULL,
    project_id TEXT REFERENCES projects,
    parent_id TEXT REFERENCES positions DEFERRABLE INITIALLY DEFERRED,
    level TEXT NOT NULL,
    name TEXT NOT NULL
);
CREATE UNIQUE INDEX one_controller_position ON positions(level) WHERE level = 'controller';
CREATE TABLE employees (
    id TEXT PRIMARY KEY NOT NULL,
    name TEXT NOT NULL,
    position_id TEXT NOT NULL REFERENCES positions,
    channel_id TEXT NOT NULL REFERENCES channels,
    config TEXT NOT NULL,
    hiring_source TEXT NOT NULL,
    archived INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE receipts (
    request_id TEXT PRIMARY KEY NOT NULL,
    digest BLOB NOT NULL,
    response BLOB NOT NULL
);
CREATE TABLE events (
    project_id TEXT NOT NULL REFERENCES projects,
    seq INTEGER NOT NULL CHECK(seq > 0),
    event_id TEXT NOT NULL,
    body TEXT NOT NULL,
    PRIMARY KEY (project_id, seq),
    UNIQUE (project_id, event_id)
);

-- End of version 1 schema.

CREATE TABLE session_owners (
    session_id TEXT PRIMARY KEY NOT NULL,
    project_id TEXT NOT NULL REFERENCES projects,
    execution_id TEXT UNIQUE NOT NULL,
    employee_id TEXT NOT NULL REFERENCES employees,
    runner_id TEXT NOT NULL,
    harness TEXT NOT NULL,
    provider_scope TEXT NOT NULL,
    native_id TEXT NOT NULL,
    upstream_ref TEXT NOT NULL,
    owner TEXT NOT NULL CHECK(owner IN ('automation','human','reconciling')),
    epoch INTEGER NOT NULL CHECK(epoch > 0),
    pending_command TEXT,
    UNIQUE(runner_id,harness,provider_scope,native_id)
);
CREATE TABLE owner_commands (
    request_id TEXT PRIMARY KEY NOT NULL,
    project_id TEXT NOT NULL, execution_id TEXT NOT NULL, session_id TEXT NOT NULL,
    received_epoch INTEGER NOT NULL, operation TEXT NOT NULL
);
CREATE TABLE observations (
    project_id TEXT NOT NULL REFERENCES projects,
    execution_id TEXT NOT NULL,
    body TEXT NOT NULL,
    PRIMARY KEY(project_id,execution_id)
);

CREATE TABLE project_materials (
  project_id TEXT NOT NULL REFERENCES projects, kind TEXT NOT NULL, id TEXT NOT NULL, revision INTEGER NOT NULL,
  digest TEXT NOT NULL, area TEXT NOT NULL CHECK(area IN ('shared','local')), PRIMARY KEY(project_id,kind,id,revision)
);
CREATE TABLE work_heads (
  project_id TEXT NOT NULL REFERENCES projects, kind TEXT NOT NULL, id TEXT NOT NULL, revision INTEGER NOT NULL,
  PRIMARY KEY(project_id,kind,id)
);
CREATE TABLE tasks (
  project_id TEXT NOT NULL REFERENCES projects, id TEXT NOT NULL, goal_id TEXT NOT NULL, employee_id TEXT NOT NULL REFERENCES employees,
  body TEXT NOT NULL, PRIMARY KEY(project_id,id)
);
CREATE TABLE executions (
  id TEXT PRIMARY KEY NOT NULL, project_id TEXT NOT NULL, task_id TEXT NOT NULL, step_id TEXT NOT NULL, step_revision INTEGER NOT NULL,
  employee_id TEXT NOT NULL REFERENCES employees, attempt INTEGER NOT NULL, state TEXT NOT NULL, claimed_by TEXT, launch_attempted INTEGER NOT NULL DEFAULT 0,
  effective_revision INTEGER NOT NULL, intent TEXT NOT NULL, body TEXT NOT NULL,
  FOREIGN KEY(project_id,task_id) REFERENCES tasks(project_id,id),
  UNIQUE(project_id,task_id,step_id,step_revision,attempt)
);
CREATE UNIQUE INDEX employee_active_work ON executions(employee_id) WHERE state NOT IN ('exited','failed','stopped');
CREATE UNIQUE INDEX step_active_work ON executions(project_id,task_id,step_id,step_revision) WHERE state NOT IN ('exited','failed','stopped');
CREATE TABLE artifacts (
  project_id TEXT NOT NULL, execution_id TEXT NOT NULL REFERENCES executions(id), artifact_id TEXT NOT NULL, locator TEXT NOT NULL, version TEXT NOT NULL,
  PRIMARY KEY(project_id,execution_id,artifact_id)
);
CREATE TABLE run_updates (
  execution_id TEXT NOT NULL REFERENCES executions(id), kind TEXT NOT NULL, field TEXT NOT NULL, revision INTEGER NOT NULL, body TEXT NOT NULL, seq INTEGER NOT NULL,
  PRIMARY KEY(execution_id,kind,field,revision)
);
CREATE TABLE config_history (
  employee_id TEXT NOT NULL REFERENCES employees, revision INTEGER NOT NULL, body TEXT NOT NULL, PRIMARY KEY(employee_id,revision)
);
INSERT INTO config_history SELECT id,json_extract(config,'$.revision'),config FROM employees;
CREATE TABLE work_conflicts (
  request_id TEXT NOT NULL, digest BLOB NOT NULL, op TEXT NOT NULL, code TEXT NOT NULL, detail TEXT NOT NULL,
  PRIMARY KEY(request_id,digest)
);
CREATE TABLE update_attempts (
 execution_id TEXT NOT NULL REFERENCES executions(id), kind TEXT NOT NULL, field TEXT NOT NULL, revision INTEGER NOT NULL,
 PRIMARY KEY(execution_id,kind,field,revision)
);

CREATE TABLE channel_bindings (channel_id TEXT NOT NULL REFERENCES channels(id), revision INTEGER NOT NULL CHECK(revision>0), body TEXT NOT NULL, PRIMARY KEY(channel_id,revision));

CREATE TABLE IF NOT EXISTS quota_samples(project_id TEXT NOT NULL,event_id TEXT NOT NULL,channel_id TEXT NOT NULL,revision INTEGER NOT NULL,pool TEXT NOT NULL,sampled TEXT NOT NULL,status TEXT NOT NULL,PRIMARY KEY(project_id,event_id));
	CREATE INDEX IF NOT EXISTS quota_binding ON quota_samples(channel_id,revision,sampled);
	CREATE INDEX IF NOT EXISTS quota_pool ON quota_samples(pool,sampled);
	CREATE TABLE IF NOT EXISTS quota_exits(execution_id TEXT PRIMARY KEY REFERENCES executions(id),exit_time TEXT NOT NULL,successor TEXT UNIQUE REFERENCES executions(id));

ALTER TABLE executions ADD COLUMN duty_prompt_mode TEXT NOT NULL DEFAULT 'unknown'
			CHECK(duty_prompt_mode IN ('unknown','at_launch','live'));

CREATE TABLE IF NOT EXISTS material_git_pending(project_id TEXT PRIMARY KEY REFERENCES projects(id));
		INSERT OR IGNORE INTO material_git_pending SELECT DISTINCT project_id FROM project_materials
		WHERE area='shared' AND (SELECT allow_upload FROM settings WHERE singleton=1);
		CREATE TRIGGER IF NOT EXISTS material_git_published AFTER INSERT ON project_materials
		WHEN NEW.area='shared' AND (SELECT allow_upload FROM settings WHERE singleton=1)
		BEGIN INSERT OR IGNORE INTO material_git_pending VALUES(NEW.project_id); END;

DELETE FROM quota_samples WHERE channel_id IN
		(SELECT id FROM channels WHERE app_id='codex' AND kind IN ('api','relay') AND credential_ref GLOB 'codex-provider:?*');
		CREATE TABLE IF NOT EXISTS provider_quota_samples(
		channel_id TEXT NOT NULL, revision INTEGER NOT NULL, model TEXT NOT NULL,
		sampled TEXT NOT NULL, valid_until TEXT NOT NULL, status TEXT NOT NULL,
		PRIMARY KEY(channel_id,revision,model,sampled));

CREATE TABLE IF NOT EXISTS mvp_projects (
	project_id TEXT PRIMARY KEY REFERENCES projects(id), directory TEXT NOT NULL UNIQUE
);
CREATE TABLE IF NOT EXISTS mvp_tasks (
	project_id TEXT NOT NULL REFERENCES mvp_projects(project_id), id TEXT NOT NULL,
	title TEXT NOT NULL, objective TEXT NOT NULL, acceptance TEXT NOT NULL,
	PRIMARY KEY(project_id,id)
);
CREATE TABLE IF NOT EXISTS mvp_reviews (
	project_id TEXT NOT NULL, task_id TEXT NOT NULL, execution_id TEXT PRIMARY KEY REFERENCES executions(id),
	outcome TEXT NOT NULL CHECK(outcome IN ('accepted','returned')), note TEXT NOT NULL,
	FOREIGN KEY(project_id,task_id) REFERENCES mvp_tasks(project_id,id)
);

CREATE TABLE IF NOT EXISTS mvp_cases (
	project_id TEXT NOT NULL REFERENCES mvp_projects(project_id), id TEXT NOT NULL,
	title TEXT NOT NULL, manager_id TEXT NOT NULL REFERENCES employees(id),
	roster TEXT NOT NULL, brief TEXT NOT NULL, plan TEXT,
	PRIMARY KEY(project_id,id)
);
CREATE TABLE IF NOT EXISTS mvp_case_turns (
	project_id TEXT NOT NULL, case_id TEXT NOT NULL, task_id TEXT NOT NULL,
	execution_id TEXT NOT NULL UNIQUE REFERENCES executions(id), user_text TEXT NOT NULL,
	action TEXT NOT NULL CHECK(action IN ('discuss','dispatch')), result TEXT,
	PRIMARY KEY(project_id,case_id,task_id),
	FOREIGN KEY(project_id,case_id) REFERENCES mvp_cases(project_id,id),
	FOREIGN KEY(project_id,task_id) REFERENCES mvp_tasks(project_id,id)
);
CREATE TABLE IF NOT EXISTS mvp_case_assignments (
	project_id TEXT NOT NULL, case_id TEXT NOT NULL, task_id TEXT NOT NULL, plan_version INTEGER NOT NULL,
	context_digest TEXT NOT NULL, PRIMARY KEY(project_id,task_id),
	FOREIGN KEY(project_id,case_id) REFERENCES mvp_cases(project_id,id),
	FOREIGN KEY(project_id,task_id) REFERENCES mvp_tasks(project_id,id)
);
CREATE TABLE IF NOT EXISTS mvp_claims (
	execution_id TEXT PRIMARY KEY REFERENCES executions(id), body TEXT NOT NULL
);

PRAGMA user_version=9;

INSERT INTO projects VALUES('historical','project','Journal archive','fixed','["/archive/work"]','/archive/materials','{"kind":"user","ref":"desktop"}');
INSERT INTO mvp_projects VALUES('historical','/archive/work');
INSERT INTO channels VALUES('historical:codex','codex','subscription','os-profile:codex-default',1,NULL,'null','');
INSERT INTO positions VALUES('builder','historical',NULL,'executor','Builder');
INSERT INTO employees VALUES('operator','Laptop operator','builder','historical:codex','{"revision":1,"model":"","harness":"codex","channel_id":"historical:codex"}','{"kind":"user","ref":"desktop"}',0);
INSERT INTO config_history VALUES('operator',1,'{"revision":1,"model":"","harness":"codex","channel_id":"historical:codex"}');
INSERT INTO tasks VALUES('historical','report','quarterly','operator','{"id":"report","state":"running"}');
INSERT INTO mvp_tasks VALUES('historical','report','Quarterly report','Review the ledger','["Attach report"]');
INSERT INTO executions(id,project_id,task_id,step_id,step_revision,employee_id,attempt,state,claimed_by,launch_attempted,effective_revision,intent,body) VALUES
 ('first','historical','report','work',1,'operator',1,'exited','runner',1,1,'{"ProjectID":"historical","ExecutionID":"first","EmployeeID":"operator","ChannelID":"historical:codex"}','{"id":"first","state":"exited","started_at":"2026-01-02T00:00:00Z"}'),
 ('second','historical','report','work',1,'operator',2,'failed','runner',1,1,'{"ProjectID":"historical","ExecutionID":"second","EmployeeID":"operator","ChannelID":"historical:codex"}','{"id":"second","state":"failed","started_at":null}');
INSERT INTO artifacts VALUES('historical','first','reply','materials://historical/reply','blake2a-receipt');
INSERT INTO receipts VALUES('dispatch-first',X'37ADBC','{"version":"crew.v1","kind":"response","request_id":"dispatch-first","op":"execution.dispatch","ok":true,"data":{"target_id":"first","recorded_at":"2026-01-02T00:00:00Z"}}');

INSERT INTO events
SELECT 'historical',seq,id,json_object('version','crew.v1','kind','event','project_id','historical',
 'seq',seq,'event_id',id,'event',kind,'occurred_at',at,'recorded_at','2026-01-02T00:00:02Z',
 'source',json_object('kind','runner','ref','runner'),'data',json(data))
FROM (
 SELECT 1 AS seq,'ended' AS id,'execution.state' AS kind,'2026-01-02T00:00:01Z' AS at,
 '{"execution_id":"first","state":"exited","detail":"delivered","evidence":[]}' AS data
 UNION ALL SELECT 2,'unclocked-failure','execution.state',NULL,'{"execution_id":"second","state":"failed","detail":"upstream_failed","evidence":[]}'
 UNION ALL SELECT 3,'fractional','resource.observed',NULL,'{"execution_id":"first","channel_id":"historical:codex","quota_group_id":null,"measure":"tokens","value":100,"unit":"tokens","scope":"delta","estimated":false,"sampled_at":"2026-01-02T00:00:01.0000000001Z","status":"available"}'
 UNION ALL SELECT 4,'legacy-permit','resource.observed','2026-01-02T00:00:01Z','{"execution_id":"first","channel_id":"historical:codex","quota_group_id":null,"measure":"quota","value":null,"unit":"permission","scope":"remaining","estimated":false,"sampled_at":"2026-01-02T00:00:01Z","status":"available"}'
 UNION ALL SELECT 5,'same-second','resource.observed',NULL,'{"execution_id":"first","channel_id":"historical:codex","quota_group_id":null,"measure":"tokens","value":101,"unit":"tokens","scope":"delta","estimated":false,"sampled_at":"2026-01-02T00:00:01.000Z","status":"available"}'
);
INSERT INTO quota_samples VALUES('historical','legacy-permit','historical:codex',1,'','2026-01-02T00:00:01.','available');

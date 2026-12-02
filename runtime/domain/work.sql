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

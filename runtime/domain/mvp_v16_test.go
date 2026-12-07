package domain

import (
	"context"
	"database/sql"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

func TestMVPV16MigratesOrganizationAndKeepsMachineRows(t *testing.T) {
	dir := monitorFixture(t, monitorV9Fixture)
	db := monitorDB(t, monitorDBPath(dir))
	legacy := &Store{db: db}
	if err := legacy.transaction(t.Context(), func(tx *sql.Tx) error {
		for _, ddl := range []string{monitorSQL, quotaProjectionSQL, machineQuotaDDL, mvpArchiveSchema} {
			if _, err := tx.Exec(ddl); err != nil {
				return err
			}
		}
		if err := initializeLocalUsage(tx); err != nil {
			return err
		}
		_, err := tx.Exec(`
			ALTER TABLE positions ADD COLUMN prompt TEXT NOT NULL DEFAULT '' CHECK(length(prompt)<=8000);
			ALTER TABLE positions ADD COLUMN default_group TEXT DEFAULT 'execution'
				CHECK((project_id IS NULL OR default_group IS NOT NULL) AND (default_group IS NULL OR default_group IN ('management','execution')));
			ALTER TABLE employees ADD COLUMN grp TEXT NOT NULL DEFAULT 'execution' CHECK(grp IN ('management','execution'));
			CREATE TABLE mvp_archived_positions(position_id TEXT PRIMARY KEY NOT NULL REFERENCES positions(id));
			INSERT INTO usage_scan_checkpoints VALUES('codex','file','root','path',31,42,18,'head','offset','{"tail":[1,2]}',2,0);
			INSERT INTO local_request_usage VALUES('codex','native','receipt','','rollout','2026-12-06T12:00:00Z','+08:00','fixture',13,'{"input":8,"output":5}','non_crew');
			INSERT INTO codex_run_usage_spans VALUES('historical','legacy-permit','historical:codex','native','2026-12-06T12:00:00Z','2026-12-06T12:01:00Z');
			INSERT INTO claude_usage_receipts VALUES('historical','legacy-permit','historical:codex','fixture-native','["fixture"]',NULL,NULL);
			INSERT INTO quota_collector_settings VALUES(1,17);
			INSERT INTO channel_collector_settings VALUES('historical:codex',0,'user');
			INSERT INTO channel_sample_state VALUES('historical','historical:codex','web','scope',
				'2026-12-06T12:00:00Z','2026-12-06T12:00:00Z',NULL,NULL,'legacy-permit',NULL,'binding',NULL,NULL);
			INSERT INTO machine_quota_samples VALUES(7,'machine-fixture','codex','{"remaining_fraction":0.5}');
			INSERT INTO machine_quota_hourly VALUES('machine-fixture');
			INSERT INTO machine_channel_sample_state VALUES('codex','web','scope','2026-12-06T12:00:00Z',
				'2026-12-06T12:00:00Z',NULL,NULL,'machine-fixture',NULL,'binding',NULL,NULL);
			INSERT INTO machine_collector_settings VALUES('codex',0,'user');
			INSERT INTO receipts VALUES('mvp:reset-case',X'11',CAST('{"ok":true,"data":{"case_id":"old"}}' AS BLOB));
			INSERT INTO receipts VALUES('mvp:kept-channel',X'22',CAST('{"ok":true,"data":{"channel_id":"codex"}}' AS BLOB));
			INSERT INTO mvp_cases SELECT project_id,'old-case','旧任务书',employee_id,'[]','{}',NULL FROM tasks LIMIT 1;
			PRAGMA user_version=15;
		`)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	monitorIntegrity(t, db, 15)
	preserve := []string{"settings", "channels", "channel_bindings", "projects", "mvp_projects", "mvp_archived_projects",
		"events", "quota_samples", "provider_quota_samples", "quota_display_hourly", "quota_display_retention",
		"channel_sample_state", "channel_collector_settings", "quota_collector_settings", "usage_scan_checkpoints",
		"local_request_usage", "codex_run_usage_spans", "claude_usage_receipts", "machine_quota_samples",
		"machine_quota_hourly", "machine_channel_sample_state", "machine_collector_settings"}
	before := map[string][][]any{}
	for _, table := range preserve {
		before[table] = monitorRows(t, db, "SELECT * FROM "+sqliteIdentifier(table)+" ORDER BY rowid")
	}
	channelReceipt := monitorRows(t, db, "SELECT * FROM receipts WHERE request_id='mvp:kept-channel'")
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	s := monitorOpen(t, dir)
	monitorIntegrity(t, s.db, schemaVersion)
	for _, table := range preserve {
		got := monitorRows(t, s.db, "SELECT * FROM "+sqliteIdentifier(table)+" ORDER BY rowid")
		if !reflect.DeepEqual(before[table], got) {
			t.Errorf("migration changed data in %s", table)
		}
	}
	for _, table := range []string{"employees", "mvp_cases", "mvp_case_turns", "mvp_case_assignments", "mvp_tasks",
		"executions", "tasks", "artifacts", "session_owners", "observations", "quota_exits", "config_history"} {
		if n := monitorScalar[int](t, s.db, "SELECT count(*) FROM "+sqliteIdentifier(table)); n != 0 {
			t.Errorf("%s has %d old rows", table, n)
		}
	}
	if got := monitorScalar[int](t, s.db, "SELECT count(*) FROM receipts WHERE request_id='mvp:reset-case'"); got != 0 {
		t.Fatal("old case receipt survived")
	}
	if got := monitorRows(t, s.db, "SELECT * FROM receipts WHERE request_id='mvp:kept-channel'"); !reflect.DeepEqual(got, channelReceipt) {
		t.Fatal("channel receipt changed")
	}
	if n := monitorScalar[int](t, s.db, "SELECT count(*) FROM positions WHERE level='global'"); n != 7 {
		t.Fatalf("seed positions = %d", n)
	}
	f := &mvpOrgTest{t: t, store: s}
	project := f.project("historical", false)
	if len(project["tasks"].([]mvpTask)) != 0 || len(project["cases"].([]object)) != 0 {
		t.Fatalf("reset task records leaked: %v", project)
	}
}

func (f *mvpOrgTest) requireProblem(op, id string, data object, code string) {
	f.t.Helper()
	reply, err := f.store.CallMVP(f.t.Context(), MVPRequest{Op: op, ID: id, Data: asJSON(f.t, data)}, f.resolve)
	if err != nil || reply.OK || reply.Error == nil || reply.Error.Code != code || reply.Error.Message == "" {
		f.t.Fatalf("%s: got %s (%v), want %s", op, asJSON(f.t, reply), err, code)
	}
}

func TestMVPV16SeedAndOrganizationMatrix(t *testing.T) {
	root := t.TempDir()
	f := newMVPOrgTest(t, root)
	workspace := func() object { return f.call("workspace.read", "", object{}, nil).(object) }
	seed := workspace()
	if got := seed["onboarding"]; !reflect.DeepEqual(got, object{"channels_enabled": 0, "employees": 0, "teams_with_members": 0}) {
		t.Fatalf("fresh onboarding: %v", got)
	}
	positions := seed["positions"].([]object)
	if len(positions) != 7 || len(seed["teams"].([]object)) != 1 {
		t.Fatalf("seed structure: %s", asJSON(t, seed))
	}
	for i, name := range []string{"产品负责人", "项目经理（Scrum Master）", "架构师", "前端开发", "后端开发", "测试工程师", "运维工程师（DevOps）"} {
		group := executionGroup
		if i < 2 {
			group = managementGroup
		}
		p := positions[i]
		if p["name"] != name || p["group"] != group || strings.Count(p["prompt"].(string), "。") != 3 {
			t.Fatalf("wrong seed position: %v", p)
		}
	}
	if err := f.store.transaction(t.Context(), seedMVPOrganization); err != nil {
		t.Fatal(err)
	}
	f = newMVPOrgTest(t, root)
	if !reflect.DeepEqual(seed, workspace()) {
		t.Fatal("seed changed after replay or reopen")
	}
	f.requireProblem("position.create", "missing-group", object{"name": "财务"}, "invalid_request")
	for _, invalid := range []any{nil, "", "coordination", 1, " management"} {
		f.requireProblem("position.create", "invalid-group", object{"name": "财务", "group": invalid}, "invalid_request")
	}
	f.requireProblem("position.create", "bad-project", object{"name": "财务", "group": "execution", "project_id": "old"}, "invalid_request")
	f.requireProblem("position.create", "long-prompt", object{"name": "财务", "group": "execution", "prompt": strings.Repeat("界", 8001)}, "invalid_request")
	create := object{"name": " 财务 ", "group": "execution", "prompt": " " + strings.Repeat("界", 8000) + " "}
	position := f.id("position.create", "position", "position_id", create)
	if again := f.id("position.create", "position", "position_id", create); again != position {
		t.Fatal(again)
	}
	f.requireProblem("team.create", "position", object{"name": "同一请求号"}, "conflict")
	if sameName := f.id("position.create", "duplicate", "position_id", create); sameName == position {
		t.Fatal("same-name positions were merged")
	}
	f.requireProblem("position.update", "bad-update", object{"position_id": position, "name": nil}, "invalid_request")
	f.call("position.update", "clear", object{"position_id": position, "prompt": ""}, nil)

	employee := object{"name": "小林", "channel_id": "codex", "position_id": position}
	f.requireProblem("employee.save", "unbound-channel", employee, "not_found")
	fixtureGlobalChannels(t, f.store)
	f.requireProblem("employee.save", "group-override", object{"name": "小林", "channel_id": "codex", "position_id": position, "group": "management"}, "invalid_request")
	f.requireProblem("employee.save", "missing-position", object{"name": "小林", "channel_id": "codex"}, "invalid_request")
	first := f.id("employee.save", "hire", "employee_id", employee)
	second := f.id("employee.save", "hire-again", "employee_id", employee)
	if second == first {
		t.Fatal("employees were merged")
	}
	f.requireProblem("position.archive", "position-in-use", object{"position_id": position, "archived": true}, "conflict")

	role := object{"position_id": position}
	invalidRoles := []object{role, role}
	f.requireProblem("team.create", "duplicate-role", object{"name": "财务团队", "roles": invalidRoles}, "invalid_request")
	f.requireProblem("team.create", "override-role", object{"name": "财务团队", "roles": []object{{"position_id": position, "group": "management"}}}, "invalid_request")
	team := f.id("team.create", "team", "team_id", object{"name": " 财务团队 ", "description": "按月结算。", "roles": []object{role}})
	f.requireProblem("team.create", "repeat-name", object{"name": "财务团队"}, "conflict")
	f.requireProblem("team.update", "invalid-role", object{"team_id": team, "description": "不得写入", "roles": []object{{"position_id": "missing"}}}, "not_found")
	f.requireProblem("team.member.set", "override-member", object{"team_id": team, "employee_id": first, "group": "management"}, "invalid_request")
	f.requireProblem("team.member.set", "missing-member", object{"team_id": team, "employee_id": "missing"}, "not_found")
	member := object{"team_id": team, "employee_id": first}
	for range 2 {
		f.call("team.member.set", "member", member, nil)
	}
	f.call("team.member.set", "member-repeat-different-id", member, nil)
	if got := workspace()["onboarding"]; !reflect.DeepEqual(got, object{"channels_enabled": 2, "employees": 2, "teams_with_members": 1}) {
		t.Fatalf("staffed onboarding: %v", got)
	}
	f.requireProblem("team.member.remove", "member", member, "conflict")
	f.call("team.member.remove", "remove", member, nil)
	f.call("team.member.remove", "remove-again", member, nil)
	f.call("team.update", "replace-roles", object{"team_id": team, "roles": []object{}}, nil)
	f.call("team.archive", "archive-team", object{"team_id": team, "archived": true}, nil)
	f.requireProblem("team.member.set", "archived-team", member, "conflict")
	f.id("team.create", "reused-team-name", "team_id", object{"name": "财务团队"})
	f.requireProblem("team.archive", "restore-colliding-team", object{"team_id": team, "archived": false}, "conflict")

	employee["enabled"] = false
	for i, id := range []string{first, second} {
		employee["employee_id"] = id
		f.call("employee.save", []string{"disable-first", "disable-second"}[i], employee, nil)
	}
	f.call("position.archive", "archive-position", object{"position_id": position, "archived": true}, nil)
	f.requireProblem("employee.save", "archived-position", employee, "conflict")
	f.id("position.create", "reused-position-name", "position_id", object{"name": "财务", "group": "management"})
	f.call("position.archive", "restore-colliding-position", object{"position_id": position, "archived": false}, nil)
}

func TestMVPV16CaseBindingsGuardsAndOverview(t *testing.T) {
	f := newMVPOrgTest(t, t.TempDir())
	fixtureGlobalChannels(t, f.store)
	project := f.id("project.create", "project", "project_id", object{"name": "测试项目", "directory": t.TempDir()})
	managerPosition, workerPosition := "mvp-position-agile-scrum", "mvp-position-agile-backend"
	hire := func(key, role string) string {
		return f.id("employee.save", key, "employee_id", object{"name": key, "position_id": role, "channel_id": "codex", "instructions": "只使用临时夹具"})
	}
	manager, worker, outsider := hire("manager", managerPosition), hire("worker", workerPosition), hire("outsider", workerPosition)
	team := "mvp-team-agile"
	for _, e := range []string{manager, worker} {
		f.call("team.member.set", e+"-member", object{"team_id": team, "employee_id": e}, nil)
	}
	teamArgs := object{"project_id": project, "title": "团队任务", "team_id": team, "manager_id": manager,
		"brief": object{"name": "brief.md", "markdown": "# 任务书"}}
	candidate := func(args object, key string, value any) object {
		copy := object{}
		for k, v := range args {
			copy[k] = v
		}
		copy[key] = value
		return copy
	}
	for _, sample := range []object{
		candidate(teamArgs, "manager_id", worker), candidate(teamArgs, "manager_id", outsider),
		candidate(teamArgs, "employee_ids", []string{manager}), candidate(teamArgs, "employee_ids", []string{outsider}),
		candidate(teamArgs, "employee_ids", []string{worker, worker}), candidate(teamArgs, "employee_id", worker),
	} {
		f.requireProblem("case.create", "bad-team-case", sample, "invalid_request")
	}
	teamCase := f.id("case.create", "team-case", "case_id", teamArgs)
	roster := object{"project_id": project, "case_id": teamCase, "employee_ids": []string{worker}}
	f.requireProblem("case.roster", "bad-roster", candidate(roster, "employee_ids", []string{outsider}), "invalid_request")
	f.call("case.roster", "roster", roster, nil)
	archive := object{"team_id": team, "archived": true}
	f.requireProblem("team.archive", "open-case", archive, "conflict")
	for _, target := range []string{manager, worker} {
		f.requireProblem("team.member.remove", "open-case-member", object{"team_id": team, "employee_id": target}, "conflict")
	}
	f.requireProblem("position.update", "fixed-group", object{"position_id": workerPosition, "group": "management"}, "invalid_request")
	f.requireProblem("position.update", "fixed-group-same", object{"position_id": workerPosition, "group": "execution", "prompt": "x"}, "invalid_request")
	f.requireProblem("employee.save", "change-group", object{"employee_id": worker, "position_id": managerPosition, "name": "worker", "channel_id": "codex"}, "conflict")

	soloArgs := object{"project_id": project, "title": "单人任务", "employee_id": worker,
		"brief": object{"name": "brief.md", "markdown": "# 单人任务书"}}
	for _, k := range []string{"employee_ids", "manager_id"} {
		f.requireProblem("case.create", "bad-solo-case", candidate(soloArgs, k, []string{}), "invalid_request")
	}
	solo := f.id("case.create", "solo-case", "case_id", soloArgs)
	f.requireProblem("case.roster", "solo-roster", candidate(roster, "case_id", solo), "invalid_request")
	plainArgs := object{"project_id": project, "title": "旧入口任务", "objective": "整理", "acceptance": []string{"有结果"}}
	f.requireProblem("task.create", "unbound-plain", plainArgs, "invalid_request")
	plain := f.id("task.create", "plain-task", "task_id", candidate(plainArgs, "employee_id", worker))
	f.requireProblem("task.dispatch", "wrong-worker", object{"project_id": project, "task_id": plain, "employee_id": outsider}, "invalid_request")

	program := filepath.Join(t.TempDir(), "unused-fixture")
	if err := os.WriteFile(program, nil, 0700); err != nil {
		t.Fatal(err)
	}
	f.resolve = func(string) (string, error) { return program, nil }
	run := f.id("case.message", "solo-message", "execution_id", object{"project_id": project, "case_id": solo, "action": "dispatch"})
	intent, err := f.store.ExecutionIntent(t.Context(), project, run)
	if err != nil || intent.EmployeeID != worker || !strings.Contains(intent.Instructions, "只分配给你自己") {
		t.Fatalf("solo conversation: %+v (%v)", intent, err)
	}
	if err := f.store.FailMVPBeforeStage(t.Context(), project, run); err != nil {
		t.Fatal(err)
	}

	// A persisted plan is revalidated before any reservation. Exercise wrong
	// bindings and then use the same actual review/execution rows as project.read.
	fixture := &taskEventFixture{t: t, store: f.store, ctx: context.Background(), project: project, employee: worker}
	setPlan := func(caseID, employee, taskID string) {
		plan := mvpCasePlan{Version: 1, Assignments: []mvpCaseAssignment{{Employee: employee, Task: taskID, ContextDigest: "fixture-digest"}}}
		fixture.exec("UPDATE mvp_cases SET plan=? WHERE id=?", asJSON(t, plan), caseID)
	}
	for _, cases := range []string{teamCase, solo} {
		setPlan(cases, outsider, "invalid-task")
		f.requireProblem("case.dispatch", "invalid-plan", object{"project_id": project, "case_id": cases, "version": 1}, "invalid_request")
	}
	teamChild := "mvp-case-task-" + hash([]byte(teamCase+"/"+worker))
	soloChild := "mvp-case-task-" + hash([]byte(solo+"/"+worker))
	setPlan(teamCase, worker, teamChild)
	setPlan(solo, worker, soloChild)
	fixture.execution(teamChild, "team-finished", "exited", 1)
	fixture.execution(soloChild, "solo-delivery", "exited", 1)
	for id, child := range map[string]string{teamCase: teamChild, solo: soloChild} {
		fixture.exec("INSERT INTO mvp_case_assignments VALUES(?,?,?,?,?)", project, id, child, 1, "fixture-digest")
	}
	fixture.exec("INSERT INTO mvp_reviews VALUES(?,?,?,?,?)", project, teamChild, "team-finished", "accepted", "通过")
	fixture.exec("INSERT INTO session_owners VALUES(?,?,?,?,?,?,?,?,?,?,?,NULL)", "review-session", project, "solo-delivery",
		worker, "fixture-runner", "codex", "fixture", "fixture-native", "fixture", "automation", 1)
	fixture.exec("INSERT INTO artifacts VALUES(?,?,?,?,?)", project, "solo-delivery", "reply", "fixture", "v1")
	body := task{ID: soloChild, State: "awaiting_acceptance", Steps: []step{{ID: "work", State: "succeeded"}}}
	fixture.exec("UPDATE tasks SET body=? WHERE project_id=? AND id=?", asJSON(t, body), project, soloChild)
	delivery := f.call("case.dispatch", "solo-plan", object{"project_id": project, "case_id": solo, "version": 1}, nil).(object)
	if got := delivery["assignments"].([]MVPAssignmentReceipt); len(got) != 1 || got[0].Employee != worker || got[0].Run != "solo-delivery" {
		t.Fatal(got)
	}
	f.call("team.member.remove", "finished-member", object{"team_id": team, "employee_id": worker}, nil)
	f.call("team.archive", "finished-team", archive, nil)

	view := f.project(project, false)
	for _, item := range view["cases"].([]object) {
		if item["id"] == teamCase && (item["team_id"] != team || item["team_name"] != "敏捷软件开发团队" || item["binding"] != (mvpBinding{Kind: "team", Team: team})) {
			t.Fatal(item)
		}
		if item["id"] == solo && item["binding"] != mvpEmployeeBinding(worker) {
			t.Fatal(item)
		}
	}
	for _, item := range view["tasks"].([]mvpTask) {
		if item.ID == teamChild && item.Binding != (mvpBinding{Kind: "team", Team: team, Case: teamCase}) ||
			(item.ID == soloChild || item.ID == plain) && item.Binding != mvpEmployeeBinding(worker) {
			t.Fatal(item)
		}
	}
	overview := f.call("master.overview.read", "", object{}, nil).(object)
	overviewTeam := overview["teams"].([]*mvpOverviewTeam)[0]
	if overviewTeam.ID != team || !overviewTeam.Archived || overviewTeam.Management != (mvpTeamGroupCounts{1, 1}) ||
		overviewTeam.Execution != (mvpTeamGroupCounts{}) || len(overviewTeam.Unfilled) != 6 ||
		overviewTeam.Tasks != (mvpTaskCounts{Total: 1, Done: 1}) || len(overviewTeam.Projects) != 1 {
		t.Fatalf("team overview: %s", asJSON(t, overviewTeam))
	}
	if overview["solo"].(object)["tasks"] != (mvpTaskCounts{Total: 2, Active: 1, WaitingReview: 1}) ||
		overview["projects"].([]mvpOverviewProject)[0].Tasks != (mvpTaskCounts{Total: 3, Active: 1, WaitingReview: 1, Done: 1}) {
		t.Fatalf("overview counts: %s", asJSON(t, overview))
	}
	f.requireProblem("master.overview.read", "", object{"team_id": team}, "invalid_request")
	overview["generated_at"] = "2026-12-06T12:00:00Z"
	assertMVPMonitorGolden(t, "master-overview.response.json", MVPReply{OK: true, Data: overview})
}

func TestMVPV16OverviewIgnoresUnknownState(t *testing.T) {
	for _, state := range []string{"unknown", "", "unrecognized"} {
		counts := mvpTaskCounts{}
		counts.add(mvpTaskWorkState(state))
		if counts != (mvpTaskCounts{}) {
			t.Fatalf("counted unknown state %q: %+v", state, counts)
		}
	}
}

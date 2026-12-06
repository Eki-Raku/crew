package domain

import (
	"bytes"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestEmployeeGroupMigrationFromV14Copy(t *testing.T) {
	source := t.TempDir()
	f := newMVPOrgTest(t, source)
	project := f.id("project.create", "project", "project_id", object{"name": "团队", "directory": t.TempDir()})
	lead := f.id("position.create", "lead", "position_id", object{"project_id": project, "name": "审查"})
	member := f.id("position.create", "member", "position_id", object{"project_id": project, "name": "项目经理"})
	leadID := f.id("employee.save", "hire-lead", "employee_id", object{
		"project_id": project, "position_id": lead, "group": "execution", "name": "小林", "channel_id": "codex", "instructions": "保留专属说明",
	})
	memberID := f.id("employee.save", "hire-member", "employee_id", object{
		"project_id": project, "position_id": member, "group": "management", "name": "小陈", "channel_id": "codex", "enabled": false,
	})
	f.call("position.archive", "archive", object{"project_id": project, "position_id": member, "archived": true}, nil)
	// Reconstruct the v14 organization columns before copying the fixture.
	if _, err := f.store.db.Exec(`ALTER TABLE employees DROP COLUMN grp;
		ALTER TABLE positions DROP COLUMN prompt;
		ALTER TABLE positions DROP COLUMN default_group;
		ALTER TABLE positions ADD COLUMN dimension TEXT
			CHECK(dimension IS NULL OR (project_id IS NOT NULL AND dimension IN ('coordination','execution')));
		INSERT INTO positions(id,project_id,parent_id,level,name,dimension)
			VALUES('workspace-controller',NULL,NULL,'controller','工作区总控',NULL);
		UPDATE positions SET dimension='execution' WHERE project_id IS NOT NULL;
		PRAGMA user_version=14;`); err != nil {
		t.Fatal(err)
	}
	if _, err := f.store.db.Exec("UPDATE positions SET dimension='coordination' WHERE id=?", lead); err != nil {
		t.Fatal(err)
	}
	monitorIntegrity(t, f.store.db, 14)
	before := monitorTableState(t, f.store.db)
	if err := f.store.Close(); err != nil {
		t.Fatal(err)
	}
	body := monitorBytes(t, monitorDBPath(source))
	target := t.TempDir()
	path := monitorDBPath(target)
	if err := privateDir(filepath.Dir(path)); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, body, 0600); err != nil {
		t.Fatal(err)
	}
	migrated := newMVPOrgTest(t, target)
	db := migrated.store.db
	monitorIntegrity(t, db, 15)
	if !sameJSON(before, monitorTableState(t, db)) ||
		!bytes.Equal(body, monitorBytes(t, monitorDBPath(source))) {
		t.Fatal("migration altered existing fields or the source fixture")
	}
	if monitorScalar[int](t, db, "SELECT count(*) FROM pragma_table_info('positions') WHERE name='dimension'") != 0 ||
		!monitorScalar[bool](t, db, "SELECT default_group IS NULL FROM positions WHERE id='workspace-controller'") {
		t.Fatal("obsolete column or a team group on the workspace controller")
	}
	check := func(f *mvpOrgTest) {
		t.Helper()
		view := f.project(project, true)
		positions, employees := view["positions"].([]object), view["employees"].([]object)
		if positions[0]["id"] != lead || positions[0]["default_group"] != "management" || positions[0]["prompt"] != "" ||
			positions[1]["id"] != member || positions[1]["default_group"] != "execution" || positions[1]["archived"] != true ||
			employees[0]["id"] != leadID || employees[0]["group"] != "management" || employees[0]["instructions"] != "保留专属说明" ||
			employees[1]["id"] != memberID || employees[1]["group"] != "execution" || employees[1]["enabled"] != false {
			t.Fatalf("migrated view: %v", view)
		}
	}
	check(migrated)
	for _, statement := range []string{
		"UPDATE positions SET default_group=NULL WHERE project_id IS NOT NULL",
		"UPDATE positions SET default_group='unknown' WHERE project_id IS NOT NULL",
		"UPDATE employees SET grp=NULL",
		"UPDATE employees SET grp='unknown'",
	} {
		if _, err := db.Exec(statement); err == nil {
			t.Fatalf("storage accepted %q", statement)
		}
	}
	if err := migrated.store.transaction(t.Context(), migrateEmployeeGroups); err != nil {
		t.Fatal(err)
	}
	check(newMVPOrgTest(t, target))
}

func TestMVPManagerDispatchUsesExplicitEmployeeAndPositionPrompt(t *testing.T) {
	f := newMVPOrgTest(t, t.TempDir())
	project := f.id("project.create", "project", "project_id", object{"name": "团队", "directory": t.TempDir()})
	position := f.id("position.create", "position", "position_id", object{"project_id": project, "name": "审查", "prompt": "核对范围"})
	manager := f.id("employee.save", "manager", "employee_id", object{
		"project_id": project, "position_id": position, "group": "execution", "name": "小林", "channel_id": "codex", "instructions": "先澄清任务",
	})
	member := f.id("employee.save", "member", "employee_id", object{
		"project_id": project, "position_id": position, "group": "management", "name": "小陈", "channel_id": "codex",
	})
	caseID := f.id("case.create", "case", "case_id", object{
		"project_id": project, "title": "测试任务书", "manager_id": manager, "employee_ids": []string{member},
		"brief": object{"name": "brief.md", "markdown": "# 确认任务范围"},
	})
	program := filepath.Join(t.TempDir(), "fixture")
	if err := os.WriteFile(program, []byte("fixture identity only"), 0700); err != nil {
		t.Fatal(err)
	}
	f.resolve = func(string) (string, error) { return program, nil }
	run := f.id("case.message", "message", "execution_id", object{
		"project_id": project, "case_id": caseID, "action": "discuss", "text": "请开始。",
	})
	intent, err := f.store.ExecutionIntent(t.Context(), project, run)
	if err != nil || intent.EmployeeID != manager || intent.DutyPrompt != "核对范围\n\n先澄清任务" {
		t.Fatalf("manager intent: %+v, %v", intent, err)
	}
}

func TestMVPPositionPromptAndDefaultGroup(t *testing.T) {
	f := newMVPOrgTest(t, t.TempDir())
	project := f.id("project.create", "project", "project_id", object{"name": "团队", "directory": t.TempDir()})
	create := object{"project_id": project, "name": "  项目经理  "}
	position := f.id("position.create", "position", "position_id", create)
	if replay := f.id("position.create", "position", "position_id", create); replay != position {
		t.Fatal(replay)
	}
	conflict := &MVPProblem{"conflict", "记录已变化或仍在执行，请刷新后查看当前状态。"}
	f.call("position.create", "position", object{"project_id": project, "name": "项目经理", "prompt": "变更"}, conflict)
	check := func(name, prompt, group string) {
		t.Helper()
		p := f.project(project, false)["positions"].([]object)[0]
		if p["name"] != name || p["prompt"] != prompt || p["default_group"] != group {
			t.Fatalf("position %v, want name %q, prompt len %d, group %q", p["name"], name, len(prompt), group)
		}
	}
	check("项目经理", "", "execution")
	boundary := strings.Repeat("界", 8000)
	f.id("position.create", "explicit", "position_id", object{
		"project_id": project, "name": "架构师", "prompt": "　" + boundary + "\n", "default_group": "management",
	})
	for _, bad := range []any{"", "coordination", " management", 1, false, nil} {
		f.reject("position.create", object{"project_id": project, "name": "新岗位", "default_group": bad}, "invalid_request", defaultGroupError)
		f.reject("position.update", object{"project_id": project, "position_id": position, "default_group": bad}, "invalid_request", defaultGroupError)
	}
	for _, bad := range []any{boundary + "界", nil, 5, []string{"提示"}} {
		message := "岗位提示词必须是文本。"
		if _, isString := bad.(string); isString {
			message = "岗位提示词最多 8000 个字符。"
		}
		f.reject("position.create", object{"project_id": project, "name": "新岗位", "prompt": bad}, "invalid_request", message)
		f.reject("position.update", object{"project_id": project, "position_id": position, "name": "不会改名", "prompt": bad}, "invalid_request", message)
	}
	f.reject("position.update", object{"project_id": project, "position_id": position}, "invalid_request", "请提供岗位名称、岗位提示词或默认分组。")
	f.reject("position.update", object{"project_id": project, "position_id": position, "dimension": "coordination"}, "invalid_request", "请求包含不支持的字段。")
	check("项目经理", "", "execution")
	update := object{"project_id": project, "position_id": position, "prompt": "　审查设计\n"}
	f.id("position.update", "prompt", "position_id", update)
	check("项目经理", "审查设计", "execution")
	f.id("position.update", "group", "position_id", object{"project_id": project, "position_id": position, "default_group": "management"})
	check("项目经理", "审查设计", "management")
	f.id("position.update", "clear", "position_id", object{"project_id": project, "position_id": position, "name": " 设计 ", "prompt": ""})
	f.id("position.update", "prompt", "position_id", update)
	f.call("position.update", "prompt", object{"project_id": project, "position_id": position, "prompt": "不同"}, conflict)
	check("设计", "", "management")
	if p := f.project(project, false)["positions"].([]object)[1]; p["prompt"] != boundary || p["default_group"] != "management" {
		t.Fatal("explicit defaults or Unicode trimming incorrect")
	}
}

func TestMVPEmployeeGroupIsExplicit(t *testing.T) {
	f := newMVPOrgTest(t, t.TempDir())
	project := f.id("project.create", "project", "project_id", object{"name": "团队", "directory": t.TempDir()})
	position := f.id("position.create", "position", "position_id", object{"project_id": project, "name": "审查", "default_group": "management"})
	other := f.id("position.create", "other", "position_id", object{"project_id": project, "name": "设计"})
	employee := object{"project_id": project, "position_id": position, "name": "小林", "channel_id": "codex"}
	f.reject("employee.save", employee, "invalid_request", "请选择所属分组。")
	for _, bad := range []any{"", "coordination", " management", 1, false, nil} {
		employee["group"] = bad
		f.reject("employee.save", employee, "invalid_request", employeeGroupError)
	}
	employee["group"] = "execution"
	id := f.id("employee.save", "employee", "employee_id", employee)
	check := func(position, group string) {
		t.Helper()
		e := f.project(project, false)["employees"].([]object)[0]
		if e["id"] != id || e["position_id"] != position || e["group"] != group {
			t.Fatalf("employee: %v", e)
		}
	}
	check(position, "execution")
	employee["employee_id"] = id
	delete(employee, "group")
	f.reject("employee.save", employee, "invalid_request", "请选择所属分组。")
	employee["group"] = "management"
	for range 2 {
		f.id("employee.save", "change-group", "employee_id", employee)
	}
	check(position, "management")
	employee["position_id"] = other
	f.call("employee.save", "change-group", employee, &MVPProblem{"conflict", "记录已变化或仍在执行，请刷新后查看当前状态。"})
	f.id("employee.save", "change-position", "employee_id", employee)
	check(other, "management")
}

func TestMVPPositionDutyDispatch(t *testing.T) {
	for _, tc := range []struct{ name, prompt, instructions, want string }{
		{"position only", " 岗位提示 ", "", "岗位提示"},
		{"employee only", "", "专属说明", "专属说明"},
		{"both", " 岗位提示 ", "专属说明", "岗位提示\n\n专属说明"},
		{"neither", "　", "", ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f := newMVPOrgTest(t, t.TempDir())
			project := f.id("project.create", "project", "project_id", object{"name": "团队", "directory": t.TempDir()})
			position := f.id("position.create", "position", "position_id", object{"project_id": project, "name": "审查", "prompt": tc.prompt})
			employee := f.id("employee.save", "employee", "employee_id", object{
				"project_id": project, "position_id": position, "group": "execution", "name": "小林", "channel_id": "codex", "instructions": tc.instructions,
			})
			program := filepath.Join(t.TempDir(), "fixture")
			if err := os.WriteFile(program, []byte("fixture identity only"), 0700); err != nil {
				t.Fatal(err)
			}
			f.resolve = func(string) (string, error) { return program, nil }
			task := f.id("task.create", "task", "task_id", object{
				"project_id": project, "title": "检查", "objective": "完成审查", "acceptance": []string{"提交报告"},
			})
			dispatch := object{"project_id": project, "task_id": task, "employee_id": employee}
			run := f.id("task.dispatch", "dispatch", "execution_id", dispatch)
			f.call("position.update", "edit-prompt", object{"project_id": project, "position_id": position, "prompt": "新岗位提示"}, nil)
			if replay := f.id("task.dispatch", "dispatch", "execution_id", dispatch); replay != run {
				t.Fatal(replay)
			}
			claim, err := f.store.ClaimExecution(t.Context(), project, run, "fixture-runner")
			if err != nil || !claim.Fresh {
				t.Fatal(claim, err)
			}
			intent, err := f.store.ExecutionIntent(t.Context(), project, run)
			if err != nil || intent.DutyPrompt != tc.want || intent.ConfigRevision != 1 {
				t.Fatalf("duty snapshot %q at revision %d: %v", intent.DutyPrompt, intent.ConfigRevision, err)
			}
			if e := f.project(project, false)["employees"].([]object)[0]; e["instructions"] != tc.instructions {
				t.Fatalf("work instructions changed: %v", e)
			}
		})
	}
}

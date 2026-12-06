package domain

import (
	"reflect"
	"testing"
)

func TestMVPPositionDimensionMigrationFromV13(t *testing.T) {
	root := t.TempDir()
	f := newMVPOrgTest(t, root)
	project := f.id("project.create", "project", "project_id", object{"name": "迁移项目", "directory": t.TempDir()})
	legacyRequest := object{"project_id": project, "name": "后端开发"}
	developer := f.id("position.create", "v13-developer", "position_id", legacyRequest)
	manager := f.id("position.create", "v13-manager", "position_id", object{"project_id": project, "name": "资料审核"})
	managerID := f.id("employee.save", "v13-employee", "employee_id", object{
		"project_id": project, "position_id": manager, "name": "小陈", "channel_id": "codex",
	})
	f.call("case.create", "v13-case", object{"project_id": project, "title": "迁移任务书", "manager_id": managerID,
		"brief": object{"name": "brief.md", "markdown": "任务要求"}}, nil)

	// Remove the v14 column to make a v13 fixture, then populate its legacy
	// position fields as stored before the new API existed.
	db := f.store.db
	if _, err := db.Exec(`ALTER TABLE positions DROP COLUMN dimension;
		PRAGMA user_version=13;
		INSERT INTO positions VALUES('workspace-controller',NULL,NULL,'controller','工作区总控');`); err != nil {
		t.Fatal(err)
	}
	want := map[string]string{developer: "execution", manager: "coordination"}
	for _, p := range []struct{ id, name, level, dimension string }{
		{"legacy-coordinator", "组织办公室", "coordinator", "coordination"},
		{"project-manager", "　项目经理 ", "executor", "coordination"},
		{"project-office", " 项目管理办公室 ", "executor", "coordination"},
		{"pmo", "\t区域 pMo 办公室　", "executor", "coordination"},
		{"coordinator", "客户协调员", "executor", "coordination"},
		{"scheduler", "调度值班", "executor", "coordination"},
		{"supervisor", "项目主管助理", "executor", "coordination"},
		{"master-control", "流程主控", "executor", "coordination"},
		{"central-control", "区域总控", "executor", "coordination"},
		{"archived", "旧版架构师", "executor", "execution"},
		{"ordinary-manager", "产品经理", "executor", "execution"},
	} {
		if _, err := db.Exec("INSERT INTO positions VALUES(?,?,NULL,?,?)", p.id, project, p.level, p.name); err != nil {
			t.Fatal(err)
		}
		want[p.id] = p.dimension
	}
	if _, err := db.Exec("INSERT INTO mvp_archived_positions VALUES('archived')"); err != nil {
		t.Fatal(err)
	}
	monitorIntegrity(t, db, 13)
	before := monitorTableState(t, db)
	if err := f.store.Close(); err != nil {
		t.Fatal(err)
	}

	f = newMVPOrgTest(t, root)
	db = f.store.db
	monitorIntegrity(t, db, 14)
	after := monitorTableState(t, db)
	if len(after) != len(before) {
		t.Fatalf("migration changed table count from %d to %d", len(before), len(after))
	}
	for table, rows := range before {
		if !reflect.DeepEqual(after[table], rows) {
			t.Errorf("migration changed original rows in %s", table)
		}
	}
	if got := monitorScalar[bool](t, db, "SELECT dimension IS NULL FROM positions WHERE id='workspace-controller'"); !got {
		t.Fatal("migration assigned a team dimension to the workspace controller")
	}
	positions := f.project(project, true)["positions"].([]object)
	if len(positions) != len(want) {
		t.Fatalf("positions after migration: %v", positions)
	}
	for _, p := range positions {
		id := p["id"].(string)
		if p["dimension"] != want[id] || (p["archived"] == true) != (id == "archived") {
			t.Errorf("migrated position %v, want dimension %s", p, want[id])
		}
	}
	if got := f.id("position.create", "v13-developer", "position_id", legacyRequest); got != developer {
		t.Fatalf("v13 create replay returned %s, want %s", got, developer)
	}
	f.call("position.update", "override-backfill", object{"project_id": project, "position_id": manager, "dimension": "execution"}, nil)
	if err := f.store.transaction(t.Context(), migratePositionDimensions); err != nil {
		t.Fatal(err)
	}
	if err := f.store.Close(); err != nil {
		t.Fatal(err)
	}
	reopened := newMVPOrgTest(t, root)
	monitorIntegrity(t, reopened.store.db, 14)
	page := reopened.call(mvpEmployeesOp, "", object{"project_id": project}, nil).(mvpEmployeePage)
	if len(page.Employees) != 1 || page.Employees[0].ID != managerID || page.Employees[0].PositionDimension != "execution" {
		t.Fatalf("migration rerun or reopen lost the explicit override: %+v", page)
	}
}

func TestMVPPositionDimensionOperations(t *testing.T) {
	f := newMVPOrgTest(t, t.TempDir())
	project := f.id("project.create", "project", "project_id", object{"name": "项目", "directory": t.TempDir()})
	position := f.id("position.create", "developer", "position_id", object{"project_id": project, "name": "后端开发"})
	f.id("position.create", "pmo", "position_id", object{"project_id": project, "name": "　区域 pMo "})
	create := object{"project_id": project, "name": "项目经理", "dimension": "execution"}
	explicit := f.id("position.create", "explicit", "position_id", create)
	if replay := f.id("position.create", "explicit", "position_id", create); replay != explicit {
		t.Fatalf("create replay returned %s, want %s", replay, explicit)
	}
	positions := f.project(project, false)["positions"].([]object)
	if len(positions) != 3 || positions[0]["dimension"] != "execution" || positions[1]["dimension"] != "coordination" ||
		positions[2]["dimension"] != "execution" {
		t.Fatalf("created positions: %v", positions)
	}
	for _, bad := range []any{"management", "", " Coordination ", nil, 1, false} {
		f.reject("position.create", object{"project_id": project, "name": "无效维度岗位", "dimension": bad},
			"invalid_request", "岗位维度只能是 管理协调 或 控制执行。")
		f.reject("position.update", object{"project_id": project, "position_id": position, "name": "无效改名", "dimension": bad},
			"invalid_request", "岗位维度只能是 管理协调 或 控制执行。")
	}
	f.reject("position.update", object{"project_id": project, "position_id": position}, "invalid_request", "请提供岗位名称或岗位维度。")
	f.reject("position.update", object{"project_id": project, "position_id": position, "name": nil, "dimension": "coordination"},
		"invalid_request", "请输入岗位名称。")

	checkPosition := func(name, dimension string, archived bool) {
		t.Helper()
		for _, p := range f.project(project, archived)["positions"].([]object) {
			if p["id"] != position {
				continue
			}
			if p["name"] != name || p["dimension"] != dimension || (p["archived"] == true) != archived {
				t.Fatalf("position = %v, want name %s dimension %s archived %t", p, name, dimension, archived)
			}
			return
		}
		t.Fatalf("missing position %s", position)
	}
	checkPosition("后端开发", "execution", false)
	f.call("position.update", "name-only", object{"project_id": project, "position_id": position, "name": " 项目管理支持 "}, nil)
	checkPosition("项目管理支持", "execution", false)
	employee := object{"project_id": project, "position_id": position, "name": "小林", "channel_id": "codex"}
	employeeID := f.id("employee.save", "hire", "employee_id", employee)
	checkDirectory := func(dimension string, enabled bool) {
		t.Helper()
		page := f.call(mvpEmployeesOp, "", object{"project_id": project, "enabled": enabled}, nil).(mvpEmployeePage)
		if len(page.Employees) != 1 || page.Employees[0].ID != employeeID || page.Employees[0].Position != position ||
			page.Employees[0].PositionDimension != dimension {
			t.Fatalf("directory = %+v, want position %s dimension %s", page, position, dimension)
		}
	}
	checkDirectory("execution", true)
	dimensionOnly := object{"project_id": project, "position_id": position, "dimension": "coordination"}
	f.call("position.update", "dimension-only", dimensionOnly, nil)
	checkPosition("项目管理支持", "coordination", false)
	checkDirectory("coordination", true)
	f.call("position.update", "both", object{"project_id": project, "position_id": position, "name": " 审计 ", "dimension": "execution"}, nil)
	if got := f.id("position.update", "dimension-only", "position_id", dimensionOnly); got != position {
		t.Fatalf("update replay returned %s, want %s", got, position)
	}
	f.call("position.update", "dimension-only", object{"project_id": project, "position_id": position, "dimension": "execution"},
		&MVPProblem{Code: "conflict", Message: "记录已变化或仍在执行，请刷新后查看当前状态。"})
	checkPosition("审计", "execution", false)

	// Use a non-default dimension to check that archiving and restoring preserve it.
	f.call("position.update", "save-coordination", dimensionOnly, nil)
	employee["employee_id"], employee["enabled"] = employeeID, false
	f.call("employee.save", "disable", employee, nil)
	f.call("position.archive", "archive", object{"project_id": project, "position_id": position, "archived": true}, nil)
	if got := f.project(project, false)["positions"].([]object); len(got) != 2 {
		t.Fatalf("default project read included archived position: %v", got)
	}
	checkPosition("审计", "coordination", true)
	checkDirectory("coordination", false)
	f.call("position.archive", "restore", object{"project_id": project, "position_id": position, "archived": false}, nil)
	checkPosition("审计", "coordination", false)
	checkDirectory("coordination", false)
}

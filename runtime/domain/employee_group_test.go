package domain

import (
	"os"
	"path/filepath"
	"testing"
)

func TestMVPPositionDutyDispatch(t *testing.T) {
	for _, tc := range []struct{ name, prompt, instructions, want string }{
		{"position only", " 岗位提示 ", "", "岗位提示"},
		{"employee only", "", "专属说明", "专属说明"},
		{"both", " 岗位提示 ", "专属说明", "岗位提示\n\n专属说明"},
		{"neither", "　", "", ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f := newMVPOrgTest(t, t.TempDir())
			fixtureGlobalChannels(t, f.store)
			project := f.id("project.create", "project", "project_id", object{"name": "团队", "directory": t.TempDir()})
			position := f.id("position.create", "position", "position_id", object{"group": "execution", "name": "审查", "prompt": tc.prompt})
			employee := f.id("employee.save", "employee", "employee_id", object{
				"position_id": position, "name": "小林", "channel_id": "codex", "instructions": tc.instructions,
			})
			program := filepath.Join(t.TempDir(), "fixture")
			if err := os.WriteFile(program, []byte("fixture identity only"), 0700); err != nil {
				t.Fatal(err)
			}
			f.resolve = func(string) (string, error) { return program, nil }
			task := f.id("task.create", "task", "task_id", object{
				"project_id": project, "title": "检查", "employee_id": employee, "objective": "完成审查", "acceptance": []string{"提交报告"},
			})
			dispatch := object{"project_id": project, "task_id": task, "employee_id": employee}
			run := f.id("task.dispatch", "dispatch", "execution_id", dispatch)
			f.call("position.update", "edit-prompt", object{"position_id": position, "prompt": "新岗位提示"}, nil)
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

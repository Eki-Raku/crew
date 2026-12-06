package domain

import (
	"context"
	"strings"
	"testing"
)

func TestOrganizationTreeAndExclusiveEmployeeOwnership(t *testing.T) {
	s := openStore(t, t.TempDir(), fixtureVerifier)
	initializeTeam(t, s)
	p := projectInput("topic", "topic", []string{})
	positions := []positionArgs{
		{"engineer", "topic", "lead", "executor", "Developer", "", nil},
		{"lead", "topic", "coordinator", "coordinator", "Engineering lead", "", nil},
		{"coordinator", "topic", "pos-system", "coordinator", "Project coordinator", "", nil},
	}
	p["positions"] = positions
	req(t, s, "create", "project.create", p, "")
	hire := func(request, project, id, pos, code string) {
		req(t, s, request, "employee.hire", employeeArgs{project, id, pos, id, config{1, "fixture-model", "codex", "channel-local", "perform assigned duty", ""}, source{"user", "confirmed-" + request}, executionGroup}, code)
	}
	hire("pm", "topic", "pm", "coordinator", "")
	hire("dev", "topic", "dev", "engineer", "")
	hire("dev-two", "topic", "dev-two", "engineer", "")
	hire("wrong-project", proj, "other", "engineer", "ineligible")
	hire("double-membership", proj, "dev", "pos-dev", "revision_conflict")
	g := makeGoal("code", "fixed", "Implement versioned change")
	req(t, s, "goal", "goal.record", object{"project_id": "topic", "objective": g, "expected_revision": 0}, "")
	job := makeTask("code", g, t.TempDir())
	job.Project = "topic"
	job.Employee = "pm"
	job.Workspace.Branch = ptr("feature")
	job.Workspace.Target = ptr("main")
	req(t, s, "pm-as-developer", "task.plan", object{"project_id": "topic", "task": job}, "ineligible")
	job.Employee = "dev"
	req(t, s, "developer", "task.plan", object{"project_id": "topic", "task": job}, "")
	args := dispatchRequest(job, 0, "work-execution")
	args.Employee = "pm"
	req(t, s, "pm-takeover", "execution.dispatch", args, "ineligible")
	args.Employee = "dev"
	req(t, s, "run", "execution.dispatch", args, "")
	if _, err := s.ClaimExecution(context.Background(), "topic", "work-execution", "runner"); err != nil {
		t.Fatal(err)
	}
	// A non-code coordination task can still be assigned to the project PM.
	job = makeTask("coordination", g, t.TempDir())
	job.Project = "topic"
	job.Employee = "pm"
	req(t, s, "coordinate", "task.plan", object{"project_id": "topic", "task": job}, "")
	for _, tc := range []struct {
		key       string
		positions []positionArgs
	}{
		{"skip-coordinator", []positionArgs{{"direct", "bad", "pos-system", "executor", "Developer", "", nil}}},
		{"foreign-parent", []positionArgs{{"foreign", "bad", "coordinator", "executor", "Developer", "", nil}}},
		{"cycle", []positionArgs{{"one", "bad", "two", "coordinator", "One", "", nil}, {"two", "bad", "one", "coordinator", "Two", "", nil}}},
	} {
		bad := projectInput("bad", "topic", []string{})
		bad["positions"] = tc.positions
		req(t, s, tc.key, "project.create", bad, "invalid_request")
	}
}

func TestEmployeeInventoryShowsQueuedWorkAndCurrentTaskAfterReopen(t *testing.T) {
	team := newQuotaTeam(t)
	s := team.store
	first, _ := team.start(t, "current", worker)
	queued := makeTask("queued", team.goal, team.dir)
	req(t, s, "queue", "task.plan", object{"project_id": proj, "task": queued}, "")
	req(t, s, "busy", "execution.dispatch", dispatchRequest(queued, 0, "second"), "employee_busy")
	if err := quotaState(t, s, "current", "waiting_input"); err != nil {
		t.Fatal(err)
	}
	s.Close()
	s = openStore(t, team.dir, nil)
	rows := req(t, s, "inventory", "workspace.read", object{}, "").Data["employees"].([]any)
	for _, row := range rows {
		emp := row.(object)
		if emp["id"] != worker {
			continue
		}
		summary := emp["work_summary"].(string)
		if emp["held_tasks"] != float64(2) || emp["queued_tasks"] != float64(1) || emp["active_execution_id"] != "current" || emp["last_confirmed_at"] == nil || !strings.Contains(summary, first.Instructions) || !strings.Contains(summary, "waiting_input") {
			t.Fatal(emp)
		}
		return
	}
	t.Fatal("missing employee")
}

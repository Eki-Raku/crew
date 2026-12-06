package domain

import (
	"testing"
	"time"
)

func TestMVPV17CaseTimesAreRecordedAndAdvance(t *testing.T) {
	f := newMVPOrgTest(t, t.TempDir())
	fixtureGlobalChannels(t, f.store)
	project := f.id("project.create", "project", "project_id", object{"name": "时间项目", "directory": t.TempDir()})
	hire := func(key, role string) string {
		return f.id("employee.save", key, "employee_id", object{"name": key, "position_id": role, "channel_id": "codex"})
	}
	manager, worker := hire("manager", "mvp-position-agile-scrum"), hire("worker", "mvp-position-agile-backend")
	for _, e := range []string{manager, worker} {
		f.call("team.member.set", e+"-member", object{"team_id": "mvp-team-agile", "employee_id": e}, nil)
	}
	before := time.Now().UTC().Add(-time.Second)
	teamCase := f.id("case.create", "team-case", "case_id", object{"project_id": project, "title": "团队任务",
		"team_id": "mvp-team-agile", "manager_id": manager, "brief": object{"name": "b.md", "markdown": "# b"}})
	solo := f.id("case.create", "solo-case", "case_id", object{"project_id": project, "title": "单人任务",
		"employee_id": worker, "brief": object{"name": "b.md", "markdown": "# b"}})
	parse := func(label string, v any) time.Time {
		t.Helper()
		s, ok := v.(*string)
		if !ok || s == nil {
			t.Fatalf("%s: want a time, got %#v", label, v)
		}
		at, err := time.Parse(time.RFC3339Nano, *s)
		if err != nil || at.Before(before) || at.After(time.Now().UTC().Add(time.Second)) || at.Location() != time.UTC {
			t.Fatalf("%s: bad time %q (%v)", label, *s, err)
		}
		return at
	}
	read := func(id string) mvpCase {
		t.Helper()
		return f.call("case.read", "", object{"project_id": project, "case_id": id}, nil).(mvpCase)
	}
	summaries := func() map[string]object {
		out := map[string]object{}
		for _, item := range f.project(project, false)["cases"].([]object) {
			out[item["id"].(string)] = item
		}
		return out
	}
	created := read(teamCase)
	c0, u0 := parse("created", created.CreatedAt), parse("updated", created.UpdatedAt)
	if !c0.Equal(u0) {
		t.Fatalf("new case created %v != updated %v", c0, u0)
	}
	list := summaries()
	if len(list) != 2 || *list[solo]["created_at"].(*string) != *read(solo).CreatedAt ||
		*list[teamCase]["updated_at"].(*string) != *created.UpdatedAt {
		t.Fatalf("summaries must carry the case times: %#v", list)
	}
	time.Sleep(5 * time.Millisecond)
	f.call("case.roster", "roster", object{"project_id": project, "case_id": teamCase, "employee_ids": []string{worker}}, nil)
	changed := read(teamCase)
	if *changed.CreatedAt != *created.CreatedAt || !parse("roster updated", changed.UpdatedAt).After(u0) {
		t.Fatalf("roster must advance only updated_at: %+v -> %+v", created, changed)
	}
	if got := summaries()[teamCase]["updated_at"].(*string); *got != *changed.UpdatedAt {
		t.Fatalf("summary updated_at %s, want %s", *got, *changed.UpdatedAt)
	}
	// A rejected change leaves the time alone.
	f.requireProblem("case.roster", "solo-roster", object{"project_id": project, "case_id": solo, "employee_ids": []string{worker}}, "invalid_request")
	if after := read(solo); *after.UpdatedAt != *after.CreatedAt {
		t.Fatalf("rejected roster touched the case: %+v", after)
	}
	// Rows written before v17 have no times and read as null.
	if _, err := f.store.db.Exec("UPDATE mvp_cases SET created_at='',updated_at='' WHERE id=?", solo); err != nil {
		t.Fatal(err)
	}
	if legacy := read(solo); legacy.CreatedAt != nil || legacy.UpdatedAt != nil {
		t.Fatalf("legacy case must read null times: %+v", legacy)
	}
	if item := summaries()[solo]; item["created_at"].(*string) != nil || item["updated_at"].(*string) != nil {
		t.Fatalf("legacy summary must carry null times: %#v", item)
	}
}

func TestMVPV17UpgradeKeepsV16CasesWithNullTimes(t *testing.T) {
	root := t.TempDir()
	f := newMVPOrgTest(t, root)
	fixtureGlobalChannels(t, f.store)
	project := f.id("project.create", "project", "project_id", object{"name": "升级项目", "directory": t.TempDir()})
	worker := f.id("employee.save", "worker", "employee_id", object{"name": "worker", "position_id": "mvp-position-agile-backend", "channel_id": "codex"})
	solo := f.id("case.create", "solo-case", "case_id", object{"project_id": project, "title": "旧任务",
		"employee_id": worker, "brief": object{"name": "b.md", "markdown": "# b"}})
	if _, err := f.store.db.Exec(`ALTER TABLE mvp_cases DROP COLUMN created_at;
		ALTER TABLE mvp_cases DROP COLUMN updated_at; PRAGMA user_version=16`); err != nil {
		t.Fatal(err)
	}
	if err := f.store.db.Close(); err != nil {
		t.Fatal(err)
	}
	g := newMVPOrgTest(t, root)
	monitorIntegrity(t, g.store.db, schemaVersion)
	c := g.call("case.read", "", object{"project_id": project, "case_id": solo}, nil).(mvpCase)
	if c.Title != "旧任务" || c.CreatedAt != nil || c.UpdatedAt != nil {
		t.Fatalf("v16 case after upgrade: %+v", c)
	}
	var updated string
	if err := g.store.db.QueryRow("SELECT updated_at FROM mvp_cases WHERE id=?", solo).Scan(&updated); err != nil || updated != "" {
		t.Fatalf("upgrade must leave old times empty: %q %v", updated, err)
	}
}

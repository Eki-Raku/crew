package projectrun

import (
	"context"
	"database/sql"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
	"time"

	"crew.local/runtime/domain"
	"crew.local/runtime/execution"
)

func TestMVPTaskEventsReconcilesLocalJournal(t *testing.T) {
	ctx := context.Background()
	machine := t.TempDir()
	store, err := domain.OpenWithVerifier(machine, func(context.Context, domain.ChannelProbeRequest) (domain.ChannelProbeResult, error) {
		t.Fatal("history attempted a channel probe")
		return domain.ChannelProbeResult{}, nil
	})
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	fixtureMVPChannels(t, machine)

	fixtureExecutable := filepath.Join(t.TempDir(), "fixture-cli")
	if err := os.WriteFile(fixtureExecutable, nil, 0700); err != nil {
		t.Fatal(err)
	}
	request := func(op, id string, fields map[string]any) domain.MVPRequest {
		t.Helper()
		data, err := json.Marshal(fields)
		if err != nil {
			t.Fatal(err)
		}
		return domain.MVPRequest{Op: op, ID: id, Data: data}
	}
	setup := func(op, id string, fields map[string]any) map[string]any {
		t.Helper()
		reply, err := store.CallMVP(ctx, request(op, id, fields), func(string) (string, error) {
			return fixtureExecutable, nil
		})
		if err != nil || !reply.OK {
			t.Fatalf("%s: %+v, %v", op, reply, err)
		}
		return reply.Data.(map[string]any)
	}
	project := setup("project.create", "history-project", map[string]any{"name": "历史", "directory": t.TempDir()})["project_id"].(string)
	position := setup("position.create", "history-position", map[string]any{"group": "execution", "name": "执行岗"})["position_id"]
	at := time.Date(2026, 12, 5, 5, 6, 7, 0, time.UTC)
	writeJournal := func(name string, events []execution.Event) string {
		t.Helper()
		employee := setup("employee.save", "employee-"+name, map[string]any{"name": name, "position_id": position,
			"channel_id": "codex"})["employee_id"]
		task := setup("task.create", "task-"+name, map[string]any{"project_id": project, "title": name, "employee_id": employee, "objective": name,
			"acceptance": []string{"交付回执"}})["task_id"]
		run := setup("task.dispatch", "dispatch-"+name, map[string]any{"project_id": project, "task_id": task, "employee_id": employee})["execution_id"].(string)
		dir := filepath.Join(rootFor(machine, project), run)
		if err := os.MkdirAll(dir, 0700); err != nil {
			t.Fatal(err)
		}
		req := execution.Request{Run: run, Harness: "codex", RunnerID: "local-project-runner", LocalSubscription: true,
			Managed: &execution.ManagedRun{Project: project, Intent: true}}
		raw, err := json.Marshal(req)
		if err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(dir, "request.json"), raw, 0600); err != nil {
			t.Fatal(err)
		}
		journal, err := os.Create(filepath.Join(dir, "events.jsonl"))
		if err != nil {
			t.Fatal(err)
		}
		encoder := json.NewEncoder(journal)
		for _, event := range events {
			if err := encoder.Encode(event); err != nil {
				journal.Close()
				t.Fatal(err)
			}
		}
		if err := journal.Close(); err != nil {
			t.Fatal(err)
		}
		return run
	}
	failed := writeJournal("失败", []execution.Event{{Time: at, Source: "host", Type: "failed", ID: "upstream_failed"}})
	undated := writeJournal("缺时失败", []execution.Event{
		{Time: at, Source: "host", Type: "started"},
		{Source: "host", Type: "failed", ID: "upstream_failed"},
	})
	waiting := writeJournal("等待额度", []execution.Event{
		{Time: at, Source: "codex.exec.json", Type: "thread.started", ID: "native-id"},
		{Time: at, Source: "host", Type: "waiting_quota", ID: "source_exit_observed"},
	})
	in := request("task.events.read", "", map[string]any{"project_id": project, "from": "2026-12-05T00:00:00Z", "to": "2026-12-06T00:00:00Z"})
	for i := 0; i < 2; i++ {
		reply, err := CallMVP(ctx, store, machine, "", in, func(string) (string, error) {
			t.Fatal("history attempted to resolve an executable")
			return "", nil
		})
		if err != nil || !reply.OK {
			t.Fatalf("history: %+v, %v", reply, err)
		}
		raw, err := json.Marshal(reply.Data)
		if err != nil {
			t.Fatal(err)
		}
		var page struct {
			Events []struct {
				Type string `json:"type"`
				Run  string `json:"execution_id"`
				At   string `json:"at"`
			}
			Coverage struct {
				UndatedResults int `json:"undated_results"`
			}
		}
		if err := json.Unmarshal(raw, &page); err != nil {
			t.Fatal(err)
		}
		if len(page.Events) != 1 || page.Events[0].Type != "failed" || page.Events[0].Run != failed ||
			page.Events[0].At != at.Format(time.RFC3339) || page.Coverage.UndatedResults != 1 {
			t.Fatalf("reconciled history: %s", raw)
		}
	}
	if active, err := store.MVPExecutionActive(ctx, project, waiting); err != nil || !active {
		t.Fatalf("waiting execution changed during history reconciliation: active=%v, %v", active, err)
	}

	native := writeJournal("原生定时失败", []execution.Event{
		{Time: at, Source: "host", Type: "failed", ID: "upstream_failed", TimeBasis: "source", SourceOffset: "-05:00"},
		{Time: at.Add(time.Minute), Source: "host", Type: "diagnostic"},
	})
	for range 2 {
		if err := Sync(ctx, store, rootFor(machine, project), native); err != nil {
			t.Fatal(err)
		}
	}
	db := openTestControlDB(t, machine)
	defer db.Close()
	for _, tc := range []struct{ run, occurred, basis, offset string }{
		{failed, at.Format(time.RFC3339), "host_confirmed", ""},
		{undated, "", "", ""},
		{native, at.Format(time.RFC3339), "source", "-05:00"},
	} {
		var occurred, basis, offset sql.NullString
		var recorded string
		if err := db.QueryRow(`SELECT json_extract(body,'$.occurred_at'), json_extract(body,'$.time_basis'),
			json_extract(body,'$.source_offset'), json_extract(body,'$.recorded_at') FROM events WHERE project_id=? AND event_id=?`,
			project, "host-"+key(tc.run+"/failed")).Scan(&occurred, &basis, &offset, &recorded); err != nil {
			t.Fatal(err)
		}
		if occurred.String != tc.occurred || basis.String != tc.basis || offset.String != tc.offset || recorded == "" {
			t.Fatalf("unexpected provenance for %s: %v %v %v %q", tc.run, occurred, basis, offset, recorded)
		}
	}
}

func fixtureMVPChannels(t *testing.T, machine string) {
	t.Helper()
	db, err := sql.Open("sqlite", filepath.Join(machine, "crew-v1", "control.sqlite3"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if _, err := db.Exec(`INSERT INTO channels(id,app_id,kind,credential_ref,enabled,models,verified_at)
		VALUES ('codex','codex','subscription','os-profile:codex-default',1,'null',''),
		       ('antigravity','antigravity','subscription','os-profile:antigravity-default',1,'null','')`); err != nil {
		t.Fatal(err)
	}
}

package main

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"testing"

	"crew.local/runtime/domain"
	"crew.local/runtime/usagescan"
	"github.com/klauspost/compress/zstd"
)

func TestUsageScanCommandSummary(t *testing.T) {
	ctx := context.Background()
	home, machine := t.TempDir(), t.TempDir()
	store, err := domain.Open(machine)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	db, err := sql.Open("sqlite", filepath.Join(machine, "crew-v1", "control.sqlite3"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if _, err := db.Exec(`INSERT INTO channels(id,app_id,kind,credential_ref,enabled,models,verified_at)
		VALUES ('codex','codex','subscription','os-profile:codex-default',1,'null','')`); err != nil {
		t.Fatal(err)
	}
	setup := func(op string, fields map[string]string, id string) string {
		t.Helper()
		data, err := json.Marshal(fields)
		if err != nil {
			t.Fatal(err)
		}
		reply, err := store.CallMVP(ctx, domain.MVPRequest{Op: op, ID: op, Data: data}, nil)
		if err != nil || !reply.OK {
			t.Fatalf("seed %s: %+v, %v", op, reply, err)
		}
		return reply.Data.(map[string]any)[id].(string)
	}
	project := setup("project.create", map[string]string{"name": "fixture", "directory": t.TempDir()}, "project_id")
	position := setup("position.create", map[string]string{"group": "execution", "name": "fixture"}, "position_id")
	employee := setup("employee.save", map[string]string{
		"position_id": position, "name": "fixture", "channel_id": "codex",
	}, "employee_id")
	const nativeID = "private-native-fixture"
	if err := store.BindSession(ctx, domain.SessionBinding{
		ProjectID: project, EmployeeID: employee, Harness: "codex", NativeID: nativeID,
		SessionID: "fixture-session", ExecutionID: "fixture-run", RunnerID: "fixture-runner",
		ProviderScope: "fixture-profile", UpstreamRef: "fixture-upstream",
	}); err != nil {
		t.Fatal(err)
	}
	roots := usagescan.HomeRoots(home)
	for _, root := range []string{roots.ClaudeProjects, roots.CodexSessions, roots.CodexArchived} {
		if err := os.MkdirAll(root, 0700); err != nil {
			t.Fatal(err)
		}
	}
	write := func(path string, data []byte) {
		t.Helper()
		if err := os.WriteFile(path, data, 0600); err != nil {
			t.Fatal(err)
		}
	}
	write(filepath.Join(roots.ClaudeProjects, "unrelated.jsonl"), []byte(
		`{"type":"assistant","timestamp":"2026-07-01T02:02:00Z","message":{"id":"unrelated-fixture","content":"fixture private log content","usage":{"input_tokens":3,"output_tokens":2}}}`+"\n"))
	const metadata = `{"type":"session_meta","payload":{"id":"` + nativeID + `","unused":"fixture private prompt"}}`
	const usage = `{"type":"event_msg","payload":{"type":"token_count","info":{"total_token_usage":{"input_tokens":333,"output_tokens":777}}}}`
	encoder, err := zstd.NewWriter(nil)
	if err != nil {
		t.Fatal(err)
	}
	defer encoder.Close()
	write(filepath.Join(roots.CodexSessions, "unrelated.jsonl.zst"), encoder.EncodeAll([]byte(
		`{"type":"session_meta","payload":{"id":"unrelated","unused":"fixture private prompt"}}`+"\n"), nil))
	encoded := encoder.EncodeAll([]byte(metadata+"\n"+usage+"\n"), nil)
	write(filepath.Join(roots.CodexArchived, nativeID+".jsonl.zst"), encoded)

	const golden = `{"sources":{"claude":{"files_seen":1,"files_skipped":0,"files_imported":1,"errors":0},"codex":{"files_seen":2,"files_skipped":1,"files_imported":1,"errors":0},"antigravity":{"files_seen":0,"files_skipped":0,"files_imported":0,"errors":0}},"records_imported":2,"crew_records_imported":1,"non_crew_records_imported":1,"undated_sessions":1,"zstd_decoded":2}` + "\n"
	var stdout bytes.Buffer
	args := []string{"--machine-dir", machine, "--home", home}
	for _, dry := range []bool{true, true, false} {
		stdout.Reset()
		callArgs := args
		if dry {
			callArgs = append(callArgs, "--dry-run")
		}
		if err := usageScanCommand(ctx, callArgs, &stdout); err != nil || stdout.String() != golden {
			t.Fatalf("dry-run=%v: %s, %v", dry, stdout.String(), err)
		}
		checkpoints, err := store.UsageScanCheckpoints(ctx)
		if err != nil || (len(checkpoints) == 0) != dry {
			t.Fatalf("dry-run=%v: %d checkpoints, %v", dry, len(checkpoints), err)
		}
	}
}

func TestUsageScanCommandRedactsErrors(t *testing.T) {
	const empty = `{"sources":{"claude":{"files_seen":0,"files_skipped":0,"files_imported":0,"errors":0},"codex":{"files_seen":0,"files_skipped":0,"files_imported":0,"errors":0},"antigravity":{"files_seen":0,"files_skipped":0,"files_imported":0,"errors":0}},"records_imported":0,"crew_records_imported":0,"non_crew_records_imported":0,"undated_sessions":0,"zstd_decoded":0,`
	for _, c := range []struct {
		args []string
		code string
	}{
		{[]string{"--secret-fixture-argument"}, "invalid_arguments"},
		{[]string{"--machine-dir", filepath.Join(t.TempDir(), "missing-machine"), "--home", t.TempDir(), "--dry-run"}, "scan_failed"},
	} {
		var stdout bytes.Buffer
		err := usageScanCommand(context.Background(), c.args, &stdout)
		if !errors.Is(err, errUsageScanFailed) || stdout.String() != empty+`"error_code":"`+c.code+`"}`+"\n" {
			t.Fatalf("error summary: %s, %v", stdout.String(), err)
		}
	}
}

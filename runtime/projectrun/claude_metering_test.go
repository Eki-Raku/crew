//go:build darwin || linux

package projectrun

import (
	"bytes"
	"context"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"

	"crew.local/runtime/domain"
	"crew.local/runtime/execution"
	"crew.local/runtime/usagescan"
)

const claudeMeterProgram = `#!/bin/sh
case "$1 $2 $3" in
"--version  ") echo 2.1.0-fixture; exit;;
"auth status --json")
 echo '{"loggedIn":true,"authMethod":"claude.ai","apiProvider":"firstParty","apiKeySource":"none","email":"fixture-email@example.invalid","configDirectory":"/fixture"}'; exit;;
"auth status --text") exit;;
esac
case " $* " in
*" --input-format "*)
 read -r control
 echo '{"type":"control_response","response":{"subtype":"success","request_id":"crew-init","response":{"account":{"apiProvider":"firstParty","tokenSource":"claude.ai","apiKeySource":"none","email":"fixture-email@example.invalid"},"models":[{"value":"alias","resolvedModel":"fixture-primary","displayName":"Fixture"}]}}}'
 exit;;
esac
cat >/dev/null
printf '{"type":"system","subtype":"init","cwd":"%s","session_id":"fixture-native","apiKeySource":"none"}\n' "$PWD"
case " $* " in
*" --no-session-persistence "*) tail -n +2 "$CREW_CLAUDE_METER_STREAM";;
*)
 head -n 3 "$CREW_CLAUDE_METER_STREAM"
 while [ ! -f "$CREW_CLAUDE_METER_RELEASE" ]; do sleep 0.02; done
 tail -n +4 "$CREW_CLAUDE_METER_STREAM";;
esac
`

func TestClaudeRunMeteringFromHostThroughSyncAndScan(t *testing.T) {
	t.Setenv("CREW_QUOTA_KEYCHAIN", "off")
	worker := filepath.Join(t.TempDir(), "crew-runtime")
	if out, err := exec.Command("go", "build", "-o", worker, "../cmd/crew-runtime").CombinedOutput(); err != nil {
		t.Fatalf("build host: %s (%v)", out, err)
	}
	stream, err := filepath.Abs("testdata/claude-meter-stream.jsonl")
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv("CREW_CLAUDE_METER_STREAM", stream)
	for _, tc := range []struct {
		name, first string
		requestOnly bool
	}{
		{"result-first", "claude-result", false},
		{"log-first", "claude-project-log", false},
		{"log-first-request-key", "claude-project-log", true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			testClaudeMetering(t, worker, tc.first, tc.requestOnly)
		})
	}
}

func testClaudeMetering(t *testing.T, worker, first string, requestOnly bool) {
	ctx, cancel := context.WithTimeout(t.Context(), 15*time.Second)
	defer cancel()
	dir := t.TempDir()
	release := filepath.Join(dir, "release")
	t.Setenv("CREW_CLAUDE_METER_RELEASE", release)
	t.Cleanup(func() { _ = os.WriteFile(release, nil, 0600) })
	program := filepath.Join(dir, "fixture-claude")
	if err := os.WriteFile(program, []byte(claudeMeterProgram), 0700); err != nil {
		t.Fatal(err)
	}
	const project, channel, native, employee = "project-daily", "channel-local", "fixture-native", "employee-dev"
	c := execution.Channel{ID: channel, AppID: "claude", Kind: "subscription", CredentialRef: "os-profile:claude-default", Executable: program}
	cat, err := execution.ClaudeCandidates(ctx, c)
	if err != nil {
		t.Fatal(err)
	}
	machine := filepath.Join(dir, "machine")
	store, err := domain.OpenWithVerifier(machine, func(ctx context.Context, req domain.ChannelProbeRequest) (domain.ChannelProbeResult, error) {
		p, err := execution.VerifyClaudeModel(ctx, c, req.CandidateScope, req.ModelValue)
		if err != nil {
			t.Logf("fixture probe: %v", err)
			return domain.ChannelProbeResult{}, err
		}
		i := p.Installation
		return domain.ChannelProbeResult{Connection: p.Connection, AuthMethod: p.AuthMethod, Models: p.Models, ModelEvidenceScope: p.ModelEvidenceScope,
			Route: &domain.VerifiedRoute{ExecutablePath: i.Path, ExecutableVersion: i.Version, ProviderScope: i.ProviderScope, Fingerprint: i.Fingerprint}}, nil
	})
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()

	type obj = map[string]any
	call := func(m obj) {
		t.Helper()
		wire, _ := json.Marshal(m)
		if out, err := store.Call(ctx, wire); err != nil || !bytes.Contains(out, []byte(`"ok":true`)) {
			t.Fatalf("%s: %s (%v)", m["op"], out, err)
		}
	}
	readFixture := func(name string) []obj {
		t.Helper()
		raw, err := os.ReadFile("../../contracts/examples/" + name + ".jsonl")
		if err != nil {
			t.Fatal(err)
		}
		var requests []obj
		for _, line := range bytes.Split(raw, []byte("\n")) {
			var m obj
			if json.Unmarshal(line, &m) == nil && m["kind"] == "request" {
				requests = append(requests, m)
			}
		}
		return requests
	}
	begin := time.Now().UTC().Add(-time.Second)
	for _, m := range readFixture("onboarding") {
		d := m["data"].(obj)
		switch m["request_id"] {
		case "connect-main":
			d["app_id"], d["credential_ref"], d["candidate_scope"], d["model_value"] = c.AppID, c.CredentialRef, cat.CandidateScope, "alias"
		case "make-controller", "hire-developer":
			cfg := d["config"].(obj)
			cfg["model"], cfg["harness"], cfg["channel_id"] = "fixture-primary", "claude", channel
		case "create-daily":
		default:
			continue
		}
		call(m)
	}
	if rows, err := store.ReadResourceHistory(ctx, project, begin.Format(time.RFC3339Nano), time.Now().UTC().Format(time.RFC3339Nano), 1<<30); err != nil || len(rows) != 0 {
		t.Fatalf("verification probe wrote usage or quota: %s (%v)", rows, err)
	}

	var run string
	for _, m := range readFixture("fixed") {
		d := m["data"].(obj)
		d["project_id"] = project
		switch m["op"] {
		case "goal.record":
			call(m)
		case "task.plan":
			task := d["task"].(obj)
			task["project_id"], task["employee_id"] = project, employee
			ws := task["workspace"].(obj)
			ws["root"], ws["branch"], ws["target_branch"] = t.TempDir(), nil, nil
			call(m)
		case "execution.dispatch":
			if d["step"].(obj)["id"] == "step-work" {
				d["employee_id"] = employee
				run = d["execution_id"].(string)
				wire, _ := json.Marshal(m)
				if out, err := Dispatch(ctx, store, machine, worker, wire); err != nil || !bytes.Contains(out, []byte(`"ok":true`)) {
					t.Fatalf("dispatch: %s (%v)", out, err)
				}
			}
		}
		if run != "" {
			break
		}
	}
	if run == "" {
		t.Fatal("missing fixture dispatch")
	}
	root := rootFor(machine, project)
	wait := func(check func(execution.Snapshot) bool) {
		t.Helper()
		for ctx.Err() == nil {
			s, err := execution.Observe(root, run, nil)
			if err != nil || s.State == "failed" {
				t.Fatalf("observe: %s %s (%v)", s.State, s.FailureCode, err)
			}
			if check(s) {
				return
			}
			time.Sleep(20 * time.Millisecond)
		}
		t.Fatal(ctx.Err())
	}
	wait(func(s execution.Snapshot) bool {
		return s.Session == native && len(s.Events) > 0 && s.Events[len(s.Events)-1].Type == "assistant"
	})
	roots := usagescan.HomeRoots(t.TempDir())
	path := filepath.Join(roots.ClaudeProjects, "fixture-project", native+".jsonl")
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		t.Fatal(err)
	}
	raw, err := os.ReadFile("testdata/claude-meter-log.jsonl")
	if err != nil {
		t.Fatal(err)
	}
	if requestOnly {
		// The undated log can only match the result through requestId.
		raw = bytes.ReplaceAll(raw, []byte("msg-fixture-meter"), []byte("msg-scan-different"))
	}
	if err := os.WriteFile(path, raw, 0600); err != nil {
		t.Fatal(err)
	}
	scan := func(want int) {
		t.Helper()
		stats, err := usagescan.Scan(ctx, store, roots)
		if err != nil || stats.Imported != want || stats.Sources.Claude.Errors != 0 {
			t.Fatalf("scanner: %+v (%v)", stats, err)
		}
	}
	if first == "claude-project-log" {
		scan(1)
	}
	if err := os.WriteFile(release, nil, 0600); err != nil {
		t.Fatal(err)
	}
	wait(func(s execution.Snapshot) bool { return s.State == "delivered" })
	for range 2 {
		if err := Sync(ctx, store, root, run); err != nil {
			t.Fatal(err)
		}
		scan(0)
	}
	rows, err := store.ReadResourceHistory(ctx, project, begin.Format(time.RFC3339Nano), time.Now().UTC().Format(time.RFC3339Nano), 1<<30)
	if err != nil {
		t.Fatal(err)
	}
	var used int
	for _, row := range rows {
		if bytes.Contains(row, []byte(`"source":"claude-result"`)) {
			used++
			if !bytes.Contains(row, []byte(`"input_semantics":"excludes_cache"`)) ||
				!bytes.Contains(row, []byte(`"execution_id":"`+run+`"`)) || bytes.Contains(row, []byte(`"fresh_input":999`)) {
				t.Fatalf("incorrect result usage: %s", row)
			}
		}
	}
	if want := first == "claude-result"; len(rows) != 1+used || (used == 2) != want || !want && used != 0 {
		t.Fatalf("wrong history for %s: %s", first, rows)
	}
	quota, err := store.QuotaDisplayHistory(ctx, project, channel, begin, time.Now())
	if err != nil || len(quota) != 1 || quota[0].Remaining != .75 || quota[0].Source != "stream-json" {
		t.Fatalf("passive quota: %+v (%v)", quota, err)
	}

	runDir := filepath.Join(root, run)
	db, err := filepath.Glob(filepath.Join(machine, "crew-v1", "control.sqlite3*"))
	if err != nil || len(db) == 0 {
		t.Fatal("fixture database unavailable")
	}
	err = filepath.WalkDir(runDir, func(path string, d os.DirEntry, err error) error {
		if err == nil && d.Type().IsRegular() {
			db = append(db, path)
		}
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	for _, path := range db {
		raw, err := os.ReadFile(path)
		if err != nil || bytes.Contains(raw, []byte("fake-meter-secret")) || bytes.Contains(raw, []byte("fixture-email@example.invalid")) {
			t.Fatalf("native secret or email in %s (%v)", filepath.Base(path), err)
		}
	}
}

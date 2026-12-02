package domain

import (
	"bytes"
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"sync"
	"testing"
)

func nativeFixture(t *testing.T, name string) ChannelProbeResult {
	t.Helper()
	data := []byte("#!/bin/sh\n# " + name + "\nexit 0\n")
	path := filepath.Join(t.TempDir(), "native tool")
	if err := os.WriteFile(path, data, 0700); err != nil {
		t.Fatal(err)
	}
	return ChannelProbeResult{Connection: "verified", AuthMethod: "native login", Models: []string{"fixture-model", "fixture-model-alt"}, Route: &VerifiedRoute{ProviderScope: "account-" + name, ExecutablePath: path, ExecutableVersion: name, Fingerprint: hash(data)}}
}
func constantProbe(p ChannelProbeResult) ChannelVerifier {
	return func(context.Context, ChannelProbeRequest) (ChannelProbeResult, error) { return p, nil }
}
func channelSnapshot(t *testing.T, s *Store) object {
	t.Helper()
	return call(t, s, byID(t, "choose-model"), "").Data["channels"].([]any)[0].(object)
}
func TestBindingMigrationRepairAndFileReplacement(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	first := nativeFixture(t, "first")
	s := openStore(t, dir, constantProbe(first))
	initializeTeam(t, s)
	original, err := s.Call(ctx, byID(t, "connect-main"))
	if err != nil {
		t.Fatal(err)
	}
	if _, err = s.db.Exec("ALTER TABLE executions DROP COLUMN duty_prompt_mode; DROP TABLE channel_bindings; PRAGMA user_version=3"); err != nil {
		t.Fatal(err)
	}
	if err = s.Close(); err != nil {
		t.Fatal(err)
	}
	offline := openStore(t, dir, nil)
	ch := channelSnapshot(t, offline)
	if ch["binding_status"] != "needs_verification" || ch["binding_revision"] != float64(0) || ch["models"] != nil || ch["connection"] != "unknown" {
		t.Fatal(ch)
	}
	_, err = offline.ChannelBinding(ctx, "channel-local")
	assertCode(t, err, "unavailable")
	assertCode(t, offline.WithDispatchAdmission(ctx, proj, worker, "channel-local", func() error { t.Fatal("unverified launch"); return nil }), "unavailable")
	if got, err := offline.Call(ctx, byID(t, "connect-main")); err != nil || !bytes.Equal(original, got) {
		t.Fatal("lost legacy receipt", err)
	}
	bad := first
	r := *first.Route
	r.Fingerprint = hash([]byte("not this executable"))
	bad.Route = &r
	reverify := payload(t, "verify-channel", "channel.reverify", reverifyArgs{ID: "channel-local", Expected: 0})
	call(t, openStore(t, dir, constantProbe(bad)), reverify, "unavailable")
	r.Fingerprint = first.Route.Fingerprint
	r.ProviderScope = ""
	call(t, openStore(t, dir, constantProbe(bad)), reverify, "unavailable")
	if got := channelSnapshot(t, offline)["binding_revision"]; got != float64(0) {
		t.Fatal(got)
	}
	good := openStore(t, dir, constantProbe(first))
	if got := call(t, good, reverify, ""); got.Data["target_id"] != "channel-local" {
		t.Fatal(got)
	}
	b, err := offline.ChannelBinding(ctx, "channel-local")
	if err != nil || b.Revision != 1 || b.ExecutablePath != first.Route.ExecutablePath || b.CredentialRef != "os-profile:fixture-local" || b.AuthMethod != first.AuthMethod || b.VerifiedAt == "" || !reflect.DeepEqual(b.Models, first.Models) {
		t.Fatal(b, err)
	}
	old, err := good.Call(ctx, reverify)
	if err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(first.Route.ExecutablePath, []byte("#!/bin/sh\nexit 7\n"), 0700); err != nil {
		t.Fatal(err)
	}
	_, err = offline.ChannelBinding(ctx, "channel-local")
	assertCode(t, err, "unavailable")
	if got := channelSnapshot(t, offline); got["binding_status"] != "needs_verification" || got["binding_revision"] != float64(1) {
		t.Fatal(got)
	}
	replay, err := offline.Call(ctx, reverify)
	if err != nil || !bytes.Equal(old, replay) {
		t.Fatal("offline replay changed", err)
	}
	call(t, good, payload(t, "stale", "channel.reverify", reverifyArgs{ID: "channel-local", Expected: 0}), "revision_conflict")
	call(t, good, payload(t, "fake-route", "channel.reverify", object{"channel_id": "channel-local", "expected_revision": 1, "provider_scope": "wire-claim"}), "invalid_request")
}
func TestReverifyPinsActiveExecutionAndFencesReservedLaunch(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	first, second := nativeFixture(t, "v1"), nativeFixture(t, "v2")
	s := openStore(t, dir, constantProbe(first))
	initializeTeam(t, s)
	g := makeGoal("g", "fixed", "finish")
	putGoal(t, s, "goal", g, 0, "")
	task := makeTask("t", g, dir)
	req(t, s, "plan", "task.plan", object{"project_id": proj, "task": task}, "")
	req(t, s, "start1", "execution.dispatch", dispatchRequest(task, 0, "r1"), "")
	claim, err := s.ClaimExecution(ctx, proj, "r1", "host")
	if err != nil || !claim.Fresh {
		t.Fatal(claim, err)
	}
	if err = s.WithExecutionAdmission(ctx, proj, "r1", "host", func() error { return nil }); err != nil {
		t.Fatal(err)
	}
	updated := openStore(t, dir, constantProbe(second))
	req(t, updated, "change", "channel.reverify", reverifyArgs{ID: "channel-local", Expected: 1}, "")
	b := SessionBinding{ProjectID: proj, ExecutionID: "r1", EmployeeID: worker, SessionID: "s1", RunnerID: "host", Harness: "codex", ProviderScope: second.Route.ProviderScope, NativeID: "job", UpstreamRef: "real:job"}
	assertCode(t, s.BindSession(ctx, b), "revision_conflict")
	b.ProviderScope = first.Route.ProviderScope
	if err = s.BindSession(ctx, b); err != nil {
		t.Fatal(err)
	}
	if err = s.RecordExecutionState(ctx, fact(t, "fail", "host", object{"execution_id": "r1", "state": "failed", "detail": "fixture closed", "evidence": []evidence{}})); err != nil {
		t.Fatal(err)
	}
	args := dispatchRequest(task, 0, "r2")
	args.Previous = ptr("r1")
	req(t, s, "start2", "execution.dispatch", args, "")
	for i, id := range []string{"r1", "r2"} {
		d, err := s.ExecutionIntent(ctx, proj, id)
		want := []ChannelProbeResult{first, second}[i]
		if err != nil || d.EmployeeID != worker || d.ConfigRevision != 1 || d.ChannelRevision != i+1 || d.Binding.Revision != i+1 || d.Binding.ProviderScope != want.Route.ProviderScope || d.Binding.ExecutableVersion != want.Route.ExecutableVersion || d.Binding.Fingerprint != want.Route.Fingerprint {
			t.Fatal(d, err)
		}
	}
	req(t, updated, "change-again", "channel.reverify", reverifyArgs{ID: "channel-local", Expected: 2}, "")
	_, err = s.ClaimExecution(ctx, proj, "r2", "later")
	assertCode(t, err, "revision_conflict")
}
func TestConcurrentChannelReverification(t *testing.T) {
	dir := t.TempDir()
	f := constantProbe(nativeFixture(t, "one"))
	s1, s2 := openStore(t, dir, f), openStore(t, dir, f)
	call(t, s1, byID(t, "connect-main"), "")
	var wg sync.WaitGroup
	results := make(chan message, 2)
	for i, s := range []*Store{s1, s2} {
		raw := payload(t, []string{"a", "b"}[i], "channel.reverify", reverifyArgs{ID: "channel-local", Expected: 1})
		wg.Add(1)
		go func() {
			defer wg.Done()
			b, err := s.Call(context.Background(), raw)
			if err != nil {
				t.Error(err)
				return
			}
			var m message
			if err = json.Unmarshal(b, &m); err != nil {
				t.Error(err)
				return
			}
			results <- m
		}()
	}
	wg.Wait()
	close(results)
	var ok, stale int
	for m := range results {
		if m.OK {
			ok++
		} else if m.Error != nil && m.Error.Code == "revision_conflict" {
			stale++
		}
	}
	b, err := s1.ChannelBinding(context.Background(), "channel-local")
	if err != nil || b.Revision != 2 || ok != 1 || stale != 1 {
		t.Fatal(b.Revision, err, ok, stale)
	}
}

package domain

import (
	"context"
	"database/sql"
	"encoding/json"
	"testing"
)

func nativeDutyFact(t *testing.T, u PendingUpdate, itemID, eventID string) Fact {
	t.Helper()
	n := u.NativeDelivery
	n.ItemID = itemID
	proof := makeProof("proof-"+eventID, artifact{itemID, n.TurnID}, "observed")
	proof.Source = source{"native", n.NativeSessionID}
	body := update{Execution: u.ExecutionID, Revision: u.Revision, Field: u.Field, Value: u.Value, Status: "effective", Evidence: []evidence{proof}, NativeDelivery: &n}
	return Fact{ProjectID: u.ProjectID, EventID: eventID, SourceKind: "native", SourceRef: n.NativeSessionID, Data: asJSON(t, body)}
}

func liveDutyStore(t *testing.T, dir string) *Store {
	t.Helper()
	ctx := context.Background()
	s := openStore(t, dir, fixtureVerifier)
	initializeTeam(t, s)
	g := makeGoal("g", "fixed", "deliver")
	putGoal(t, s, "goal", g, 0, "")
	job := makeTask("job", g, dir)
	req(t, s, "plan", "task.plan", object{"project_id": proj, "task": job}, "")
	req(t, s, "reserve", "execution.dispatch", dispatchRequest(job, 0, "run"), "")
	if _, err := s.ClaimExecutionWithDutyMode(ctx, proj, "run", "host", DutyPromptLive); err != nil {
		t.Fatal(err)
	}
	if err := s.WithExecutionAdmission(ctx, proj, "run", "host", func() error { return nil }); err != nil {
		t.Fatal(err)
	}
	if err := s.BindSession(ctx, SessionBinding{ProjectID: proj, ExecutionID: "run", EmployeeID: worker, SessionID: "session", RunnerID: "host", Harness: "codex", ProviderScope: "fixture-profile", NativeID: "native-id", UpstreamRef: "pid:1"}); err != nil {
		t.Fatal(err)
	}
	return s
}

func TestDutyReceiptMustMatchNativeSubmission(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	s := liveDutyStore(t, dir)
	send := func(rev int) PendingUpdate {
		t.Helper()
		saveDutyEdit(t, s, rev)
		var sent PendingUpdate
		if err := s.DeliverPendingUpdatesForTurn(ctx, proj, "run", "session", 1, "turn-1", func(u PendingUpdate) error { sent = u; return nil }); err != nil {
			t.Fatal(err)
		}
		want := NativeDutyDelivery{SessionID: "session", NativeSessionID: "native-id", TurnID: "turn-1", DeliveryID: sent.DeliveryID, ValueSHA256: hash([]byte(sent.Value))}
		if sent.Revision != rev || sent.NativeDelivery != want {
			t.Fatal(sent)
		}
		return sent
	}
	first := send(2)
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}
	s = openStore(t, dir, nil)
	for _, tc := range []struct {
		name string
		edit func(*Fact, *update)
	}{
		{"runner-observed-user", func(f *Fact, d *update) {
			f.SourceKind, f.SourceRef = "runner", "host"
			d.Evidence[0].Source = source{"user", "note"}
		}},
		{"only-user-observation", func(_ *Fact, d *update) { d.Evidence[0].Source = source{"user", "note"} }},
		{"unrelated-native-item", func(_ *Fact, d *update) { d.Evidence[0].Artifact.Locator = "unrelated" }},
		{"other-turn", func(_ *Fact, d *update) {
			d.NativeDelivery.TurnID = "turn-2"
			d.Evidence[0].Artifact.Version = "turn-2"
		}},
		{"other-crew-session", func(_ *Fact, d *update) { d.NativeDelivery.SessionID = "other" }},
		{"other-native-session", func(f *Fact, d *update) {
			f.SourceRef = "other"
			d.NativeDelivery.NativeSessionID = "other"
			d.Evidence[0].Source.Ref = "other"
		}},
		{"other-delivery", func(_ *Fact, d *update) { d.NativeDelivery.DeliveryID = "other" }},
		{"different-echo", func(_ *Fact, d *update) { d.NativeDelivery.ValueSHA256 = hash([]byte("unrelated input")) }},
		{"different-value", func(_ *Fact, d *update) { d.Value = "another duty" }},
		{"other-revision", func(_ *Fact, d *update) { d.Revision++ }},
		{"other-execution", func(_ *Fact, d *update) { d.Execution = "other" }},
		{"only-submission-id", func(_ *Fact, d *update) { d.NativeDelivery.ItemID = "" }},
		{"missing-native-receipt", func(_ *Fact, d *update) { d.NativeDelivery = nil }},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f := nativeDutyFact(t, first, "item-1", "wrong-"+tc.name)
			var body update
			if err := json.Unmarshal(f.Data, &body); err != nil {
				t.Fatal(err)
			}
			tc.edit(&f, &body)
			f.Data = asJSON(t, body)
			if err := s.RecordUpdateReceipt(ctx, "config.sync", f); err == nil {
				t.Fatal("unrelated evidence marked the update effective")
			}
		})
	}
	rows := view(t, s)["execution_updates"].([]any)
	if len(rows) != 1 || rows[0].(object)["data"].(object)["status"] != "submitted" {
		t.Fatal(rows)
	}
	f := nativeDutyFact(t, first, "item-1", "confirmed")
	for i := 0; i < 2; i++ {
		if err := s.RecordUpdateReceipt(ctx, "config.sync", f); err != nil {
			t.Fatal(err)
		}
	}
	second := send(3)
	if err := s.RecordUpdateReceipt(ctx, "config.sync", nativeDutyFact(t, second, "item-1", "reused")); err == nil {
		t.Fatal("one native item confirmed two different duties")
	}
	if err := s.RecordUpdateReceipt(ctx, "config.sync", nativeDutyFact(t, second, "item-2", "second")); err != nil {
		t.Fatal(err)
	}
	for _, row := range view(t, s)["execution_updates"].([]any) {
		d := row.(object)["data"].(object)
		if d["status"] != "effective" || d["native_delivery"].(object)["turn_id"] != "turn-1" {
			t.Fatal(d)
		}
	}
}

func TestUntargetedDutySubmissionAndHistoricalReceipt(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	s := liveDutyStore(t, dir)
	saveDutyEdit(t, s, 2)
	var u PendingUpdate
	if err := s.DeliverPendingUpdates(ctx, proj, "run", "session", 1, func(v PendingUpdate) error { u = v; return nil }); err != nil {
		t.Fatal(err)
	}
	u.NativeDelivery = NativeDutyDelivery{SessionID: "session", NativeSessionID: "native-id", TurnID: "later-turn", DeliveryID: u.DeliveryID, ValueSHA256: hash([]byte(u.Value))}
	assertCode(t, s.RecordUpdateReceipt(ctx, "config.sync", nativeDutyFact(t, u, "later-item", "later")), "revision_conflict")
	if view(t, s)["execution_updates"].([]any)[0].(object)["data"].(object)["status"] != "submitted" {
		t.Fatal("untargeted submission was upgraded")
	}
	// Recreate a receipt committed by the previous version under its original identity.
	old := fact(t, "historic", "host", update{"run", 2, "duty_prompt", u.Value, "effective", []evidence{makeProof("old-proof", artifact{"old", "turn"}, "observed")}, nil})
	err := s.transaction(ctx, func(tx *sql.Tx) error {
		if err := appendFact(ctx, tx, "config.sync", old); err != nil {
			return err
		}
		return indexUpdate(ctx, tx, proj, "run", "config.sync", "duty_prompt", 2, old.EventID, old.Data)
	})
	if err != nil {
		t.Fatal(err)
	}
	s.Close()
	s = openStore(t, dir, nil)
	before := view(t, s)
	if err := s.RecordUpdateReceipt(ctx, "config.sync", old); err != nil {
		t.Fatal(err)
	}
	after := view(t, s)
	if before["through_seq"] != after["through_seq"] || !sameJSON(before["execution_updates"], after["execution_updates"]) {
		t.Fatal("historical replay emitted or rewrote a receipt")
	}
}

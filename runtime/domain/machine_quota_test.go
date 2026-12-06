package domain

import (
	"testing"
	"time"

	q "crew.local/runtime/internal/quotareading"
)

func TestMachineQuotaHistoryRetentionAndReplay(t *testing.T) {
	s := monitorOpen(t, t.TempDir())
	ctx := t.Context()
	target := NewMachineQuotaTarget("claude", "")
	at := time.Date(2026, 7, 2, 0, 0, 0, 0, time.UTC)
	for i, fraction := range []float64{.72, .22, .59} {
		batch := QuotaDisplayBatch(target.ChannelID, "web", "", "", at.Add(time.Duration(i)*time.Minute),
			[]q.Window{q.Remaining("five_hour", "Five hours", fraction, nil)})
		for range 2 {
			if err := s.RecordManualDisplay(ctx, target.ManualDisplayTarget, batch, nil); err != nil {
				t.Fatal(err)
			}
		}
	}
	req := MVPRequest{Op: MVPQuotaHistoryOp, Data: []byte(`{"channel_id":"claude","from":"2026-07-02T00:00:00Z","to":"2026-07-02T00:03:00Z"}`)}
	read := func() []QuotaReading {
		t.Helper()
		got, err := s.CallMVP(ctx, req, nil)
		if err != nil || !got.OK {
			t.Fatalf("machine history: %+v (%v)", got, err)
		}
		return got.Data.(object)["readings"].([]QuotaReading)
	}
	if got := read(); len(got) != 3 {
		t.Fatalf("duplicate or missing successful samples: %+v", got)
	}
	if err := s.CompactQuotaDisplay(ctx, at.AddDate(0, 0, 91)); err != nil {
		t.Fatal(err)
	}
	if got := read(); len(got) != 2 || got[0].Remaining != .22 || got[1].Remaining != .59 {
		t.Fatalf("machine history lost hourly minimum or latest: %+v", got)
	}
	if got := monitorScalar[int](t, s.db, "SELECT count(*) FROM events"); got != 0 {
		t.Fatalf("machine quota created %d project events", got)
	}
}

func TestProjectQuotaSettingsAndSharedProviderBlock(t *testing.T) {
	f := newTaskEventFixture(t)
	channel := mvpChannel(f.project, "codex")
	machine := NewMachineQuotaTarget("codex", "")
	at := time.Date(2026, 7, 2, 0, 0, 0, 0, time.UTC)
	blocked := QuotaDisplayBatch(machine.ChannelID, "web", "", "tos_blocked", at, nil)
	if err := f.store.RecordManualDisplay(f.ctx, machine.ManualDisplayTarget, blocked, nil); err != nil {
		t.Fatal(err)
	}
	on := ChannelCollectorSettings{WebReadEnabled: true}
	if err := f.store.SetProjectQuotaSettings(f.ctx, channel, on); err != nil {
		t.Fatal(err)
	}
	if got, err := f.store.MachineCollectorSettings(f.ctx, "codex"); err != nil || !got.WebReadEnabled || got.DisabledReason != nil {
		t.Fatalf("project enable did not clear the shared provider block: %+v (%v)", got, err)
	}

	reason := "user"
	off := ChannelCollectorSettings{DisabledReason: &reason}
	if err := f.store.SetMachineCollectorSettings(f.ctx, "codex", off); err != nil {
		t.Fatal(err)
	}
	if err := f.store.SetProjectQuotaSettings(f.ctx, channel, on); err != nil {
		t.Fatal(err)
	}
	if got, err := f.store.MachineCollectorSettings(f.ctx, "codex"); err != nil || got.WebReadEnabled || got.DisabledReason == nil || *got.DisabledReason != reason {
		t.Fatalf("project enable changed the machine user setting: %+v (%v)", got, err)
	}
}

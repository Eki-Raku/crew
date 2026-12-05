package domain

import (
	"context"
	"encoding/json"
	"reflect"
	"testing"
	"time"
)

func TestMeterFactValidationAndReplay(t *testing.T) {
	ctx := context.Background()
	team := newQuotaTeam(t)
	s := team.store
	team.start(t, "meter-run", worker)
	sample := func() (data, meter, counts, window object) {
		counts = object{"fresh_input": 9007199254740991, "cache_read": 0, "cache_write": nil, "output": 16,
			"input_semantics": "includes_cache", "output_includes_reasoning": true}
		window = object{"id": "weekly", "label": "每周", "group": "subscription", "reset_time": "2026-12-06T03:00:00Z", "reset_offset": "-05:00"}
		meter = object{"source": "codex-rollout", "model": "fixture-model", "binding_revision": 1, "counter_id": "thread-run-total",
			"window": window, "token_breakdown": counts, "sample_offset": "+08:00", "estimate_method": "reconstructed-counter",
			"account_ref": hash([]byte("audit-account@example.invalid"))}
		data = object{"execution_id": "meter-run", "channel_id": "channel-local", "quota_group_id": nil,
			"measure": "tokens", "value": json.Number("1.20e2"), "unit": "tokens", "scope": "cumulative", "estimated": true,
			"sampled_at": "2026-01-02T10:00:15Z", "status": "available", "meter": meter}
		return data, meter, counts, window
	}
	data, meter, _, _ := sample()
	f := fact(t, "observed-meter", "host-meter-run", data)
	for range 2 {
		if err := s.RecordResource(ctx, "meter-run", f); err != nil {
			t.Fatal(err)
		}
	}
	var body json.RawMessage
	if err := s.db.QueryRow("SELECT CAST(body AS BLOB) FROM events WHERE project_id=? AND event_id=?", proj, f.EventID).Scan(&body); err != nil {
		t.Fatal(err)
	}
	var recorded struct{ Data json.RawMessage }
	var want, got object
	if err := json.Unmarshal(body, &recorded); err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(f.Data, &want); err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(recorded.Data, &got); err != nil || !reflect.DeepEqual(got, want) {
		t.Fatalf("resource data changed: got %s, want %s (%v)", recorded.Data, f.Data, err)
	}
	meter["counter_id"] = "new-native-counter"
	changed := fact(t, f.EventID, f.SourceRef, data)
	assertCode(t, s.RecordResource(ctx, "meter-run", changed), "idempotency_conflict")

	for _, tt := range []struct {
		name string
		edit func(object, object, object, object)
	}{
		{"legacy model and window", func(d, _, _, _ object) { d["model"], d["valid_until"] = "fixture-model", "2026-12-06T03:00:00Z" }},
		{"legacy model", func(d, _, _, _ object) { d["model"] = "fixture-model" }},
		{"legacy window", func(d, _, _, _ object) { d["valid_until"] = "2026-12-06T03:00:00Z" }},
		{"null meter", func(d, _, _, _ object) { d["meter"] = nil }},
		{"missing source", func(_, m, _, _ object) { delete(m, "source") }},
		{"missing counter", func(_, m, _, _ object) { delete(m, "counter_id") }},
		{"missing estimate method", func(_, m, _, _ object) { delete(m, "estimate_method") }},
		{"unknown offset", func(_, m, _, _ object) { m["sample_offset"] = "-00:00" }},
		{"null revision", func(_, m, _, _ object) { m["binding_revision"] = nil }},
		{"zero revision", func(_, m, _, _ object) { m["binding_revision"] = 0 }},
		{"unrecognized field", func(_, m, _, _ object) { m["input"] = 2 }},
		{"missing reset time", func(_, _, _, w object) { delete(w, "reset_time") }},
		{"invalid reset offset", func(_, _, _, w object) { w["reset_offset"] = "+25:00" }},
		{"bad token unit", func(d, _, _, _ object) { d["unit"] = "credits" }},
		{"negative tokens", func(d, _, _, _ object) { d["value"] = -1 }},
		{"fractional tokens", func(d, _, _, _ object) { d["value"] = 1.5 }},
		{"fraction rounded to integer", func(d, _, _, _ object) { d["value"] = json.Number("9007199254740990.9") }},
		{"token count overflow", func(d, _, _, _ object) { d["value"] = 9007199254740992 }},
		{"breakdown measure", func(d, _, _, _ object) { d["measure"] = "credits" }},
		{"breakdown scope", func(d, _, _, _ object) { d["scope"] = "remaining" }},
		{"legacy input", func(_, _, b, _ object) { b["input"] = 12 }},
		{"missing breakdown count", func(_, _, b, _ object) { delete(b, "fresh_input") }},
		{"fractional breakdown count", func(_, _, b, _ object) { b["cache_read"] = 0.5 }},
		{"negative breakdown count", func(_, _, b, _ object) { b["cache_write"] = -1 }},
		{"breakdown overflow", func(_, _, b, _ object) { b["output"] = 9007199254740992 }},
		{"input semantics", func(_, _, b, _ object) { b["input_semantics"] = "unknown" }},
		{"reasoning semantics", func(_, _, b, _ object) { b["output_includes_reasoning"] = 2 }},
		{"missing reasoning semantics", func(_, _, b, _ object) { delete(b, "output_includes_reasoning") }},
	} {
		t.Run(tt.name, func(t *testing.T) {
			data, meter, counts, window := sample()
			tt.edit(data, meter, counts, window)
			assertCode(t, s.RecordResource(ctx, "meter-run", fact(t, "invalid-meter", f.SourceRef, data)), "invalid_request")
		})
	}
	for _, tt := range []struct {
		name  string
		value any
		code  string
	}{
		{"unknown", nil, ""}, {"empty", 0, ""}, {"full", 1, ""}, {"fraction", 0.625, ""},
		{"negative", -0.01, "invalid_request"}, {"above full", 1.01, "invalid_request"},
		{"fraction rounded to full", json.Number("1.00000000000000001"), "invalid_request"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			data, meter, _, _ := sample()
			delete(meter, "token_breakdown")
			data["measure"], data["scope"], data["unit"], data["value"] = "quota", "remaining", "fraction", tt.value
			err := s.RecordResource(ctx, "meter-run", fact(t, "window-"+tt.name, f.SourceRef, data))
			if tt.code != "" {
				assertCode(t, err, tt.code)
			} else if err != nil {
				t.Fatal(err)
			}
		})
	}
}

func TestDisplayMeterLeavesQuotaAdmissionAndContinuationUnchanged(t *testing.T) {
	ctx := context.Background()
	team := newQuotaTeam(t)
	s := team.store
	_, exit := team.start(t, "quota-run", worker)
	b, err := s.ChannelBinding(ctx, "channel-local")
	if err != nil {
		t.Fatal(err)
	}
	recordDisplay := func(id, run, channel, status string, value int) {
		t.Helper()
		data := object{"channel_id": channel, "quota_group_id": nil, "measure": "quota", "value": value,
			"unit": "fraction", "scope": "remaining", "sampled_at": utc(), "status": status, "estimated": false,
			"meter": object{"source": "codex-rate-windows", "model": "fixture-model", "window": object{"id": "5h", "label": "5 小时"}}}
		if err := s.RecordResource(ctx, run, fact(t, id, "host-"+run, data)); err != nil {
			t.Fatal(err)
		}
	}
	quotaFact(t, s, "quota-run", "channel-local", "exhausted", "quota", false)
	if err := quotaState(t, s, "quota-run", "waiting_quota"); err != nil {
		t.Fatal(err)
	}
	recordDisplay("display-recovered", "quota-run", "channel-local", "available", 1)
	if group, status, err := quotaAt(ctx, s.db, b, "fixture-model"); err != nil || group != "shared" || status != "exhausted" {
		t.Fatalf("shared permit changed: %q, %q, %v", group, status, err)
	}
	if id, err := s.ReserveQuotaContinuation(ctx, exit); err != nil || id != "" {
		t.Fatalf("display meter reserved a successor: %q, %v", id, err)
	}
	assertCode(t, s.WithDispatchAdmission(ctx, proj, "sibling", "sibling", func() error {
		t.Fatal("display meter released an exhausted permit")
		return nil
	}), "ineligible")

	team.addNamedQuotaEmployee(t, "named-api", "api")
	team.start(t, "named-run", "named-api")
	named, err := s.ChannelBinding(ctx, "named-api")
	if err != nil {
		t.Fatal(err)
	}
	at := time.Now().UTC()
	permit := providerSample("named-run", "named-api", "available", at, at.Add(time.Hour))
	if err := providerFact(t, s, "verified-permit", permit); err != nil {
		t.Fatal(err)
	}
	recordDisplay("display-exhausted", "named-run", "named-api", "exhausted", 0)
	assertProviderQuota(t, s, named, permit.Model, "available")
}

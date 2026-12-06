package domain

import (
	"context"
	"testing"
	"time"
)

// Use the same provider reference on multiple connections deliberately.
func (team quotaTeam) addNamedQuotaEmployee(t *testing.T, id, kind string) {
	t.Helper()
	ch := channelArgs{ID: id, App: "codex", Kind: kind, Ref: "codex-provider:fixture", Enabled: true}
	req(t, team.store, "connect-"+id, "channel.connect", ch, "")
	req(t, team.store, "hire-"+id, "employee.hire", employeeArgs{proj, id, "pos-coordinator", id, config{1, "fixture-model", "codex", id, "verify", ""}, source{"user", "hire-" + id}, executionGroup}, "")
}

func providerSample(run, channel, status string, at, until time.Time) resourceSample {
	return resourceSample{Execution: run, Channel: channel, Model: "fixture-model", Measure: "quota", Scope: "remaining",
		Status: status, Unit: "permission", At: at.UTC().Format(time.RFC3339Nano), Until: until.UTC().Format(time.RFC3339Nano)}
}

func providerFact(t *testing.T, s *Store, id string, a resourceSample) error {
	t.Helper()
	return s.RecordResource(context.Background(), a.Execution, fact(t, id, "host-"+a.Execution, a))
}

func assertProviderQuota(t *testing.T, s *Store, b ChannelBinding, model, want string) {
	t.Helper()
	group, state, err := quotaAt(context.Background(), s.db, b, model)
	if err != nil || group != "" || state != want {
		t.Fatalf("%s/%d model %q: got %q (%q), want %q: %v", b.ChannelID, b.Revision, model, state, group, want, err)
	}
}

func TestNamedProviderQuotaFactIdentityAndExpiry(t *testing.T) {
	ctx := context.Background()
	team := newQuotaTeam(t)
	s := team.store
	team.addNamedQuotaEmployee(t, "api", "api")
	team.addNamedQuotaEmployee(t, "other", "relay")
	_, meter := team.start(t, "meter", "api")
	in, err := s.ExecutionIntent(ctx, proj, meter.ExecutionID)
	if err != nil {
		t.Fatal(err)
	}
	b := in.Binding
	at := time.Now().UTC()
	first := providerSample("meter", "api", "available", at, at.Add(time.Hour))
	for _, mutate := range []func(*resourceSample){
		func(a *resourceSample) { a.Until = "" },
		func(a *resourceSample) { a.Model = "" },
		func(a *resourceSample) { a.Until = a.At },
		func(a *resourceSample) { a.Group = ptr("artificial") },
		func(a *resourceSample) { a.Estimated = true },
		func(a *resourceSample) { a.Measure = "tokens" },
	} {
		bad := first
		mutate(&bad)
		assertCode(t, providerFact(t, s, "invalid", bad), "invalid_request")
	}
	for _, mutate := range []func(*resourceSample){
		func(a *resourceSample) { a.Model = "fixture-model-alt" },
		func(a *resourceSample) { a.Channel = "other" },
		func(a *resourceSample) { a.At = at.Add(-time.Hour).Format(time.RFC3339Nano) },
	} {
		bad := first
		mutate(&bad)
		assertCode(t, providerFact(t, s, "wrong-origin", bad), "revision_conflict")
	}
	// A historical unscoped receipt cannot populate a named provider or shared pool.
	quotaFact(t, s, "meter", "api", "available", "quota", false)
	assertProviderQuota(t, s, b, first.Model, "unknown")
	if err := providerFact(t, s, "first", first); err != nil {
		t.Fatal(err)
	}
	assertProviderQuota(t, s, b, first.Model, "available")
	assertProviderQuota(t, s, b, "", "unknown")
	assertProviderQuota(t, s, b, "fixture-model-alt", "unknown")
	other, err := s.ChannelBinding(ctx, "other")
	if err != nil {
		t.Fatal(err)
	}
	assertProviderQuota(t, s, other, first.Model, "unknown")

	now := time.Now().UTC()
	expired := providerSample("meter", "api", "available", now, now.Add(time.Nanosecond))
	if err := providerFact(t, s, "short-window", expired); err != nil {
		t.Fatal(err)
	}
	assertProviderQuota(t, s, b, first.Model, "unknown")
	// Re-reading after expiry with a fresh event ID or an extended deadline
	// must not make either the expired sample or the prior long window usable.
	late := expired
	late.Until = now.Add(time.Hour).Format(time.RFC3339Nano)
	for _, retry := range []struct {
		id     string
		sample resourceSample
	}{
		{"short-window", expired}, {"reread", late}, {"old-replayed", first},
	} {
		if err := providerFact(t, s, retry.id, retry.sample); err != nil {
			t.Fatal(err)
		}
	}
	assertProviderQuota(t, openStore(t, team.dir, nil), b, first.Model, "unknown")

	now = time.Now().UTC()
	fresh := providerSample("meter", "api", "available", now, now.Add(time.Hour))
	if err := providerFact(t, s, "fresh", fresh); err != nil {
		t.Fatal(err)
	}
	assertProviderQuota(t, s, b, first.Model, "available")
	now = time.Now().UTC()
	unknown := providerSample("meter", "api", "unknown", now, now.Add(time.Hour))
	if err := providerFact(t, s, "uncertain", unknown); err != nil {
		t.Fatal(err)
	}
	assertProviderQuota(t, s, b, first.Model, "unknown")
	unknown.Status = "exhausted"
	if err := providerFact(t, s, "contradictory-same-time", unknown); err != nil {
		t.Fatal(err)
	}
	assertProviderQuota(t, s, b, first.Model, "unknown")
}

func TestNamedProviderQuotaHandoffUsesCurrentModelAndWindow(t *testing.T) {
	for _, kind := range []string{"api", "relay"} {
		t.Run(kind, func(t *testing.T) {
			ctx := context.Background()
			team := newQuotaTeam(t)
			s := team.store
			team.addNamedQuotaEmployee(t, kind, kind)
			_, meter := team.start(t, "meter", kind)
			if err := quotaState(t, s, meter.ExecutionID, "exited"); err != nil {
				t.Fatal(err)
			}
			_, old := team.start(t, "original", worker)
			quotaFact(t, s, old.ExecutionID, "channel-local", "exhausted", "quota", false)
			quotaPolicy(t, s, "wait", "find_employee")
			if err := quotaState(t, s, old.ExecutionID, "waiting_quota"); err != nil {
				t.Fatal(err)
			}
			prepare := func(want string) {
				t.Helper()
				got, err := s.PrepareQuotaHandoff(ctx, proj, old.ExecutionID, []string{kind})
				if err != nil || got != want {
					t.Fatalf("prepare %q, want %q: %v", got, want, err)
				}
			}
			reserve := func(want bool) string {
				t.Helper()
				got, err := s.ReserveQuotaContinuation(ctx, old)
				if err != nil || (got != "") != want {
					t.Fatalf("reserve %q, want successor=%t: %v", got, want, err)
				}
				return got
			}
			prepare("")
			at := time.Now().UTC()
			sample := providerSample(meter.ExecutionID, kind, "available", at, at.Add(time.Hour))
			if err := providerFact(t, s, "known", sample); err != nil {
				t.Fatal(err)
			}
			prepare(kind)
			setModel := func(rev int, model string) {
				req(t, s, "config-"+model, "employee.configure", object{"employee_id": kind, "expected_revision": rev,
					"config": config{rev + 1, model, "codex", kind, "verify", ""}}, "")
			}
			setModel(1, "fixture-model-alt")
			prepare("")
			reserve(false)
			setModel(2, "fixture-model")
			prepare(kind)
			req(t, s, "disable", "channel.enable", object{"channel_id": kind, "enabled": false}, "")
			prepare("")
			reserve(false)
			req(t, s, "enable", "channel.enable", object{"channel_id": kind, "enabled": true}, "")
			next := reserve(true)
			if _, err := s.ClaimExecution(ctx, proj, next, "next-host"); err != nil {
				t.Fatal(err)
			}
			launch := func() error { t.Fatal("launched on withdrawn, expired or rebound evidence"); return nil }
			at = time.Now().UTC()
			if err := providerFact(t, s, "withdrawn", providerSample(meter.ExecutionID, kind, "unknown", at, at.Add(time.Minute))); err != nil {
				t.Fatal(err)
			}
			reserve(false)
			assertCode(t, s.WithExecutionAdmission(ctx, proj, next, "next-host", launch), "ineligible")
			// A newer available sample with an expired window still cannot launch.
			at = time.Now().UTC()
			ended := providerSample(meter.ExecutionID, kind, "available", at, at.Add(time.Nanosecond))
			if err := providerFact(t, s, "ended", ended); err != nil {
				t.Fatal(err)
			}
			reserve(false)

			assertCode(t, s.WithExecutionAdmission(ctx, proj, next, "next-host", launch), "ineligible")
			req(t, s, "rebind", "channel.reverify", reverifyArgs{ID: kind, Expected: 1}, "")
			at = time.Now().UTC()
			if err := providerFact(t, s, "late-old-binding", providerSample(meter.ExecutionID, kind, "available", at, at.Add(time.Hour))); err != nil {
				t.Fatal(err)
			}
			reserve(false)
			assertCode(t, s.WithExecutionAdmission(ctx, proj, next, "next-host", launch), "revision_conflict")
		})
	}
}

func TestNamedProviderQuotaOriginAndSuccessfulLaunch(t *testing.T) {
	ctx := context.Background()
	team := newQuotaTeam(t)
	s := team.store
	team.addNamedQuotaEmployee(t, "source", "api")
	team.addNamedQuotaEmployee(t, "target", "relay")
	_, target := team.start(t, "target-meter", "target")
	at := time.Now().UTC()
	if err := providerFact(t, s, "target-window", providerSample(target.ExecutionID, "target", "available", at, at.Add(time.Hour))); err != nil {
		t.Fatal(err)
	}
	if err := quotaState(t, s, target.ExecutionID, "exited"); err != nil {
		t.Fatal(err)
	}
	_, source := team.start(t, "source-run", "source")
	at = time.Now().UTC()
	if err := providerFact(t, s, "source-window", providerSample(source.ExecutionID, "source", "exhausted", at, at.Add(time.Hour))); err != nil {
		t.Fatal(err)
	}
	quotaPolicy(t, s, "wait", "find_employee")
	if err := quotaState(t, s, source.ExecutionID, "waiting_quota"); err != nil {
		t.Fatal(err)
	}
	req(t, s, "disable-source", "channel.enable", object{"channel_id": "source", "enabled": false}, "")
	if next, err := s.ReserveQuotaContinuation(ctx, source); err != nil || next != "" {
		t.Fatal("borrowed disabled origin's exhaustion", next, err)
	}
	req(t, s, "enable-source", "channel.enable", object{"channel_id": "source", "enabled": true}, "")
	next, err := s.ReserveQuotaContinuation(ctx, source)
	if err != nil || next == "" {
		t.Fatal(next, err)
	}
	in, err := s.ExecutionIntent(ctx, proj, next)
	if err != nil || !in.AutomaticQuotaHandoff || in.EmployeeID != "target" || in.Model != "fixture-model" {
		t.Fatal(in, err)
	}
	if _, err = s.ClaimExecution(ctx, proj, next, "next-host"); err != nil {
		t.Fatal(err)
	}
	launched := false
	if err = s.WithExecutionAdmission(ctx, proj, next, "next-host", func() error { launched = true; return nil }); err != nil || !launched {
		t.Fatal("eligible native quota handoff did not launch", err)
	}
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}
	reopened := openStore(t, team.dir, nil)
	replay, err := reopened.ReserveQuotaContinuation(ctx, source)
	if replay != next || err != nil {
		t.Fatal("reopen changed successor", replay, next, err)
	}
	err = reopened.WithExecutionAdmission(ctx, proj, next, "next-host", func() error { t.Fatal("launched twice after reopen"); return nil })
	if err == nil {
		t.Fatal("replayed launch admitted")
	}
}

func TestNamedProviderQuotaUpgradePreservesSubscriptionHistory(t *testing.T) {
	team := newQuotaTeam(t)
	s := team.store
	team.start(t, "original", worker)
	quotaFact(t, s, "original", "channel-local", "exhausted", "quota", false)
	team.addNamedQuotaEmployee(t, "api", "api")
	if _, err := s.db.Exec("INSERT INTO quota_samples VALUES(?,?,?,?,?,?,?)", proj, "unscoped-api", "api", 1, "shared", instantKey(utc()), "available"); err != nil {
		t.Fatal(err)
	}
	if _, err := s.db.Exec("DROP TABLE provider_quota_samples; PRAGMA user_version=7"); err != nil {
		t.Fatal(err)
	}
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}
	s = openStore(t, team.dir, nil)
	if ch := channelSnapshot(t, s); ch["quota_status"] != "exhausted" || ch["quota_group_id"] != "shared" {
		t.Fatal(ch)
	}
	var count int
	if err := s.db.QueryRow("SELECT count(*) FROM provider_quota_samples").Scan(&count); err != nil || count != 0 {
		t.Fatal(count, err)
	}
}

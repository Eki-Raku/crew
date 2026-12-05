package domain

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"reflect"
	"slices"
	"testing"
)

func claudeConnect(scope, value string) channelArgs {
	return channelArgs{ID: "channel-claude", App: "claude", Kind: "subscription", Ref: "os-profile:claude-default", Enabled: true, CandidateScope: scope, ModelValue: value}
}

func claudeReverify(rev int, scope, value string) reverifyArgs {
	return reverifyArgs{ID: "channel-claude", Expected: rev, CandidateScope: scope, ModelValue: value}
}

func assertClaudeCatalog(t *testing.T, s *Store, revision int, models ...string) {
	t.Helper()
	b, err := s.ChannelBinding(context.Background(), "channel-claude")
	if err != nil || b.Revision != revision || !slices.Equal(b.Models, models) {
		t.Fatalf("binding revision %d models %v, want %d %v: %v", b.Revision, b.Models, revision, models, err)
	}
	channels := call(t, s, byID(t, "choose-model"), "").Data["channels"].([]any)
	for _, c := range channels {
		ch := c.(object)
		if ch["id"] == b.ChannelID {
			raw, _ := json.Marshal(models)
			public, _ := json.Marshal(ch["models"])
			var stored string
			if err := s.db.QueryRow("SELECT models FROM channels WHERE id=?", b.ChannelID).Scan(&stored); err != nil || stored != string(raw) || !bytes.Equal(public, raw) || ch["binding_revision"] != float64(revision) {
				t.Fatalf("channel %v, stored %s, expected %s: %v", ch, stored, raw, err)
			}
			return
		}
	}
	t.Fatal("channel missing")
}

func TestClaudeSelectionEvidenceAndHistory(t *testing.T) {
	ctx := context.Background()
	p := nativeFixture(t, "native")
	p.Models, p.ModelEvidenceScope = []string{"actual-first"}, "account-A"
	var calls []ChannelProbeRequest
	s := openStore(t, t.TempDir(), func(_ context.Context, q ChannelProbeRequest) (ChannelProbeResult, error) {
		calls = append(calls, q)
		return p, nil
	})
	req(t, s, "no-selection", "channel.connect", claudeConnect("", ""), "unavailable")
	req(t, s, "partial", "channel.connect", claudeConnect("snapshot", ""), "invalid_request")
	req(t, s, "partial-value", "channel.connect", claudeConnect("", "first-alias"), "invalid_request")
	other := claudeConnect("snapshot", "first-alias")
	other.App = "codex"
	req(t, s, "other", "channel.connect", other, "invalid_request")
	other.App, other.Kind = "claude", "relay"
	req(t, s, "relay", "channel.connect", other, "invalid_request")
	if len(calls) != 0 || len(call(t, s, byID(t, "choose-model"), "").Data["channels"].([]any)) != 0 {
		t.Fatal("invalid selection probed or created a channel")
	}
	connect := payload(t, "first", "channel.connect", claudeConnect("snapshot-1", "first-alias"))
	receipt, err := s.Call(ctx, connect)
	if err != nil {
		t.Fatal(err)
	}
	assertClaudeCatalog(t, s, 1, "actual-first")
	want := ChannelProbeRequest{ChannelID: "channel-claude", AppID: "claude", Kind: "subscription", CredentialRef: "os-profile:claude-default", CandidateScope: "snapshot-1", ModelValue: "first-alias"}
	if len(calls) != 1 || calls[0] != want {
		t.Fatal(calls)
	}
	employee := employeeArgs{ID: "controller", PositionID: "lead", Name: "Controller", Config: config{1, "first-alias", "claude", want.ChannelID, "coordinate", ""}, Confirmation: source{"user", "chosen"}}
	req(t, s, "alias-has-no-access", "controller.create", employee, "ineligible")
	employee.Config.Model = "actual-first"
	req(t, s, "accepted-model", "controller.create", employee, "")
	req(t, s, "archive", "employee.archive", object{"employee_id": employee.ID, "archived": true}, "")
	readEmployee := func() any { return call(t, s, byID(t, "choose-model"), "").Data["employees"].([]any)[0] }
	archived := readEmployee()
	history := func() string {
		var body string
		if err := s.db.QueryRow("SELECT body FROM channel_bindings WHERE channel_id=? AND revision=1", want.ChannelID).Scan(&body); err != nil {
			t.Fatal(err)
		}
		return body
	}
	first := history()
	// The discovery snapshot changed. The server still attests the same account.
	p.Models = []string{"actual-second"}
	req(t, s, "second", "channel.reverify", claudeReverify(1, "snapshot-2", "second-alias"), "")
	want.CandidateScope, want.ModelValue = "snapshot-2", "second-alias"
	if len(calls) != 2 || calls[1] != want {
		t.Fatal(calls)
	}
	assertClaudeCatalog(t, s, 2, "actual-first", "actual-second")
	req(t, s, "same-model", "channel.reverify", claudeReverify(2, "snapshot-2", "second-alias"), "")
	assertClaudeCatalog(t, s, 3, "actual-first", "actual-second")
	// The path, provider scope and selection can all be unchanged after account switching.
	p.Models, p.ModelEvidenceScope = []string{"actual-third"}, "account-B"
	req(t, s, "account-switched", "channel.reverify", claudeReverify(3, "snapshot-2", "second-alias"), "")
	assertClaudeCatalog(t, s, 4, "actual-third")
	_, err = bindingForModel(ctx, s.db, employee.Config)
	assertCode(t, err, "ineligible")
	p.Models, p.ModelEvidenceScope = []string{"actual-fourth"}, ""
	req(t, s, "unknown-account", "channel.reverify", claudeReverify(4, "snapshot-3", "fourth-alias"), "")
	p.Models = []string{"actual-fifth"}
	req(t, s, "still-unknown", "channel.reverify", claudeReverify(5, "snapshot-3", "fifth-alias"), "")
	assertClaudeCatalog(t, s, 6, "actual-fifth")
	n := len(calls)
	replayed, err := s.Call(ctx, connect)
	req(t, s, "stale", "channel.reverify", claudeReverify(1, "snapshot-1", "first-alias"), "revision_conflict")
	req(t, s, "empty-recheck", "channel.reverify", claudeReverify(6, "", ""), "unavailable")
	if err != nil || !bytes.Equal(replayed, receipt) || len(calls) != n || history() != first || !reflect.DeepEqual(archived, readEmployee()) {
		t.Fatal("replay, archived employee or first binding changed", err)
	}
}

func TestClaudeFailedAndSupersededVerification(t *testing.T) {
	dir := t.TempDir()
	p := nativeFixture(t, "native")
	p.Models, p.ModelEvidenceScope = []string{"initial"}, "one-account"
	s := openStore(t, dir, constantProbe(p))
	req(t, s, "connect", "channel.connect", claudeConnect("list", "a"), "")
	for _, models := range [][]string{nil, {}, {"a", "b"}, {" "}} {
		bad := p
		bad.Models = models
		offline := openStore(t, dir, constantProbe(bad))
		req(t, offline, "bad-proof", "channel.reverify", claudeReverify(1, "list", "b"), "unavailable")
	}
	denied := openStore(t, dir, func(context.Context, ChannelProbeRequest) (ChannelProbeResult, error) {
		return p, errors.New("account or snapshot changed")
	})
	req(t, denied, "denied", "channel.reverify", claudeReverify(1, "old-list", "b"), "unavailable")
	unverifiedRoute := openStore(t, dir, func(context.Context, ChannelProbeRequest) (ChannelProbeResult, error) {
		return ChannelProbeResult{Connection: "unknown"}, errors.New("claude_route_recheck_unverified")
	})
	reply := req(t, unverifiedRoute, "route-recheck", "channel.reverify", claudeReverify(1, "list", "b"), "unavailable")
	if reply.Error.Detail != "claude_route_recheck_unverified" {
		t.Fatal(reply.Error)
	}
	assertClaudeCatalog(t, s, 1, "initial")

	// A slower verification finishes after a different revision has committed.
	started, release := make(chan struct{}), make(chan struct{})
	late := openStore(t, dir, func(context.Context, ChannelProbeRequest) (ChannelProbeResult, error) {
		close(started)
		<-release
		old := p
		old.Models = []string{"late"}
		return old, nil
	})
	raw := payload(t, "late", "channel.reverify", claudeReverify(1, "list", "late-alias"))
	result := make(chan error, 1)
	go func() {
		out, err := late.Call(context.Background(), raw)
		var reply message
		if err == nil {
			err = json.Unmarshal(out, &reply)
		}
		if err == nil && (reply.OK || reply.Error == nil || reply.Error.Code != "revision_conflict") {
			err = errors.New(string(out))
		}
		result <- err
	}()
	<-started
	fresh := p
	fresh.ModelEvidenceScope, fresh.Models = "another-account", []string{"winner"}
	winner := openStore(t, dir, constantProbe(fresh))
	func() {
		defer close(release)
		req(t, winner, "winner", "channel.reverify", claudeReverify(1, "new-list", "winner-alias"), "")
	}()
	if err := <-result; err != nil {
		t.Fatal(err)
	}
	assertClaudeCatalog(t, s, 2, "winner")
}

func TestClaudePublicFailureDetails(t *testing.T) {
	native := nativeFixture(t, "native")
	var nativeError error
	s := openStore(t, t.TempDir(), func(context.Context, ChannelProbeRequest) (ChannelProbeResult, error) {
		return native, nativeError
	})
	const generic = "claude_verification_unavailable"
	for _, tc := range []struct{ native, public string }{
		{"native_login_unverified", "native_login_unverified"},
		{"authentication_failed", "native_login_unverified"},
		{"native_source_unknown", "native_source_unknown"}, {"candidate_changed", "candidate_changed"},
		{"rate_limit", "rate_limited"}, {"rate_limited", "rate_limited"}, {"model_not_found", "model_not_found"},
		{"channel_model_unverified", "channel_model_unverified"}, {"server_auth_unverified", generic},
		{"claude_verification_timeout", "claude_verification_timeout"}, {"context canceled", generic},
		{"private native diagnostic", generic}, {"rate_limited: sensitive native context", generic},
	} {
		nativeError = errors.New(tc.native)
		r := req(t, s, "failed", "channel.connect", claudeConnect("list", "alias"), "unavailable")
		if r.Error.Detail != tc.public {
			t.Fatalf("got %q, want %q", r.Error.Detail, tc.public)
		}
	}
	nativeError = errors.New("candidate_changed")
	r := call(t, s, byID(t, "connect-main"), "unavailable")
	if r.Error.Detail != "Channel authentication could not be verified." {
		t.Fatalf("non-Claude failure changed: %v", r.Error)
	}
	r = req(t, s, "empty", "channel.connect", claudeConnect("", ""), "unavailable")
	if r.Error.Detail != "candidate_selection_required" {
		t.Fatal(r.Error)
	}
}

func TestClaudeLegacyBindingRequiresExplicitProof(t *testing.T) {
	p := nativeFixture(t, "native")
	p.Models, p.ModelEvidenceScope = []string{"explicit"}, "known-account"
	s := openStore(t, t.TempDir(), constantProbe(p))
	req(t, s, "seed", "channel.connect", claudeConnect("catalog", "alias"), "")
	// Recreate the old JSON format with an unproven catalog and the same route.
	_, err := s.db.Exec(`UPDATE channel_bindings SET body=json_set(json_remove(body,'$.VerifiedModel','$.ModelEvidenceScope'),'$.Models',json('["legacy"]'))`)
	if err != nil {
		t.Fatal(err)
	}
	snap := channelSnapshot(t, s)
	if snap["models"] != nil || snap["binding_revision"] != float64(1) || snap["binding_status"] != "needs_verification" {
		t.Fatal(snap)
	}
	_, err = bindingForModel(context.Background(), s.db, config{ChannelID: "channel-claude", Harness: "claude", Model: "legacy"})
	assertCode(t, err, "unavailable")
	req(t, s, "repair", "channel.reverify", claudeReverify(1, "catalog", "alias"), "")
	assertClaudeCatalog(t, s, 2, "explicit")
}

func TestClaudeChangedNativeRouteDropsOldModels(t *testing.T) {
	dir := t.TempDir()
	p := nativeFixture(t, "first-install")
	p.Models, p.ModelEvidenceScope = []string{"first"}, "account"
	s := openStore(t, dir, constantProbe(p))
	req(t, s, "connect", "channel.connect", claudeConnect("list", "one"), "")

	// Switching the real provider or installation must invalidate the previous
	// catalog even when the native account marker remains identical.
	route := *p.Route
	route.ProviderScope = "second-provider-route"
	p.Route, p.Models = &route, []string{"second"}
	verify := openStore(t, dir, constantProbe(p))
	req(t, verify, "provider", "channel.reverify", claudeReverify(1, "list", "two"), "")
	assertClaudeCatalog(t, s, 2, "second")

	p.Route, p.Models = nativeFixture(t, "second-install").Route, []string{"third"}
	p.Route.ProviderScope = route.ProviderScope
	verify = openStore(t, dir, constantProbe(p))
	req(t, verify, "executable", "channel.reverify", claudeReverify(2, "list", "three"), "")
	assertClaudeCatalog(t, s, 3, "third")
}

func TestClaudeCustomProfileRequiresCurrentModelEvidence(t *testing.T) {
	for _, kind := range []string{"api", "relay"} {
		t.Run(kind, func(t *testing.T) {
			p := nativeFixture(t, "native")
			p.Models = []string{"first-actual"}
			p.BillingSource, p.QuotaGroupID, p.ModelEvidenceScope = "unused", "unused", "unused"
			s := openStore(t, t.TempDir(), func(_ context.Context, q ChannelProbeRequest) (ChannelProbeResult, error) {
				if q.Kind != kind || q.CredentialRef != "claude-profile:"+kind || q.ModelValue == "" {
					t.Fatal(q)
				}
				return p, nil
			})
			a := claudeConnect("", "")
			a.Kind, a.Ref = kind, "claude-profile:"+kind
			req(t, s, "no-selection", "channel.connect", a, "unavailable")
			a.CandidateScope, a.ModelValue = "snapshot", "alias"
			req(t, s, "connect", "channel.connect", a, "")
			employee := employeeArgs{ID: "controller", PositionID: "lead", Name: "Controller", Config: config{1, "alias", "claude", a.ID, "coordinate", ""}, Confirmation: source{"user", "chosen"}}
			req(t, s, "alias", "controller.create", employee, "ineligible")
			employee.Config.Model = "first-actual"
			req(t, s, "actual", "controller.create", employee, "")
			p.Models = []string{"second-actual"}
			req(t, s, "reverify", "channel.reverify", claudeReverify(1, "next-snapshot", "next"), "")
			assertClaudeCatalog(t, s, 2, "second-actual")
			b, err := s.ChannelBinding(context.Background(), a.ID)
			if err != nil || b.ModelEvidenceScope != "" || b.QuotaGroupID != "" || b.BillingSource != "" {
				t.Fatal(b, err)
			}
			_, err = bindingForModel(context.Background(), s.db, employee.Config)
			assertCode(t, err, "ineligible")
		})
	}
}

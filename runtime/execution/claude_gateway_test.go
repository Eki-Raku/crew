//go:build darwin || linux

package execution

import (
	"context"
	"crew.local/runtime/domain"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// This program only prints protocol fixtures. It never contacts a service,
// opens a credential store or creates a native session.
const claudeGatewayFixture = `#!/bin/sh
case "$1 $2 $3" in
"--version  ") echo fixture-1; exit;;
"auth status --json") echo '{"loggedIn":true,"authMethod":"api_key","apiProvider":"firstParty","apiKeySource":"ANTHROPIC_API_KEY","configDirectory":"/fixture"}'; exit;;
"auth status --text")
 if [ -n "$CREW_FIXTURE_REQUESTS" ] && [ -s "$CREW_FIXTURE_REQUESTS" ]; then
   case "$CREW_FIXTURE_RECHECK" in
     slow) sleep 0.7;;
     failed) exit 1;;
     changed) CREW_FIXTURE_ENDPOINT=https://changed.invalid/anthropic;;
     blocked) touch "$CREW_FIXTURE_READY"; exec sleep 10;;
   esac
 fi
 echo "Anthropic base URL: $CREW_FIXTURE_ENDPOINT"; echo 'API key: ANTHROPIC_API_KEY'; exit;;
esac
case " $* " in
*" --input-format "*)
 read -r control
 echo '{"type":"control_response","response":{"subtype":"success","request_id":"crew-init","response":{"account":{"apiProvider":"firstParty","tokenSource":"none","apiKeySource":"ANTHROPIC_API_KEY"},"models":[{"value":"alias","resolvedModel":"fixture-model","displayName":"Fixture"}]}}}'
 ;;
*)
 if [ -n "$CREW_FIXTURE_REQUESTS" ]; then
   printf 'request\n' >> "$CREW_FIXTURE_REQUESTS"
 fi
 case "$CREW_FIXTURE_REPLY" in
   slow) sleep 0.6;;
   hang) touch "$CREW_FIXTURE_READY"; exec sleep 10;;
   empty) exit 0;;
   failed) exit 1;;
   rate_limit) echo '{"type":"system","subtype":"api_retry","error_status":429}'; exec sleep 10;;
 esac
 echo '{"type":"system","subtype":"init","cwd":"'$PWD'","session_id":"fixture","apiKeySource":"ANTHROPIC_API_KEY"}'
 if [ "$CREW_FIXTURE_REPLY" = synthetic ]; then
   echo '{"type":"assistant","session_id":"fixture","message":{"model":"<synthetic>","content":[{"type":"text","text":"OK"}]}}'
   echo '{"type":"result","session_id":"fixture","subtype":"success","is_error":false,"result":"OK","num_turns":0}'
   exit 0
 fi
 echo '{"type":"assistant","session_id":"fixture","message":{"model":"'$CREW_FIXTURE_MODEL'","content":[{"type":"text","text":"OK"}]}}'
 echo '{"type":"result","session_id":"fixture","subtype":"success","is_error":false,"result":"OK","num_turns":1,"modelUsage":{"fixture-model":{"provider":"firstParty","inputTokens":5,"outputTokens":1}}}'
 ;;
esac
`

func TestClaudeGatewayOfflineBindingAndSelection(t *testing.T) {
	ctx := context.Background()
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("CLAUDE_CONFIG_DIR", home)
	program := filepath.Join(home, "fixture")
	if err := os.WriteFile(program, []byte(claudeGatewayFixture), 0700); err != nil {
		t.Fatal(err)
	}
	for _, kind := range []string{"relay", "api"} {
		t.Run(kind, func(t *testing.T) {
			t.Setenv("CREW_FIXTURE_ENDPOINT", "https://route.invalid/anthropic")
			t.Setenv("CREW_FIXTURE_MODEL", "fixture-model")
			c := Channel{ID: "local", AppID: "claude", Kind: kind, CredentialRef: "claude-profile:" + kind, Executable: program}
			cat, err := ClaudeCandidates(ctx, c)
			if err != nil || cat.Identity != "unknown" || cat.CandidateScope == "" || len(cat.Candidates) != 1 {
				t.Fatal(cat, err)
			}
			sub := c
			sub.Kind, sub.CredentialRef = "subscription", "os-profile:claude-default"
			if d, err := ClaudeCandidates(ctx, sub); err == nil || d.CandidateScope != "" {
				t.Fatal("gateway accepted as subscription")
			}
			p, err := VerifyClaudeModel(ctx, c, cat.CandidateScope, "alias")
			if err != nil || len(p.Models) != 1 || p.Models[0] != "fixture-model" || p.Installation == nil || p.ModelEvidenceScope != "" || p.QuotaGroupID != "" {
				t.Fatal(p, err)
			}
			receipt, _ := json.Marshal(p)
			if strings.Contains(string(receipt), "route.invalid") {
				t.Fatal("endpoint escaped into receipt")
			}
			i := p.Installation
			b := domain.ChannelBinding{AppID: c.AppID, ChannelID: c.ID, Kind: c.Kind, CredentialRef: c.CredentialRef, ExecutablePath: i.Path, ExecutableVersion: i.Version, Fingerprint: i.Fingerprint, ProviderScope: i.ProviderScope, Models: p.Models, Revision: 1}
			r, err := ApplyBinding(Request{Harness: "claude", ChannelID: c.ID, Model: "fixture-model", Workspace: home}, b)
			if err != nil || r.ProviderRef != c.CredentialRef {
				t.Fatal(err)
			}
			if err = verifyInstallation(ctx, &r); err != nil || r.claudeKeySource != "ANTHROPIC_API_KEY" {
				t.Fatal("bound route", err)
			}
			t.Setenv("CREW_FIXTURE_MODEL", "different")
			if _, err := VerifyClaudeModel(ctx, c, cat.CandidateScope, "alias"); err == nil {
				t.Fatal("wrong actual model verified")
			}
			t.Setenv("CREW_FIXTURE_ENDPOINT", "https://changed.invalid/anthropic")
			if _, err := VerifyClaudeModel(ctx, c, cat.CandidateScope, "alias"); err == nil {
				t.Fatal("old selection still valid")
			}
			for _, resume := range []string{"", "fixture"} {
				r.ResumeSession = resume
				if err = verifyInstallation(ctx, &r); err == nil {
					t.Fatal("changed route admitted", resume)
				}
			}
		})
	}
}

func TestClaudeGatewayVerificationFinalRouteCheck(t *testing.T) {
	dir := t.TempDir()
	program := filepath.Join(dir, "claude-fixture")
	if err := os.WriteFile(program, []byte(claudeGatewayFixture), 0700); err != nil {
		t.Fatal(err)
	}
	c := Channel{ID: "local", AppID: "claude", Kind: "relay", CredentialRef: "claude-profile:relay", Executable: program}
	t.Setenv("CREW_FIXTURE_ENDPOINT", "https://route.invalid/anthropic")
	t.Setenv("CREW_FIXTURE_MODEL", "fixture-model")
	cat, err := ClaudeCandidates(context.Background(), c)
	if err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		name, reply, recheck, want string
		timeout                    time.Duration
	}{
		{"recheck outlives reply deadline", "slow", "slow", "", time.Second},
		{"read fails", "", "failed", "claude_route_recheck_unverified", 3 * time.Second},
		{"route changed", "", "changed", "candidate_changed", 3 * time.Second},
		{"parent canceled", "", "blocked", "context canceled", 3 * time.Second},
	} {
		t.Run(tc.name, func(t *testing.T) {
			dir := t.TempDir()
			requests, ready := filepath.Join(dir, "requests"), filepath.Join(dir, "recheck-started")
			t.Setenv("CREW_FIXTURE_REQUESTS", requests)
			t.Setenv("CREW_FIXTURE_READY", ready)
			t.Setenv("CREW_FIXTURE_REPLY", tc.reply)
			t.Setenv("CREW_FIXTURE_RECHECK", tc.recheck)
			ctx, cancel := context.WithCancel(context.Background())
			defer cancel()
			canceledInRecheck := make(chan bool, 1)
			if tc.recheck == "blocked" {
				go func() {
					deadline := time.Now().Add(2 * time.Second)
					for time.Now().Before(deadline) {
						if _, err := os.Stat(ready); err == nil {
							canceledInRecheck <- true
							cancel()
							return
						}
						time.Sleep(5 * time.Millisecond)
					}
					canceledInRecheck <- false
					cancel()
				}()
			}
			p, err := verifyClaudeSelectionWithin(ctx, c, cat.CandidateScope, "alias", anthropicAPI, tc.timeout)
			if tc.recheck == "blocked" && !<-canceledInRecheck {
				t.Fatal("verification never reached the final route check")
			}
			calls, readErr := os.ReadFile(requests)
			if readErr != nil || string(calls) != "request\n" {
				t.Fatalf("want exactly one simulated model request; log %q, error %v", calls, readErr)
			}
			if tc.want == "" {
				if err != nil || p.Connection != "verified" || len(p.Models) != 1 || p.Models[0] != "fixture-model" {
					t.Fatalf("valid reply and unchanged route failed verification: %v", err)
				}
				return
			}
			if err == nil || err.Error() != tc.want || p.Connection != "unknown" || len(p.Models) != 0 {
				t.Fatalf("got %v, %v; want %s without a verified model", p, err, tc.want)
			}
		})
	}
}

func TestClaudeGatewayVerificationReceiptOutcome(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	program := filepath.Join(dir, "claude-fixture")
	if err := os.WriteFile(program, []byte(claudeGatewayFixture), 0700); err != nil {
		t.Fatal(err)
	}
	c := Channel{ID: "local", AppID: "claude", Kind: "relay", CredentialRef: "claude-profile:relay", Executable: program}
	t.Setenv("CREW_FIXTURE_ENDPOINT", "https://route.invalid/anthropic")
	t.Setenv("CREW_FIXTURE_MODEL", "fixture-model")
	cat, err := ClaudeCandidates(ctx, c)
	if err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		name, reply, model, want string
		timeout                  time.Duration
	}{
		{"deadline elapsed", "hang", "fixture-model", "claude_verification_timeout", 250 * time.Millisecond},
		{"exited without receipt", "empty", "fixture-model", "server_auth_unverified", 3 * time.Second},
		{"failed without receipt", "failed", "fixture-model", "server_auth_unverified", 3 * time.Second},
		{"synthetic success", "synthetic", "fixture-model", "server_auth_unverified", 3 * time.Second},
		{"rate limit", "rate_limit", "fixture-model", "rate_limited", 3 * time.Second},
		{"wrong model", "", "different-model", "channel_model_unverified", 3 * time.Second},
		{"verified", "", "fixture-model", "", 3 * time.Second},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ready := filepath.Join(dir, "timeout-started")
			t.Setenv("CREW_FIXTURE_READY", ready)
			t.Setenv("CREW_FIXTURE_REPLY", tc.reply)
			t.Setenv("CREW_FIXTURE_MODEL", tc.model)
			p, err := verifyClaudeSelectionWithin(ctx, c, cat.CandidateScope, "alias", anthropicAPI, tc.timeout)
			if tc.reply == "hang" {
				if _, err := os.Stat(ready); err != nil {
					t.Fatal("CLI never began waiting", err)
				}
			}
			if tc.want == "" {
				if err != nil || p.Connection != "verified" || len(p.Models) != 1 || p.Models[0] != tc.model {
					t.Fatal(p, err)
				}
				return
			}
			if err == nil || err.Error() != tc.want || p.Connection == "verified" || len(p.Models) != 0 {
				t.Fatalf("got %v, %v; want %s without a verified model", p, err, tc.want)
			}
		})
	}
	t.Run("canceled while waiting", func(t *testing.T) {
		ready := filepath.Join(dir, "cancel-started")
		t.Setenv("CREW_FIXTURE_READY", ready)
		t.Setenv("CREW_FIXTURE_REPLY", "hang")
		ctx, cancel := context.WithCancel(ctx)
		defer cancel()
		result := make(chan error, 1)
		go func() {
			_, err := verifyClaudeSelectionWithin(ctx, c, cat.CandidateScope, "alias", anthropicAPI, 5*time.Second)
			result <- err
		}()
		deadline := time.Now().Add(3 * time.Second)
		for {
			if _, err := os.Stat(ready); err == nil {
				break
			}
			if time.Now().After(deadline) {
				cancel()
				t.Fatalf("CLI never began waiting: %v", <-result)
			}
			time.Sleep(5 * time.Millisecond)
		}
		cancel()
		if err := <-result; err != context.Canceled {
			t.Fatalf("canceled verification returned %v", err)
		}
	})
}

func TestClaudeGatewayNativeSourceLabels(t *testing.T) {
	const token = "ANTHROPIC_AUTH_TOKEN"
	const key = "ANTHROPIC_API_KEY"
	account := claudeAccount{TokenSource: token}
	if source, ok := claudeGatewaySource("https://gateway.invalid", token, "", "oauth_token", "", account); !ok || source != "none" {
		t.Fatal(source, ok)
	}
	for _, endpoint := range []string{"https://api.anthropic.com/path", "https://user@gateway.invalid", "https://gateway.invalid?key=x", "http://nonloopback.invalid", "https://gateway.invalid/#fragment"} {
		if _, ok := claudeGatewaySource(endpoint, token, "", "oauth_token", "", account); ok {
			t.Fatal("unusable route accepted")
		}
	}
	if _, ok := claudeGatewaySource("https://gateway.invalid", token, "", "oauth_token", "", claudeAccount{TokenSource: "CLAUDE_CODE_OAUTH_TOKEN"}); ok {
		t.Fatal("subscription source accepted")
	}
	account.APIKeySource = key
	if source, ok := claudeGatewaySource("https://gateway.invalid", token, key, "oauth_token", key, account); !ok || source != key {
		t.Fatal(source, ok)
	}
}

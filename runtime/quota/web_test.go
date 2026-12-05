package quota

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"os"
	"slices"
	"strings"
	"testing"
	"testing/synctest"
	"time"

	q "crew.local/runtime/internal/quotareading"
)

type credentialFunc func(context.Context, string) (Credentials, error)

func (f credentialFunc) Read(ctx context.Context, app string) (Credentials, error) {
	return f(ctx, app)
}

type roundTripFunc func(*http.Request) (*http.Response, error)

func (f roundTripFunc) RoundTrip(req *http.Request) (*http.Response, error) { return f(req) }

var testAt = time.Date(2026, 7, 2, 0, 0, 0, 0, time.UTC)
var vendors = []string{"codex", "claude", "antigravity"}

func reply(code int, raw string) *http.Response {
	return &http.Response{StatusCode: code, Header: make(http.Header), Body: io.NopCloser(strings.NewReader(raw))}
}
func fixture(t *testing.T, name string) string {
	t.Helper()
	b, err := os.ReadFile("testdata/" + name)
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}
func fakeCredentials() CredentialSource {
	return credentialFunc(func(context.Context, string) (Credentials, error) {
		return Credentials{AccessToken: "fake-access-no-log", RefreshToken: "fake-refresh-no-log",
			AccountID: "fixture-account", ClientID: "fixture-client", ClientSecret: "fake-client-no-log"}, nil
	})
}
func fakeFetcher(credentials CredentialSource, fn roundTripFunc) *Fetcher {
	urls := Endpoints{"https://codex.invalid", "https://claude.invalid", "https://assist.invalid", "https://oauth.invalid"}
	return NewFetcher(credentials, urls, &http.Client{Transport: fn}, "fixture-1")
}
func googleTokenReply() *http.Response {
	data, _ := json.Marshal(map[string]string{"access_token": "fake-exchange-no-log"})
	return reply(200, string(data))
}

func TestVendorWindows(t *testing.T) {
	for _, app := range vendors {
		t.Run(app, func(t *testing.T) {
			var paths []string
			f := fakeFetcher(fakeCredentials(), func(req *http.Request) (*http.Response, error) {
				paths = append(paths, req.URL.Path)
				if req.Header.Get("User-Agent") != "Crew/fixture-1" || req.Header.Get("Accept") != "application/json" {
					t.Fatal("wrong common headers")
				}
				switch req.URL.Path {
				case "/token":
					if req.Method != "POST" || req.ParseForm() != nil || req.PostFormValue("grant_type") != "refresh_token" ||
						req.PostFormValue("refresh_token") != "fake-refresh-no-log" || req.Header.Get("Authorization") != "" {
						t.Fatal("wrong token exchange")
					}
					return googleTokenReply(), nil
				case "/backend-api/wham/usage":
					if req.Method != "GET" || req.Header.Get("ChatGPT-Account-Id") != "fixture-account" ||
						req.Header.Get("Authorization") != "Bearer fake-access-no-log" {
						t.Fatal("wrong Codex header")
					}
					return reply(200, fixture(t, "cc-switch-4.0.47-codex.json")), nil
				case "/api/oauth/usage":
					if req.Method != "GET" || req.Header.Get("anthropic-beta") != "oauth-2025-04-20" ||
						req.Header.Get("Authorization") != "Bearer fake-access-no-log" {
						t.Fatal("wrong Claude header")
					}
					return reply(200, fixture(t, "cc-switch-4.0.47-claude.json")), nil
				case "/v1internal:loadCodeAssist", "/v1internal:retrieveUserQuotaSummary":
					if req.Method != "POST" || req.Header.Get("Authorization") != "Bearer fake-exchange-no-log" ||
						req.Header.Get("Content-Type") != "application/json" {
						t.Fatal("wrong Code Assist request")
					}
					var body map[string]json.RawMessage
					if json.NewDecoder(req.Body).Decode(&body) != nil {
						t.Fatal("missing body")
					}
					if req.URL.Path == "/v1internal:loadCodeAssist" {
						if len(body["metadata"]) == 0 {
							t.Fatal("missing metadata")
						}
						return reply(200, `{"cloudaicompanionProject":{"id":"fixture-project"}}`), nil
					}
					if string(body["project"]) != `"fixture-project"` {
						t.Fatal("missing selected project")
					}
					return reply(200, fixture(t, "slice5-antigravity-summary-v1.json")), nil
				}
				t.Fatal("unknown endpoint")
				return nil, nil
			})
			got := f.read(t.Context(), app, testAt)
			count := 2
			if app == "claude" {
				count = 3
			}
			if got.Code != "" || len(got.Windows) != count || got.AccountRef != accountRef("fixture-account") {
				t.Fatalf("bad quota %+v", got)
			}
			windows := map[string]q.Window{}
			for _, w := range got.Windows {
				windows[w.ID] = w
			}
			five, week := windows["five_hour"], windows["seven_day"]
			if five.Remaining != 1 || five.Reset != nil || week.Reset == nil || week.Remaining <= 0 || week.Remaining >= 1 {
				t.Fatalf("bad windows %+v", windows)
			}
			if app == "codex" && got.Windows[0].ID != "seven_day" {
				t.Fatal("primary weekly misclassified")
			}
			if app == "claude" && windows["seven_day_sonnet"].Remaining != .5 {
				t.Fatal("scoped limit did not override legacy window")
			}
			if app == "antigravity" && !slices.Equal(paths, []string{"/token", "/v1internal:loadCodeAssist", "/v1internal:retrieveUserQuotaSummary"}) {
				t.Fatalf("wrong exchange order %v", paths)
			}
		})
	}
}

func TestVendorFailures(t *testing.T) {
	for _, app := range vendors {
		t.Run(app, func(t *testing.T) {
			for _, tc := range []struct {
				name       string
				status     int
				body, code string
			}{
				{"unauthorized", 401, `{"Authorization":"fake-access-no-log"}`, AuthExpired},
				{"forbidden", 403, `{"message":"forbidden"}`, AuthExpired},
				{"tos", 403, `{"error":{"status":"TOS_VIOLATION","token":"fake-access-no-log"}}`, TOSBlocked},
				{"banned", 403, `{"error":{"status":"ACCOUNT_SUSPENDED"}}`, TOSBlocked},
				{"rate-limited", 429, `{"error":"fake-access-no-log"}`, RateLimited},
				{"malformed", 200, `{"token":`, ParseFailed},
			} {
				t.Run(tc.name, func(t *testing.T) {
					f := fakeFetcher(fakeCredentials(), func(req *http.Request) (*http.Response, error) {
						if req.URL.Path == "/token" {
							return googleTokenReply(), nil
						}
						return reply(tc.status, tc.body), nil
					})
					got := f.read(t.Context(), app, testAt)
					if got.Code != tc.code || got.HTTPStatus != tc.status || len(got.Windows) != 0 {
						t.Fatalf("failure result %+v", got)
					}
				})
			}
			t.Run("timeout", func(t *testing.T) {
				synctest.Test(t, func(t *testing.T) {
					start := time.Now()
					f := fakeFetcher(fakeCredentials(), func(req *http.Request) (*http.Response, error) {
						<-req.Context().Done()
						return nil, errors.New(req.Header.Get("Authorization"))
					})
					if got := f.read(t.Context(), app, testAt); got.Code != RequestFailed || time.Since(start) != 15*time.Second {
						t.Fatalf("timeout at %v, result %+v", time.Since(start), got)
					}
				})
			})
		})
	}
}

func TestUnverifiedFieldsAndRedirectCannotExposeCredentials(t *testing.T) {
	for _, app := range vendors {
		secret := "fake-access-no-log"
		f := fakeFetcher(credentialFunc(func(context.Context, string) (Credentials, error) {
			return Credentials{}, errors.New("Authorization: Bearer " + secret)
		}), func(*http.Request) (*http.Response, error) {
			t.Fatal("request after credential failure")
			return nil, nil
		})
		if got := f.read(t.Context(), app, testAt); got.Code != RequestFailed || got.AccountRef != "" {
			t.Fatalf("%+v", got)
		}
	}
	calls := 0
	f := fakeFetcher(fakeCredentials(), func(req *http.Request) (*http.Response, error) {
		calls++
		r := reply(307, "")
		r.Header.Set("Location", "https://elsewhere.invalid/")
		return r, nil
	})
	if got := f.read(t.Context(), "codex", testAt); got.Code != RequestFailed || calls != 1 {
		t.Fatalf("redirect was followed: %d %+v", calls, got)
	}
	f = fakeFetcher(fakeCredentials(), func(req *http.Request) (*http.Response, error) {
		switch req.URL.Path {
		case "/token":
			return googleTokenReply(), nil
		case "/v1internal:loadCodeAssist":
			return reply(200, `{"cloudaicompanionProject":"fixture-project"}`), nil
		default:
			return reply(200, `{"groups":[{"name":"fake-exchange-no-log","buckets":[{"window":"5h","remainingFraction":0.5}]}]}`), nil
		}
	})
	if got := f.read(t.Context(), "antigravity", testAt); got.Code != ParseFailed || len(got.Windows) != 0 {
		t.Fatalf("credential echo accepted: %+v", got)
	}
}

func TestCodexWeeklyOnlyAndClaudeStream(t *testing.T) {
	w := q.Codex([]byte(`{"primary_window":{"limit_window_seconds":604800,"used_percent":100}}`))
	if len(w) != 1 || w[0].ID != "seven_day" || w[0].Remaining != 0 {
		t.Fatalf("weekly-only %+v", w)
	}
	raw := []byte(`{"type":"rate_limit_event","session_id":"fixture-native","rate_limit_info":{"unifiedWindows":{"five_hour":{"utilization":0.2,"resetsAt":1782968400},"seven_day":{"resetsAt":1783555200}}}}`)
	w, tagged := q.ClaudeStream(raw, "fixture-native")
	wrongSession, _ := q.ClaudeStream(raw, "another-session")
	if len(w) != 1 || w[0].ID != "five_hour" || w[0].Remaining != .8 || w[0].Reset == nil || !tagged || len(wrongSession) != 0 {
		t.Fatalf("stream reading %+v", w)
	}
}

func TestCLIAuthRecordsAreParsedInMemory(t *testing.T) {
	payload, _ := json.Marshal(map[string]int64{"exp": testAt.Unix()})
	jwt := "fixture." + base64.RawURLEncoding.EncodeToString(payload) + ".signature"
	codex, _ := json.Marshal(map[string]any{"auth_mode": "chatgpt", "tokens": map[string]string{"access_token": jwt, "account_id": "fixture-account"}})
	claude, _ := json.Marshal(map[string]any{"claudeAiOauth": map[string]any{"accessToken": "fake-claude", "expiresAt": testAt.UnixMilli()}})
	agy, _ := json.Marshal(map[string]any{"email": "fixture@example.invalid", "token": map[string]string{"refresh_token": "fake-agy"}})
	for _, tc := range []struct {
		app  string
		raw  []byte
		want Credentials
	}{
		{"codex", codex, Credentials{AccessToken: jwt, AccountID: "fixture-account", ExpiresAt: testAt}},
		{"claude", claude, Credentials{AccessToken: "fake-claude", ExpiresAt: testAt}},
		{"antigravity", agy, Credentials{RefreshToken: "fake-agy", AccountID: "fixture@example.invalid"}},
	} {
		t.Run(tc.app, func(t *testing.T) {
			c, err := decodeCredential(tc.app, tc.raw)
			if err != nil || c.AccessToken != tc.want.AccessToken || c.RefreshToken != tc.want.RefreshToken ||
				c.AccountID != tc.want.AccountID || !c.ExpiresAt.Equal(tc.want.ExpiresAt) {
				t.Fatalf("CLI credential shape not recognized: %v", err)
			}
		})
	}
}

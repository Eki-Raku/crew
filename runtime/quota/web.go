package quota

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	q "crew.local/runtime/internal/quotareading"
)

const requestTimeout = 15 * time.Second
const keychainRetryDelay = 6 * time.Hour

type Endpoints struct{ Codex, Claude, CodeAssist, GoogleOAuth string }

type Fetcher struct {
	credentials CredentialSource
	client      http.Client
	urls        Endpoints
	userAgent   string
	timeout     time.Duration
	// All Claude channels share one login Keychain item.
	keychainMu    sync.Mutex
	keychainRetry time.Time
}

func NewFetcher(credentials CredentialSource, endpoints Endpoints, client *http.Client, version string) *Fetcher {
	if endpoints.Codex == "" {
		endpoints.Codex = "https://chatgpt.com"
	}
	if endpoints.Claude == "" {
		endpoints.Claude = "https://api.anthropic.com"
	}
	if endpoints.CodeAssist == "" {
		endpoints.CodeAssist = "https://cloudcode-pa.googleapis.com"
	}
	if endpoints.GoogleOAuth == "" {
		endpoints.GoogleOAuth = "https://oauth2.googleapis.com"
	}
	var transport http.Client
	if client != nil {
		transport = *client
	}
	// No redirected request may forward a credential or the OAuth form.
	transport.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	transport.Jar = nil
	return &Fetcher{credentials: credentials, client: transport, urls: endpoints, userAgent: "Crew/" + version, timeout: requestTimeout}
}

type readResult struct {
	Windows          []q.Window
	AccountRef, Code string
	HTTPStatus       int
	KeychainDenied   bool
}

func (f *Fetcher) read(ctx context.Context, app string, at time.Time) readResult {
	return f.readWithKeychainCooldown(ctx, app, at, false)
}

func (r readResult) reportedCode() string {
	if r.KeychainDenied && (r.Code == "" || r.Code == NotSignedIn) {
		return KeychainDenied
	}
	return r.Code
}

func (f *Fetcher) usesClaudeKeychain() bool {
	source, ok := f.credentials.(interface{ keychainEnabled() bool })
	return ok && source.keychainEnabled()
}

func (f *Fetcher) readCredentials(ctx context.Context, app string, at time.Time, skipKeychain bool) (Credentials, bool, error) {
	if source, ok := f.credentials.(interface {
		read(context.Context, string, bool) (Credentials, bool, error)
	}); ok && app == "claude" {
		f.keychainMu.Lock()
		defer f.keychainMu.Unlock()
		c, denied, err := source.read(ctx, app, skipKeychain || at.Before(f.keychainRetry))
		if denied {
			f.keychainRetry = at.Add(keychainRetryDelay)
		}
		return c, denied, err
	}
	c, err := f.credentials.Read(ctx, app)
	return c, false, err
}

func (f *Fetcher) readWithKeychainCooldown(ctx context.Context, app string, at time.Time, skipKeychain bool) (result readResult) {
	ctx, cancel := context.WithTimeout(ctx, f.timeout)
	defer cancel()
	if f.credentials == nil {
		return readResult{Code: NotSignedIn}
	}
	c, denied, err := f.readCredentials(ctx, app, at, skipKeychain)
	defer func() { result.KeychainDenied = denied }()
	if err != nil {
		var code credentialError
		if errors.As(err, &code) {
			return readResult{Code: string(code)}
		}
		return readResult{Code: RequestFailed}
	}
	defer func() { c = Credentials{} }()
	if app == "antigravity" {
		return f.antigravity(ctx, c)
	}
	ref := accountRef(c.AccountID, c.AccessToken, c.RefreshToken)
	if c.AccessToken == "" {
		return readResult{AccountRef: ref, Code: NotSignedIn}
	}
	if !c.ExpiresAt.IsZero() && !at.Before(c.ExpiresAt) {
		return readResult{AccountRef: ref, Code: AuthExpired}
	}
	switch app {
	case "codex":
		return f.codex(ctx, c, ref)
	case "claude":
		return f.claude(ctx, c, ref)
	}
	return readResult{Code: RequestFailed}
}

func (f *Fetcher) codex(ctx context.Context, c Credentials, ref string) readResult {
	headers := map[string]string{}
	if c.AccountID != "" {
		headers["ChatGPT-Account-Id"] = c.AccountID
	}
	body, result := f.request(ctx, http.MethodGet, f.urls.Codex, "/backend-api/wham/usage", c.AccessToken, "", "", headers)
	defer clear(body)
	result.AccountRef = ref
	if result.Code != "" {
		return result
	}
	var payload struct {
		AccountID string          `json:"account_id"`
		Rate      json.RawMessage `json:"rate_limit"`
	}
	if json.Unmarshal(body, &payload) != nil {
		result.Code = ParseFailed
		return result
	}
	if payload.AccountID != "" {
		if c.AccountID != "" && c.AccountID != payload.AccountID {
			result.Code = ParseFailed
			return result
		}
		result.AccountRef = accountRef(payload.AccountID, c.AccessToken, c.RefreshToken)
	}
	return complete(result, q.Codex(payload.Rate))
}

func (f *Fetcher) claude(ctx context.Context, c Credentials, ref string) readResult {
	body, result := f.request(ctx, http.MethodGet, f.urls.Claude, "/api/oauth/usage", c.AccessToken, "", "",
		map[string]string{"anthropic-beta": "oauth-2025-04-20"})
	defer clear(body)
	result.AccountRef = ref
	if result.Code != "" {
		return result
	}
	var identity struct {
		AccountID string `json:"account_id"`
		Account   struct{ UUID, Email string }
	}
	if json.Unmarshal(body, &identity) != nil {
		result.Code = ParseFailed
		return result
	}
	if result.AccountRef == "" {
		result.AccountRef = accountRef(first(identity.AccountID, identity.Account.UUID, identity.Account.Email), c.AccessToken, c.RefreshToken)
	}
	return complete(result, claudeWindows(body))
}

func (f *Fetcher) antigravity(ctx context.Context, c Credentials) readResult {
	if c.RefreshToken == "" {
		return readResult{Code: NotSignedIn}
	}
	// The in-memory exchange follows CC Switch (MIT), subscription.rs.
	// OAuth client id/secret come from the Antigravity credential file only.
	clientID := c.ClientID
	secret := c.ClientSecret
	// Do not embed Google OAuth client secrets in source. Prefer the pair
	// recorded beside the refresh token in the Antigravity CLI credential
	// file; if it is missing, leave web exchange and let fallback run.
	if clientID == "" || secret == "" {
		return readResult{Code: CredentialIncomplete}
	}
	form := url.Values{"client_id": {clientID}, "client_secret": {secret}, "refresh_token": {c.RefreshToken}, "grant_type": {"refresh_token"}}
	body, result := f.request(ctx, http.MethodPost, f.urls.GoogleOAuth, "/token", "", "application/x-www-form-urlencoded", form.Encode(), nil)
	defer clear(body)
	if result.Code != "" {
		return result
	}
	var token struct {
		Access string `json:"access_token"`
	}
	if json.Unmarshal(body, &token) != nil || token.Access == "" {
		result.Code = ParseFailed
		return result
	}
	clear(body)
	body, result = f.request(ctx, http.MethodPost, f.urls.CodeAssist, "/v1internal:loadCodeAssist", token.Access, "application/json",
		`{"metadata":{}}`, nil)
	defer clear(body)
	if result.Code != "" {
		return result
	}
	var load struct {
		Project          json.RawMessage `json:"cloudaicompanionProject"`
		AccountID, Email string
	}
	if json.Unmarshal(body, &load) != nil {
		result.Code = ParseFailed
		return result
	}
	project := codeAssistProject(load.Project)
	if project == "" {
		result.Code = ParseFailed
		return result
	}
	payload, _ := json.Marshal(map[string]string{"project": project})
	body, result = f.request(ctx, http.MethodPost, f.urls.CodeAssist, "/v1internal:retrieveUserQuotaSummary", token.Access, "application/json", string(payload), nil)
	defer clear(body)
	if result.Code != "" {
		return result
	}
	var reply struct {
		AccountID, Email string
		Groups           []agyGroup
	}
	if json.Unmarshal(body, &reply) != nil {
		result.Code = ParseFailed
		return result
	}
	result.AccountRef = accountRef(first(reply.AccountID, load.AccountID, reply.Email, load.Email, c.AccountID), c.RefreshToken, token.Access, secret)
	windows := agyWindows(reply.Groups)
	for _, w := range windows {
		for _, field := range []string{w.ID, w.Label, w.Group} {
			if containsSecret(field, c.RefreshToken, token.Access, secret) {
				result.Code = ParseFailed
				return result
			}
		}
	}
	return complete(result, windows)
}

func first(values ...string) string {
	for _, value := range values {
		if value != "" {
			return value
		}
	}
	return ""
}

func accountRef(id string, secrets ...string) string {
	id = strings.TrimSpace(id)
	if id == "" || containsSecret(id, secrets...) {
		return ""
	}
	if strings.Contains(id, "@") {
		id = strings.ToLower(id)
	}
	return fmt.Sprintf("%x", sha256.Sum256([]byte(id)))
}

func containsSecret(value string, secrets ...string) bool {
	for _, secret := range secrets {
		if secret != "" && strings.Contains(value, secret) {
			return true
		}
	}
	return false
}

func complete(result readResult, windows []q.Window) readResult {
	if len(windows) == 0 {
		result.Code = ParseFailed
	}
	result.Windows = windows
	return result
}

func (f *Fetcher) request(ctx context.Context, method, base, path, access, content, payload string, headers map[string]string) ([]byte, readResult) {
	result := readResult{Code: RequestFailed}
	ctx, cancel := context.WithTimeout(ctx, f.timeout)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, method, strings.TrimRight(base, "/")+path, strings.NewReader(payload))
	if err != nil {
		return nil, result
	}
	req.Header.Set("User-Agent", f.userAgent)
	req.Header.Set("Accept", "application/json")
	if access != "" {
		req.Header.Set("Authorization", "Bearer "+access)
	}
	if content != "" {
		req.Header.Set("Content-Type", content)
	}
	for key, value := range headers {
		req.Header.Set(key, value)
	}
	resp, err := f.client.Do(req)
	// Both transport errors and response bodies may contain credentials.
	// Only the fixed error code and status can cross this boundary.
	if err != nil {
		return nil, result
	}
	defer resp.Body.Close()
	result.HTTPStatus = resp.StatusCode
	body, err := io.ReadAll(io.LimitReader(resp.Body, 2<<20+1))
	switch resp.StatusCode {
	case 401, 403:
		result.Code = AuthExpired
		if resp.StatusCode == 403 && tosViolation(body) {
			result.Code = TOSBlocked
		}
	case 429:
		result.Code = RateLimited
	case 400:
		var failure struct{ Error string }
		if access == "" && json.Unmarshal(body, &failure) == nil && failure.Error == "invalid_grant" {
			result.Code = AuthExpired
		}
	default:
		if resp.StatusCode >= 200 && resp.StatusCode < 300 && err == nil {
			result.Code = ""
			if len(body) > 2<<20 {
				result.Code = ParseFailed
			}
		}
	}
	if result.Code != "" {
		clear(body)
		return nil, result
	}
	return body, result
}

func tosViolation(body []byte) bool {
	s := strings.NewReplacer("-", "_", " ", "_").Replace(strings.ToUpper(string(body)))
	for _, marker := range []string{"TOS_VIOLATION", "TERMS_OF_SERVICE_VIOLATION", "VIOLATED_THE_TERMS_OF_SERVICE", "ACCOUNT_BANNED", "ACCOUNT_SUSPENDED", "ACCOUNT_BAN", "ACCOUNT_DISABLED"} {
		if strings.Contains(s, marker) {
			return true
		}
	}
	return false
}

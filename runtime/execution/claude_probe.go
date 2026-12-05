package execution

import (
	"bufio"
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"net"
	"net/url"
	"os"
	"regexp"
	"strings"
	"time"
)

const anthropicAPI = "https://api.anthropic.com"

// Claude can override inherited environment variables with its local settings.
// Set these in the CLI's per-invocation settings, leaving the profile intact.
const claudeVerificationSettings = `{"env":{
	"CLAUDE_CODE_MAX_RETRIES":"0",
	"CLAUDE_CODE_RETRY_WATCHDOG":"0",
	"CLAUDE_CODE_NO_MODEL_FALLBACK":"1",
	"CLAUDE_CODE_DISABLE_NONSTREAMING_FALLBACK":"1",
	"CLAUDE_CODE_DISABLE_REFUSAL_RETRY":"1",
	"CLAUDE_CODE_DISABLE_REFUSAL_FALLBACK":"1"
}}`

var claudeModelID = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._:/-]{0,191}$`)

type ClaudeModelCandidate struct {
	Value         string `json:"value"`
	DisplayName   string `json:"display_name"`
	ResolvedModel string `json:"resolved_model"`
}
type ClaudeCatalog struct {
	Connection     string                 `json:"connection"`
	AuthMethod     string                 `json:"auth_method,omitempty"`
	Identity       string                 `json:"identity"`
	CandidateScope string                 `json:"candidate_scope,omitempty"`
	Candidates     []ClaudeModelCandidate `json:"candidates"`
}
type claudeAccount struct{ APIProvider, TokenSource, APIKeySource, Email, Organization, OrganizationID, OrganizationUUID, AccountUUID, SubscriptionType string }
type claudeDiscovery struct {
	catalog    ClaudeCatalog
	install    Installation
	route      string
	keySource  string
	accountRef string
}

func ClaudeCandidates(ctx context.Context, c Channel) (ClaudeCatalog, error) {
	d, err := discoverClaude(ctx, c, anthropicAPI, "")
	return d.catalog, err
}
func VerifyClaudeModel(ctx context.Context, c Channel, candidateScope, modelValue string) (ChannelProbe, error) {
	return verifyClaudeSelection(ctx, c, candidateScope, modelValue, anthropicAPI)
}

// Regular keychain logins may omit tokenSource. In that case corroborate
// the native account identity instead of treating a local login as proof.
func claudeLoginMatches(method, email string, account claudeAccount) bool {
	if email != "" && account.Email != "" && !strings.EqualFold(email, account.Email) {
		return false
	}
	switch method {
	case "oauth_token":
		return account.TokenSource == "CLAUDE_CODE_OAUTH_TOKEN"
	case "claude.ai":
		return (account.TokenSource == "" || account.TokenSource == "claude.ai") && email != "" && strings.EqualFold(email, account.Email)
	default:
		return false
	}
}

func discoverClaude(ctx context.Context, c Channel, origin, work string) (claudeDiscovery, error) {
	d := claudeDiscovery{catalog: ClaudeCatalog{Connection: "unknown", Identity: "unknown", Candidates: []ClaudeModelCandidate{}}}
	custom := claudeProfile(c.AppID, c.Kind, c.CredentialRef)
	if !custom && (c.AppID != "claude" || c.Kind != "subscription" || !c.usesNativeProfile()) {
		return d, failure("unsupported_credential_reference")
	}
	ctx, cancel := context.WithTimeout(ctx, 12*time.Second)
	defer cancel()
	if work == "" {
		ws, err := os.MkdirTemp("", "crew-claude-discovery-")
		if err != nil {
			return d, err
		}
		defer os.RemoveAll(ws)
		work = ws
	}
	install, err := installation(ctx, c.AppID, c.Executable, c.CredentialRef)
	if err != nil {
		return d, err
	}
	d.install = install
	authCmd := probeCommand(ctx, c.Executable, "auth", "status", "--json")
	authCmd.Dir = work
	data, authErr := authCmd.Output()
	var auth struct {
		LoggedIn                                                                          bool
		AuthMethod, APIProvider, ConfigDirectory, Email, OrgID, AccountUUID, APIKeySource string
	}
	logged := json.Unmarshal(data, &auth) == nil && authErr == nil && auth.LoggedIn
	cmd := probeCommand(ctx, c.Executable, "--print", "--verbose", "--input-format", "stream-json", "--output-format", "stream-json", "--permission-mode", "plan", "--strict-mcp-config", "--tools", "", "--no-session-persistence")
	cmd.Dir = work
	in, err := cmd.StdinPipe()
	if err != nil {
		return d, err
	}
	defer in.Close()
	out, err := cmd.StdoutPipe()
	if err != nil {
		return d, err
	}
	if err = cmd.Start(); err != nil {
		return d, failure("native_probe_failed")
	}
	defer func() { cancel(); _ = cmd.Wait() }()
	if _, err = fmt.Fprintln(in, `{"type":"control_request","request_id":"crew-init","request":{"subtype":"initialize"}}`); err != nil {
		return d, err
	}
	var account claudeAccount
	sc := bufio.NewScanner(out)
	sc.Buffer(make([]byte, 8192), 4<<20)
	initialized := false
	for sc.Scan() {
		var e struct {
			Type     string
			Response struct {
				Subtype   string
				RequestID string `json:"request_id"`
				Response  struct {
					Account claudeAccount
					Models  []struct{ Value, ResolvedModel, DisplayName string }
				}
			}
		}
		if json.Unmarshal(sc.Bytes(), &e) != nil || e.Type != "control_response" || e.Response.RequestID != "crew-init" {
			continue
		}
		if e.Response.Subtype != "success" {
			break
		}
		account = e.Response.Response.Account
		seen := map[string]bool{}
		for _, m := range e.Response.Response.Models {
			if !claudeModelID.MatchString(m.Value) || !claudeModelID.MatchString(m.ResolvedModel) || seen[m.Value] {
				continue
			}
			seen[m.Value] = true
			d.catalog.Candidates = append(d.catalog.Candidates, ClaudeModelCandidate{m.Value, m.DisplayName, m.ResolvedModel})
		}
		initialized = true
		break
	}
	if !logged {
		d.catalog.Connection = "unavailable"
		return d, failure("native_login_unverified")
	}
	if !initialized || auth.ConfigDirectory == "" || auth.APIProvider != "firstParty" || account.APIProvider != "firstParty" {
		return d, failure("native_source_unknown")
	}
	// The CLI text status includes the effective endpoint from its settings,
	// even when the parent environment has no ANTHROPIC_BASE_URL.
	selected := anthropicAPI
	status := probeCommand(ctx, c.Executable, "auth", "status", "--text")
	status.Dir = work
	info, err := status.Output()
	if err != nil {
		return d, failure("native_source_unknown")
	}
	token, key := "", ""
	for _, line := range strings.Split(string(info), "\n") {
		label, value, found := strings.Cut(strings.TrimSpace(line), ":")
		if !found {
			continue
		}
		value = strings.TrimSpace(value)
		switch label {
		case "Anthropic base URL":
			selected = strings.TrimRight(value, "/")
		case "Auth token":
			token = value
		case "API key":
			key = value
		}
	}
	if custom {
		source, ok := claudeGatewaySource(selected, token, key, auth.AuthMethod, auth.APIKeySource, account)
		if !ok {
			return d, failure("native_source_unknown")
		}
		d.keySource = source
		d.catalog.AuthMethod = "native_gateway"
		evidence, _ := json.Marshal([]string{install.ProviderScope, auth.ConfigDirectory, c.Kind, c.CredentialRef, selected, token, key})
		d.route = fmt.Sprintf("claude-gateway:%x", sha256.Sum256(evidence))
	} else {
		d.catalog.AuthMethod = auth.AuthMethod
		if !claudeLoginMatches(auth.AuthMethod, auth.Email, account) || account.APIKeySource != "" && account.APIKeySource != "none" || token != "" && token != "CLAUDE_CODE_OAUTH_TOKEN" || key != "" || origin != "" && selected != origin {
			return d, failure("native_source_unknown")
		}
		for _, key := range []string{"ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_CUSTOM_HEADERS", "ANTHROPIC_API_KEY_FILE_DESCRIPTOR", "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX", "CLAUDE_CODE_USE_FOUNDRY", "CLAUDE_CODE_USE_GATEWAY"} {
			if _, set := os.LookupEnv(key); set {
				return d, failure("native_source_unknown")
			}
		}
		d.keySource = "none"
		if auth.AccountUUID != "" && account.AccountUUID != "" && auth.AccountUUID != account.AccountUUID {
			return d, failure("native_source_unknown")
		}
		if auth.OrgID != "" && account.OrganizationUUID != "" && auth.OrgID != account.OrganizationUUID {
			return d, failure("native_source_unknown")
		}
		matchedID := auth.AccountUUID != "" && auth.AccountUUID == account.AccountUUID
		matchedEmail := auth.Email != "" && strings.EqualFold(account.Email, auth.Email)
		switch {
		case matchedID:
			d.accountRef = fmt.Sprintf("%x", sha256.Sum256([]byte(auth.AccountUUID)))
		case matchedEmail:
			d.accountRef = fmt.Sprintf("%x", sha256.Sum256([]byte(strings.ToLower(auth.Email))))
		}
		if d.accountRef != "" {
			d.catalog.Identity = "reported"
		}
		identity, _ := json.Marshal([]any{install.ProviderScope, auth.ConfigDirectory, auth.AuthMethod, auth.Email, auth.OrgID, auth.AccountUUID, account, selected})
		d.route = fmt.Sprintf("claude:%x", sha256.Sum256(identity))
	}
	catalog, _ := json.Marshal([]any{d.route, c.ID, d.catalog.Candidates})
	d.catalog.CandidateScope = fmt.Sprintf("%x", sha256.Sum256(catalog))
	d.catalog.Connection = "logged_in"
	return d, nil
}

func verifyClaudeSelection(ctx context.Context, c Channel, scope, value, origin string) (ChannelProbe, error) {
	return verifyClaudeSelectionWithin(ctx, c, scope, value, origin, 35*time.Second)
}

func verifyClaudeSelectionWithin(ctx context.Context, c Channel, scope, value, origin string, timeout time.Duration) (ChannelProbe, error) {
	p := ChannelProbe{Connection: "unknown"}
	d, err := discoverClaude(ctx, c, origin, "")
	p.AuthMethod = d.catalog.AuthMethod
	if ctx.Err() != nil {
		return p, ctx.Err()
	}
	if err != nil {
		return p, err
	}
	if scope == "" || scope != d.catalog.CandidateScope {
		return p, failure("candidate_changed")
	}
	model := ""
	for _, m := range d.catalog.Candidates {
		if m.Value == value {
			model = m.ResolvedModel
			break
		}
	}
	if model == "" {
		return p, failure("model_not_found")
	}
	replyTimeout := failure("claude_verification_timeout")
	replyCtx, cancelReply := context.WithTimeoutCause(ctx, timeout, replyTimeout)
	defer cancelReply()
	ws, err := os.MkdirTemp("", "crew-claude-check-")
	if err != nil {
		return p, err
	}
	defer os.RemoveAll(ws)
	cmd := probeCommand(replyCtx, c.Executable, "--print", "--verbose", "--output-format", "stream-json", "--permission-mode", "plan", "--strict-mcp-config", "--tools", "", "--model", model, "--max-turns", "1", "--no-session-persistence", "--settings", claudeVerificationSettings)
	cmd.Dir = ws
	cmd.Stdin = strings.NewReader("Reply with OK.")
	out, err := cmd.StdoutPipe()
	if err != nil {
		return p, err
	}
	if err = cmd.Start(); err != nil {
		if replyCtx.Err() == context.Canceled {
			return p, replyCtx.Err()
		}
		return p, failure("native_probe_failed")
	}
	defer func() {
		if cmd.ProcessState == nil {
			cancelReply()
			_ = cmd.Wait()
		}
	}()
	stream := nativeStream{provider: "claude", workspace: ws}
	sc := bufio.NewScanner(out)
	sc.Buffer(make([]byte, 8192), 1<<20)
	for sc.Scan() {
		_, _, parseErr := stream.read(sc.Bytes())
		if stream.session != "" && stream.keySource != d.keySource {
			return p, failure("native_source_unknown")
		}
		if stream.problem != "" {
			return p, failure(stream.problem)
		}
		if parseErr != nil {
			return p, parseErr
		}
	}
	if sc.Err() != nil || cmd.Wait() != nil {
		if context.Cause(replyCtx) == replyTimeout {
			return p, replyTimeout
		}
		if replyCtx.Err() != nil {
			return p, replyCtx.Err()
		}
		return p, failure("server_auth_unverified")
	}
	if !stream.complete || !stream.serviceTurn || stream.session == "" || stream.answer == "" || stream.answer != stream.assistantText {
		return p, failure("server_auth_unverified")
	}
	if !claudeModelID.MatchString(stream.actualModel) || stream.actualModel != model || claudeProfile(c.AppID, c.Kind, c.CredentialRef) && !stream.serviceOnActualModel {
		return p, failure("channel_model_unverified")
	}
	cancelReply()
	// Discovery has its own deadline. A confirmed model reply no longer uses
	// the reply budget, but cancellation of the verification still applies.
	after, err := discoverClaude(ctx, c, origin, ws)
	if ctx.Err() != nil {
		return p, ctx.Err()
	}
	if err != nil || after.catalog.CandidateScope == "" {
		return p, failure("claude_route_recheck_unverified")
	}
	if after.catalog.CandidateScope != scope {
		return p, failure("candidate_changed")
	}
	after.install.ProviderScope = d.route
	p.Connection = "verified"
	p.Installation = &after.install
	if after.catalog.Identity == "reported" {
		p.ModelEvidenceScope = d.route
	}
	p.Models = []string{model}
	return p, nil
}

func claudeProfile(app, kind, ref string) bool {
	return app == "claude" && (kind == "api" || kind == "relay") && ref == "claude-profile:"+kind
}

// Use only labels reported by the CLI. Neither an endpoint nor a credential
// source label establishes an account, billing relationship or quota pool.
func claudeGatewaySource(endpoint, token, key, method, statusKey string, account claudeAccount) (string, bool) {
	u, err := url.Parse(endpoint)
	if err != nil || u.Hostname() == "" || u.User != nil || u.RawQuery != "" || u.ForceQuery || u.Fragment != "" || strings.EqualFold(strings.TrimSuffix(u.Hostname(), "."), "api.anthropic.com") {
		return "", false
	}
	ip := net.ParseIP(u.Hostname())
	if u.Scheme != "https" && !(u.Scheme == "http" && (ip != nil && ip.IsLoopback() || strings.EqualFold(u.Hostname(), "localhost"))) {
		return "", false
	}
	if token != "" && token != "ANTHROPIC_AUTH_TOKEN" || key != "" && key != "ANTHROPIC_API_KEY" || statusKey != key {
		return "", false
	}
	if key == "" {
		if account.APIKeySource != "" && account.APIKeySource != "none" {
			return "", false
		}
	} else if account.APIKeySource != key {
		return "", false
	}
	if token != "" {
		if method != "oauth_token" || account.TokenSource != token {
			return "", false
		}
	} else if key == "" || method != "api_key" || account.TokenSource != "" && account.TokenSource != "none" {
		return "", false
	}
	if key != "" {
		return key, true
	}
	return "none", true
}

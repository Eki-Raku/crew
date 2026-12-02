package execution

import (
	"bufio"
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"os"
	"regexp"
	"strings"
	"time"
)

const anthropicAPI = "https://api.anthropic.com"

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
	catalog ClaudeCatalog
	install Installation
	route   string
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
	if c.AppID != "claude" || c.Kind != "subscription" || !c.usesNativeProfile() {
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
		LoggedIn                                                            bool
		AuthMethod, APIProvider, ConfigDirectory, Email, OrgID, AccountUUID string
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
	d.catalog.AuthMethod = auth.AuthMethod
	if !initialized || auth.ConfigDirectory == "" || auth.APIProvider != "firstParty" || account.APIProvider != "firstParty" || account.APIKeySource != "" && account.APIKeySource != "none" {
		return d, failure("native_source_unknown")
	}
	if !claudeLoginMatches(auth.AuthMethod, auth.Email, account) {
		return d, failure("native_source_unknown")
	}
	for _, key := range []string{"ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_CUSTOM_HEADERS", "ANTHROPIC_API_KEY_FILE_DESCRIPTOR", "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX", "CLAUDE_CODE_USE_FOUNDRY", "CLAUDE_CODE_USE_GATEWAY"} {
		if _, set := os.LookupEnv(key); set {
			return d, failure("native_source_unknown")
		}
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
	for _, line := range strings.Split(string(info), "\n") {
		if endpoint, found := strings.CutPrefix(strings.TrimSpace(line), "Anthropic base URL:"); found {
			selected = strings.TrimRight(strings.TrimSpace(endpoint), "/")
		}
		if token, ok := strings.CutPrefix(strings.TrimSpace(line), "Auth token:"); ok && strings.TrimSpace(token) != "CLAUDE_CODE_OAUTH_TOKEN" {
			return d, failure("native_source_unknown")
		}
		if strings.HasPrefix(strings.TrimSpace(line), "API key:") {
			return d, failure("native_source_unknown")
		}
	}
	if origin != "" && selected != origin {
		return d, failure("native_source_unknown")
	}
	if auth.AccountUUID != "" && account.AccountUUID != "" && auth.AccountUUID != account.AccountUUID {
		return d, failure("native_source_unknown")
	}
	if auth.OrgID != "" && account.OrganizationUUID != "" && auth.OrgID != account.OrganizationUUID {
		return d, failure("native_source_unknown")
	}
	if auth.Email != "" && strings.EqualFold(account.Email, auth.Email) || auth.AccountUUID != "" && auth.AccountUUID == account.AccountUUID {
		d.catalog.Identity = "reported"
	}
	identity, _ := json.Marshal([]any{install.ProviderScope, auth.ConfigDirectory, auth.AuthMethod, auth.Email, auth.OrgID, auth.AccountUUID, account, selected})
	d.route = fmt.Sprintf("claude:%x", sha256.Sum256(identity))
	catalog, _ := json.Marshal([]any{d.route, c.ID, d.catalog.Candidates})
	d.catalog.CandidateScope = fmt.Sprintf("%x", sha256.Sum256(catalog))
	d.catalog.Connection = "logged_in"
	return d, nil
}

func verifyClaudeSelection(ctx context.Context, c Channel, scope, value, origin string) (ChannelProbe, error) {
	p := ChannelProbe{Connection: "unknown"}
	d, err := discoverClaude(ctx, c, origin, "")
	p.AuthMethod = d.catalog.AuthMethod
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
	ctx, cancel := context.WithTimeout(ctx, 35*time.Second)
	defer cancel()
	ws, err := os.MkdirTemp("", "crew-claude-check-")
	if err != nil {
		return p, err
	}
	defer os.RemoveAll(ws)
	cmd := probeCommand(ctx, c.Executable, "--print", "--verbose", "--output-format", "stream-json", "--permission-mode", "plan", "--strict-mcp-config", "--tools", "", "--model", model, "--max-turns", "1", "--no-session-persistence")
	cmd.Dir = ws
	cmd.Env = append(cmd.Env, "CLAUDE_CODE_MAX_RETRIES=0")
	cmd.Stdin = strings.NewReader("Reply with OK.")
	out, err := cmd.StdoutPipe()
	if err != nil {
		return p, err
	}
	if err = cmd.Start(); err != nil {
		return p, failure("native_probe_failed")
	}
	defer func() {
		if cmd.ProcessState == nil {
			cancel()
			_ = cmd.Wait()
		}
	}()
	stream := nativeStream{provider: "claude", workspace: ws}
	sc := bufio.NewScanner(out)
	sc.Buffer(make([]byte, 8192), 1<<20)
	for sc.Scan() {
		_, _, parseErr := stream.read(sc.Bytes())
		if stream.session != "" && stream.keySource != "none" {
			return p, failure("native_source_unknown")
		}
		if stream.problem != "" {
			return p, failure(stream.problem)
		}
		if parseErr != nil {
			return p, parseErr
		}
	}
	if sc.Err() != nil || cmd.Wait() != nil || !stream.complete || !stream.serviceTurn || stream.session == "" || stream.answer == "" || stream.answer != stream.assistantText {
		return p, failure("server_auth_unverified")
	}
	if !claudeModelID.MatchString(stream.actualModel) || stream.actualModel != model {
		return p, failure("channel_model_unverified")
	}
	after, err := discoverClaude(ctx, c, origin, ws)
	if err != nil || after.catalog.CandidateScope != scope {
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

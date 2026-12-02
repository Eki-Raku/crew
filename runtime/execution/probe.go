package execution

import (
	"bufio"
	"context"
	"encoding/json"
	"os/exec"
	"path/filepath"
	"strings"
	"time"

	"crew.local/runtime/internal/nativeenv"
)

type ChannelProbe struct {
	ModelEvidenceScope string        `json:"model_evidence_scope,omitempty"`
	QuotaGroupID       string        `json:"quota_group_id,omitempty"`
	Quota              string        `json:"quota_status,omitempty"`
	Installation       *Installation `json:"installation,omitempty"`
	Connection         string        `json:"connection"`
	AuthMethod         string        `json:"auth_method"`
	Models             []string      `json:"models"`
}

// ProbeChannel verifies an existing native subscription or named Codex provider.
// Claude requires an explicit model selection through VerifyClaudeModel.
func ProbeChannel(ctx context.Context, c Channel) (ChannelProbe, error) {
	p := ChannelProbe{Connection: "unknown"}
	if claudeProfile(c.AppID, c.Kind, c.CredentialRef) {
		return p, failure("model_selection_required")
	}
	named := selectedProvider(c.AppID, c.Kind, c.CredentialRef)
	if !named && c.Kind != "subscription" || c.AppID == "grokbot" {
		return p, failure("unsupported_channel_probe")
	}
	if !named && !c.usesNativeProfile() {
		return p, failure("unsupported_credential_reference")
	}
	if !filepath.IsAbs(c.Executable) {
		return p, failure("executable_unavailable")
	}
	ctx, cancel := context.WithTimeout(ctx, 25*time.Second)
	defer cancel()
	pre, err := installation(ctx, c.AppID, c.Executable, c.CredentialRef)
	if err != nil {
		return p, err
	}
	var route providerRoute
	if named {
		route, err = readProvider(ctx, c.Executable, c.CredentialRef)
		if err != nil {
			return p, err
		}
		p.Models, err = route.catalog(ctx)
		if err != nil {
			return p, err
		}
		p.AuthMethod = "provider_env"
		p.Connection = "verified"
	} else {
		switch c.AppID {
		case "codex":
			p, err = probeCodex(ctx, c.Executable)
			if err != nil {
				return p, err
			}
		case "antigravity":
			var usage struct {
				Status  string
				Command struct {
					Name string
					Data struct{ Groups []json.RawMessage }
				}
			}
			b, err := probeCommand(ctx, c.Executable, "usage", "--json").Output()
			if err == nil && json.Unmarshal(b, &usage) == nil && usage.Status == "SUCCESS" && usage.Command.Name == "usage" && len(usage.Command.Data.Groups) > 0 {
				p.Connection = "verified"
				p.AuthMethod = "native_account"
			} else {
				p.Connection = "unavailable"
			}
			b, err = probeCommand(ctx, c.Executable, "models").Output()
			if err == nil {
				for _, line := range strings.Split(string(b), "\n") {
					id, _, found := strings.Cut(line, "\t")
					if found && id != "" {
						p.Models = append(p.Models, id)
					}
				}
			}
		case "claude":
			return p, failure("model_selection_required")
		default:
			return p, failure("unsupported_channel_probe")
		}
	}
	if p.Connection != "verified" {
		return p, failure("channel_unavailable")
	}
	post, err := installation(ctx, c.AppID, c.Executable, c.CredentialRef)
	if err != nil || post != pre {
		p.Connection = "unknown"
		return p, failure("installation_changed")
	}
	if named {
		again, err := readProvider(ctx, c.Executable, c.CredentialRef)
		if err != nil || again != route {
			return ChannelProbe{Connection: "unknown"}, failure("provider_route_changed")
		}
		post.ProviderScope = route.scope(post.ProviderScope)
	}
	p.Installation = &post
	return p, nil
}
func probeCommand(ctx context.Context, program string, args ...string) *exec.Cmd {
	cmd := exec.CommandContext(ctx, program, args...)
	cmd.Env = nativeenv.ForCLI()
	cmd.WaitDelay = time.Second
	return cmd
}

func probeCodex(ctx context.Context, program string) (ChannelProbe, error) {
	return codexAccount(ctx, program, true)
}

type callCodexRPC func(method string, params, result any) bool

func withCodexAccountRPC(ctx context.Context, program, cwd string, read func(callCodexRPC) error) error {
	cmd := probeCommand(ctx, program, "app-server", "--listen", "stdio://", "-c", `model_provider="openai"`)
	cmd.Dir = cwd
	in, err := cmd.StdinPipe()
	if err != nil {
		return err
	}
	defer in.Close()
	out, err := cmd.StdoutPipe()
	if err != nil {
		return err
	}
	if err = cmd.Start(); err != nil {
		return failure("executable_unavailable")
	}
	defer func() { in.Close(); _ = cmd.Process.Kill(); _ = cmd.Wait() }()
	enc := json.NewEncoder(in)
	scan := bufio.NewScanner(out)
	scan.Buffer(make([]byte, 8192), 4<<20)
	var serial int
	call := func(method string, params any, result any) bool {
		serial++
		if enc.Encode(map[string]any{"id": serial, "method": method, "params": params}) != nil {
			return false
		}
		for scan.Scan() {
			var response struct {
				ID     int
				Result json.RawMessage
			}
			if json.Unmarshal(scan.Bytes(), &response) == nil && response.ID == serial {
				return len(response.Result) > 0 && json.Unmarshal(response.Result, result) == nil
			}
		}
		return false
	}
	var init struct{ UserAgent string }
	if !call("initialize", map[string]any{"clientInfo": map[string]string{"name": "crew", "version": "1"}, "capabilities": struct{}{}}, &init) || init.UserAgent == "" {
		return failure("native_probe_failed")
	}
	if enc.Encode(map[string]string{"method": "initialized"}) != nil {
		return failure("native_probe_failed")
	}
	return read(call)
}

func codexAccount(ctx context.Context, program string, catalog bool) (ChannelProbe, error) {
	p := ChannelProbe{Connection: "unavailable"}
	err := withCodexAccountRPC(ctx, program, "", func(call callCodexRPC) error {
		var account struct{ Account struct{ Type string } }
		var limits codexLimits
		if call("account/read", struct{}{}, &account) && account.Account.Type == "chatgpt" {
			p.AuthMethod = "chatgpt"
			if call("account/rateLimits/read", struct{}{}, &limits) && limits.RateLimits.PlanType != "" {
				p.Connection = "verified"
				p.Quota = limits.status()
				p.QuotaGroupID = limits.group()
			}
		}
		if !catalog {
			return nil
		}
		var cursor *string
		var models []string
		for page := 0; page < 20; page++ {
			var list struct {
				Data       []struct{ ID string }
				NextCursor *string
			}
			if !call("model/list", map[string]any{"limit": 100, "cursor": cursor, "modelProvider": "openai"}, &list) || list.Data == nil {
				break
			}
			if models == nil {
				models = []string{}
			}
			for _, m := range list.Data {
				if m.ID != "" {
					models = append(models, m.ID)
				}
			}
			if list.NextCursor == nil {
				p.Models = models
				break
			}
			cursor = list.NextCursor
		}
		return nil
	})
	if err == nil && catalog && p.Connection != "verified" {
		err = failure("channel_unavailable")
	}
	return p, err
}

// CheckCodexResumeSubscription asks the CLI about its current effective route
// and auth type in this workspace. It requests neither tokens nor model turns.
func CheckCodexResumeSubscription(ctx context.Context, program, workspace string) error {
	ctx, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()
	return withCodexAccountRPC(ctx, program, workspace, func(call callCodexRPC) error {
		var routes struct {
			DefaultProviderID string
			Data              []struct {
				ID       string
				BaseURL  *string
				Settings struct{ Type string }
			}
		}
		if !call("modelProvider/list", struct{}{}, &routes) || routes.DefaultProviderID != "openai" {
			return failure("codex_subscription_unverified")
		}
		builtin := false
		for _, route := range routes.Data {
			if route.ID != "openai" {
				continue
			}
			if route.Settings.Type != "openai" || route.BaseURL != nil || builtin {
				return failure("codex_subscription_unverified")
			}
			builtin = true
		}
		var account struct {
			Account            struct{ Type string }
			RequiresOpenaiAuth bool
		}
		if !builtin || !call("account/read", map[string]bool{"refreshToken": false}, &account) ||
			account.Account.Type != "chatgpt" || !account.RequiresOpenaiAuth {
			return failure("codex_subscription_unverified")
		}
		return nil
	})
}

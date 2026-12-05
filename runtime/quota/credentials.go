package quota

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"time"
)

// Credentials exist only within a fetch. AccountID is an identity supplied by
// the CLI login record, never a credential-derived identifier.
type Credentials struct {
	AccessToken, RefreshToken, AccountID string
	ClientID, ClientSecret               string
	ExpiresAt                            time.Time
}

type CredentialSource interface {
	Read(context.Context, string) (Credentials, error)
}

const (
	AuthExpired          = "auth_expired"
	RequestFailed        = "request_failed"
	ParseFailed          = "parse_failed"
	NotSignedIn          = "not_signed_in"
	KeychainDenied       = "keychain_denied"
	CredentialIncomplete = "credential_incomplete"
	CLIMissing           = "cli_missing"
	RateLimited          = "rate_limited"
	TOSBlocked           = "tos_blocked"
	Disabled             = "disabled"
)

type credentialError string

func (e credentialError) Error() string { return string(e) }

// CLICredentials reads the selected CLI's own store on demand.
type CLICredentials struct {
	Home, CodexHome, ClaudeHome, AntigravityFile string
	NoKeychain                                   bool
	// GOOS and RunKeychain allow offline tests to exercise the macOS path.
	GOOS        string
	RunKeychain func(context.Context, string, ...string) ([]byte, error)
	readFile    func(string, string) (Credentials, error)
}

func CLIHomeCredentials(home string) CLICredentials {
	agyHome := os.Getenv("ANTIGRAVITY_HOME")
	if agyHome == "" {
		agyHome = filepath.Join(home, ".gemini", "antigravity-cli")
	}
	return CLICredentials{Home: home, CodexHome: os.Getenv("CODEX_HOME"), ClaudeHome: os.Getenv("CLAUDE_CONFIG_DIR"),
		AntigravityFile: filepath.Join(agyHome, "antigravity-oauth-token")}
}

func (f CLICredentials) Read(ctx context.Context, app string) (Credentials, error) {
	c, denied, err := f.read(ctx, app, false)
	if denied && err == credentialError(NotSignedIn) {
		return Credentials{}, credentialError(KeychainDenied)
	}
	return c, err
}

func (f CLICredentials) keychainEnabled() bool {
	goos := f.GOOS
	if goos == "" {
		goos = runtime.GOOS
	}
	return goos == "darwin" && !f.NoKeychain && os.Getenv("CREW_QUOTA_KEYCHAIN") != "off"
}

func (f CLICredentials) read(ctx context.Context, app string, skipClaudeKeychain bool) (Credentials, bool, error) {
	var file, service, account string
	switch app {
	case "codex":
		dir := f.CodexHome
		if dir == "" {
			dir = filepath.Join(f.Home, ".codex")
		}
		canonical, err := filepath.EvalSymlinks(dir)
		if err != nil {
			canonical = dir
		}
		sum := sha256.Sum256([]byte(canonical))
		service, account = "Codex Auth", fmt.Sprintf("cli|%x", sum[:8])
		file = filepath.Join(dir, "auth.json")
	case "claude":
		dir := f.ClaudeHome
		if dir == "" {
			dir = filepath.Join(f.Home, ".claude")
		}
		service = "Claude Code-credentials"
		file = filepath.Join(dir, ".credentials.json")
	case "antigravity":
		file = f.AntigravityFile
	}
	var denied bool
	if ctx.Err() == nil && service != "" && !skipClaudeKeychain && f.keychainEnabled() {
		c, keychainDenied, err := f.readKeychain(ctx, app, service, account)
		if err == nil {
			return c, false, nil
		}
		denied = keychainDenied
		if app == "codex" && (err == credentialError(ParseFailed) || err == credentialError(NotSignedIn)) {
			return c, false, err
		}
	}
	if ctx.Err() != nil {
		return Credentials{}, denied, credentialError(RequestFailed)
	}
	readFile := f.readFile
	if readFile == nil {
		readFile = readCredentialFile
	}
	c, err := readFile(app, file)
	return c, denied, err
}

func (f CLICredentials) readKeychain(ctx context.Context, app, service, account string) (Credentials, bool, error) {
	args := []string{"find-generic-password", "-s", service, "-w"}
	if account != "" {
		args = append(args, "-a", account)
	}
	timeout := requestTimeout
	if app == "claude" {
		timeout = 10 * time.Second
	}
	keyCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	run := f.RunKeychain
	if run == nil {
		run = runKeychain
	}
	out, err := run(keyCtx, "/usr/bin/security", args...)
	defer clear(out)
	if err == nil {
		c, err := decodeCredential(app, out)
		return c, false, err
	}
	// A missing item can be checked again on the next scheduled read. Other
	// nonzero exit statuses can indicate a denial or cancelled prompt.
	var exit interface{ ExitCode() int }
	denied := app == "claude" && errors.As(err, &exit) && exit.ExitCode() > 0 && exit.ExitCode() != 44
	if app == "claude" && keyCtx.Err() == context.DeadlineExceeded && ctx.Err() == nil {
		denied = true
	}
	return Credentials{}, denied, credentialError(RequestFailed)
}

func runKeychain(ctx context.Context, program string, args ...string) ([]byte, error) {
	cmd := exec.CommandContext(ctx, program, args...)
	cmd.Stderr = io.Discard
	return cmd.Output()
}

func readCredentialFile(app, path string) (Credentials, error) {
	if path == "" {
		return Credentials{}, credentialError(NotSignedIn)
	}
	info, err := os.Stat(path)
	if errors.Is(err, os.ErrNotExist) {
		return Credentials{}, credentialError(NotSignedIn)
	}
	if err != nil || !info.Mode().IsRegular() {
		return Credentials{}, credentialError(RequestFailed)
	}
	f, err := os.Open(path)
	if err != nil {
		return Credentials{}, credentialError(RequestFailed)
	}
	defer f.Close()
	raw, err := io.ReadAll(io.LimitReader(f, 1<<20+1))
	defer clear(raw)
	if err != nil {
		return Credentials{}, credentialError(RequestFailed)
	}
	if len(raw) > 1<<20 {
		return Credentials{}, credentialError(ParseFailed)
	}
	return decodeCredential(app, raw)
}

func decodeCredential(app string, raw []byte) (Credentials, error) {
	var c Credentials
	switch app {
	case "codex":
		var saved struct {
			Mode   string `json:"auth_mode"`
			Tokens struct {
				Access  string `json:"access_token"`
				Account string `json:"account_id"`
			}
		}
		if json.Unmarshal(raw, &saved) != nil {
			return c, credentialError(ParseFailed)
		}
		if saved.Mode != "" && saved.Mode != "chatgpt" {
			return c, credentialError(NotSignedIn)
		}
		c.AccessToken, c.AccountID = saved.Tokens.Access, saved.Tokens.Account
		c.ExpiresAt = jwtExpiry(c.AccessToken)
	case "claude":
		type oauth struct {
			AccessToken, AccountUuid string
			ExpiresAt                json.RawMessage
		}
		var saved struct {
			OAuth  *oauth `json:"claudeAiOauth"`
			Legacy *oauth `json:"claude.ai_oauth"`
		}
		defer func() {
			if saved.OAuth != nil {
				clear(saved.OAuth.ExpiresAt)
			}
			if saved.Legacy != nil {
				clear(saved.Legacy.ExpiresAt)
			}
		}()
		if json.Unmarshal(raw, &saved) != nil {
			return c, credentialError(ParseFailed)
		}
		token := saved.OAuth
		if token == nil {
			token = saved.Legacy
		}
		if token != nil {
			c.AccessToken, c.AccountID, c.ExpiresAt = token.AccessToken, token.AccountUuid, credentialExpiry(token.ExpiresAt)
		}
	case "antigravity":
		type googleToken struct {
			RefreshToken string `json:"refresh_token"`
		}
		var saved struct {
			googleToken
			Token        googleToken
			Email        string
			ClientID     string `json:"client_id"`
			ClientSecret string `json:"client_secret"`
		}
		if json.Unmarshal(raw, &saved) != nil {
			return c, credentialError(ParseFailed)
		}
		c.RefreshToken = first(saved.Token.RefreshToken, saved.RefreshToken)
		c.AccountID, c.ClientID, c.ClientSecret = saved.Email, saved.ClientID, saved.ClientSecret
	}
	if c.AccessToken == "" && c.RefreshToken == "" {
		return Credentials{}, credentialError(NotSignedIn)
	}
	return c, nil
}

func credentialExpiry(raw json.RawMessage) time.Time {
	var n int64
	if json.Unmarshal(raw, &n) == nil && n > 0 {
		if n >= 1_000_000_000_000 {
			return time.UnixMilli(n)
		}
		return time.Unix(n, 0)
	}
	var t time.Time
	_ = json.Unmarshal(raw, &t)
	return t
}

func jwtExpiry(token string) time.Time {
	_, claims, found := strings.Cut(token, ".")
	claims, _, signed := strings.Cut(claims, ".")
	if !found || !signed {
		return time.Time{}
	}
	raw, err := base64.RawURLEncoding.DecodeString(claims)
	if err != nil {
		return time.Time{}
	}
	defer clear(raw)
	var payload struct{ Exp json.RawMessage }
	_ = json.Unmarshal(raw, &payload)
	// The unverified payload is only a hint to skip expired access. Account
	// identity is taken from the CLI login or an authenticated response.
	return credentialExpiry(payload.Exp)
}

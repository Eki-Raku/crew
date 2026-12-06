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
	"unicode/utf8"
)

// Credentials exist only within a fetch. AccountID is an identity supplied by
// the CLI login record, never a credential-derived identifier.
type Credentials struct {
	AccessToken, RefreshToken, AccountID string
	ExpiresAt, RefreshExpiresAt          time.Time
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
	Home, CodexHome, ClaudeHome, AgyConfigDir string
	NoKeychain                                bool
	// GOOS and RunKeychain allow offline tests to exercise the macOS path.
	GOOS        string
	RunKeychain func(context.Context, string, ...string) ([]byte, error)
	readFile    func(string, string) (Credentials, error)
}

func CLIHomeCredentials(home string) CLICredentials {
	return CLICredentials{Home: home, CodexHome: os.Getenv("CODEX_HOME"), ClaudeHome: os.Getenv("CLAUDE_CONFIG_DIR"),
		AgyConfigDir: first(os.Getenv("CREW_AGY_CONFIG_DIR"), os.Getenv("ANTIGRAVITY_HOME"))}
}

func (f CLICredentials) Read(ctx context.Context, app string) (Credentials, error) {
	c, denied, err := f.read(ctx, app, false)
	if denied && (err == credentialError(NotSignedIn) || err == credentialError(CredentialIncomplete)) {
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
		if dir == "" && f.Home != "" {
			dir = filepath.Join(f.Home, ".claude")
		}
		service = "Claude Code-credentials"
		if dir != "" {
			file = filepath.Join(dir, ".credentials.json")
		}
		account = os.Getenv("USER")
	default:
		return Credentials{}, false, credentialError(NotSignedIn)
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
	if app == "claude" {
		keyCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
		defer cancel()
		accounts := []string{""}
		if account != "" {
			accounts = []string{account, ""}
		}
		for _, candidate := range accounts {
			out, err := f.keychainSecret(keyCtx, service, candidate)
			if err != nil {
				clear(out)
				if keychainExit(err) == 44 {
					continue
				}
				denied := keychainExit(err) > 0 || keyCtx.Err() == context.DeadlineExceeded && ctx.Err() == nil
				return Credentials{}, denied, credentialError(RequestFailed)
			}
			c, err := decodeCredential(app, out)
			clear(out)
			if err == nil {
				return c, false, nil
			}
		}
		return Credentials{}, false, credentialError(NotSignedIn)
	}
	keyCtx, cancel := context.WithTimeout(ctx, requestTimeout)
	defer cancel()
	out, err := f.keychainSecret(keyCtx, service, account)
	defer clear(out)
	if err != nil {
		return Credentials{}, false, credentialError(RequestFailed)
	}
	c, err := decodeCredential(app, out)
	return c, false, err
}

func (f CLICredentials) keychainSecret(ctx context.Context, service, account string) ([]byte, error) {
	if !f.keychainEnabled() {
		return nil, credentialError(Disabled)
	}
	args := []string{"find-generic-password", "-s", service}
	if account != "" {
		args = append(args, "-a", account)
	}
	run := f.RunKeychain
	if run == nil {
		run = runKeychain
	}
	return run(ctx, "/usr/bin/security", append(args, "-w")...)
}

func keychainExit(err error) int {
	var exit interface{ ExitCode() int }
	if errors.As(err, &exit) {
		return exit.ExitCode()
	}
	return -1
}

func runKeychain(ctx context.Context, program string, args ...string) ([]byte, error) {
	if program == "/usr/bin/security" && os.Getenv("CREW_QUOTA_KEYCHAIN") == "off" {
		return nil, credentialError(Disabled)
	}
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
		return Credentials{}, credentialFileError(app)
	}
	f, err := os.Open(path)
	if err != nil {
		return Credentials{}, credentialFileError(app)
	}
	defer f.Close()
	raw, err := io.ReadAll(io.LimitReader(f, 1<<20+1))
	defer clear(raw)
	if err != nil {
		return Credentials{}, credentialFileError(app)
	}
	if len(raw) > 1<<20 {
		return Credentials{}, credentialError(ParseFailed)
	}
	return decodeCredential(app, raw)
}

func credentialFileError(app string) error {
	if app == "claude" {
		return credentialError(ParseFailed)
	}
	return credentialError(RequestFailed)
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
		return decodeClaudeCredential(raw)
	}
	if c.AccessToken == "" && c.RefreshToken == "" {
		return Credentials{}, credentialError(NotSignedIn)
	}
	return c, nil
}

func decodeClaudeCredential(raw []byte) (Credentials, error) {
	var saved struct {
		OAuth  json.RawMessage `json:"claudeAiOauth"`
		Legacy json.RawMessage `json:"claude.ai_oauth"`
	}
	defer func() { clear(saved.OAuth); clear(saved.Legacy) }()
	if !utf8.Valid(raw) || json.Unmarshal(raw, &saved) != nil {
		return Credentials{}, credentialError(ParseFailed)
	}
	entry := saved.OAuth
	if len(entry) == 0 {
		entry = saved.Legacy
	}
	var oauth struct {
		AccessToken, AccountUuid, RefreshToken string
		ExpiresAt, RefreshTokenExpiresAt       json.RawMessage
	}
	defer func() { clear(oauth.ExpiresAt); clear(oauth.RefreshTokenExpiresAt) }()
	if len(entry) == 0 || string(entry) == "null" {
		return Credentials{}, credentialError(CredentialIncomplete)
	}
	if json.Unmarshal(entry, &oauth) != nil {
		return Credentials{}, credentialError(ParseFailed)
	}
	if oauth.AccessToken == "" {
		return Credentials{}, credentialError(CredentialIncomplete)
	}
	return Credentials{AccessToken: oauth.AccessToken, AccountID: oauth.AccountUuid, RefreshToken: oauth.RefreshToken,
		ExpiresAt: claudeExpiry(oauth.ExpiresAt), RefreshExpiresAt: claudeExpiry(oauth.RefreshTokenExpiresAt)}, nil
}

func claudeExpiry(raw json.RawMessage) time.Time {
	var n uint64
	if string(raw) != "null" && json.Unmarshal(raw, &n) == nil {
		if n > 1_000_000_000_000 {
			n /= 1000
		}
		return time.Unix(int64(n), 0)
	}
	var stamp string
	if json.Unmarshal(raw, &stamp) == nil {
		for _, layout := range []string{time.RFC3339Nano, "2006-01-02T15:04:05"} {
			if t, err := time.Parse(layout, stamp); err == nil && t.Unix() >= 0 {
				return t
			}
		}
	}
	return time.Time{}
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

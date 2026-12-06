package quota

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	q "crew.local/runtime/internal/quotareading"
)

const (
	agyTimeout = 30 * time.Second
	agySource  = "agy-usage"
)

func (f CLICredentials) agyRoot() (string, bool) {
	dir := f.AgyConfigDir
	if dir == "" {
		return filepath.Join(f.Home, ".gemini"), false
	}
	dir = filepath.Clean(dir)
	switch filepath.Base(dir) {
	case "antigravity-cli", "antigravity", "config":
		if parent := filepath.Dir(dir); parent != "." {
			dir = parent
		}
	}
	return dir, true
}

func (f CLICredentials) agyGateway() bool {
	if f.Home == "" && f.AgyConfigDir == "" {
		return false
	}
	root, _ := f.agyRoot()
	raw := readQuotaJSON(filepath.Join(root, "config", "config.json"))
	defer clear(raw)
	var document struct{ Gateway struct{ Enabled bool } }
	return json.Unmarshal(raw, &document) == nil && document.Gateway.Enabled
}

func agyUsesKeychain() bool {
	if strings.EqualFold(os.Getenv("AGY_ADC_AUTH"), "true") {
		return false
	}
	for _, key := range []string{"SSH_CONNECTION", "SSH_CLIENT", "SSH_TTY", "AGY_CLI_FORCE_FILE_TOKEN_STORAGE"} {
		if _, set := os.LookupEnv(key); set {
			return false
		}
	}
	return true
}

func agyLogin(raw []byte, at time.Time) (string, bool) {
	raw = bytes.TrimSpace(raw)
	if payload, ok := bytes.CutPrefix(raw, []byte("go-keyring-base64:")); ok {
		decoded := make([]byte, base64.StdEncoding.DecodedLen(len(payload)))
		defer clear(decoded)
		n, err := base64.StdEncoding.Decode(decoded, payload)
		if err != nil {
			return "", false
		}
		raw = decoded[:n]
	}
	var login struct {
		Token struct {
			Access  json.RawMessage `json:"access_token"`
			Refresh json.RawMessage `json:"refresh_token"`
			Expiry  json.RawMessage `json:"expiry"`
		}
		Email json.RawMessage `json:"id_token_email"`
	}
	token := &login.Token
	defer func() {
		clear(token.Access)
		clear(token.Refresh)
		clear(token.Expiry)
		clear(login.Email)
	}()
	if !utf8.Valid(raw) || json.Unmarshal(raw, &login) != nil {
		return "", false
	}
	var access, refresh, email string
	_ = json.Unmarshal(token.Access, &access)
	_ = json.Unmarshal(token.Refresh, &refresh)
	_ = json.Unmarshal(login.Email, &email)
	var expiry string
	current := len(token.Expiry) == 0 || string(token.Expiry) == "null"
	if !current && json.Unmarshal(token.Expiry, &expiry) == nil {
		t, err := time.Parse(time.RFC3339Nano, expiry)
		current = err == nil && t.Unix() > at.Unix()
	}
	return accountRef(email, access, refresh), refresh != "" || access != "" && current
}

// ReadAntigravityUsage reads the CLI's current official subscription. The
// caller owns the returned buffer and must clear it after parsing.
func (f CLICredentials) ReadAntigravityUsage(ctx context.Context, runner CommandRunner, program string, at time.Time, skipKeychain bool) ([]byte, string, string) {
	if f.agyGateway() {
		return nil, "", NotSignedIn
	}
	if program == "" || runner == nil {
		return nil, "", CLIMissing
	}
	var account string
	if f.keychainEnabled() && agyUsesKeychain() {
		if skipKeychain {
			// Without a usable pre-check agy could try an interactive sign-in.
			return nil, "", KeychainDenied
		}
		keyCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
		raw, err := f.keychainSecret(keyCtx, "gemini", "antigravity")
		cancel()
		defer clear(raw)
		if keychainExit(err) == 44 {
			return nil, "", AuthExpired
		}
		if err != nil {
			if keychainExit(err) > 0 || errors.Is(keyCtx.Err(), context.DeadlineExceeded) && ctx.Err() == nil {
				return nil, "", KeychainDenied
			}
			return nil, "", RequestFailed
		}
		if !utf8.Valid(raw) {
			return nil, "", RequestFailed
		}
		var valid bool
		account, valid = agyLogin(raw, at)
		if !valid {
			return nil, "", AuthExpired
		}
	}
	command := f.agyCommand(program, "--print", "/usage", "--output-format", "json")
	ctx, cancel := context.WithTimeout(ctx, agyTimeout)
	defer cancel()
	raw, err := runner.Run(ctx, command)
	if ctx.Err() != nil || err != nil {
		clear(raw)
		var exit interface{ ExitCode() int }
		if ctx.Err() == nil && errors.As(err, &exit) && exit.ExitCode() >= 0 {
			return nil, account, ParseFailed
		}
		return nil, account, RequestFailed
	}
	return raw, account, ""
}

// AntigravityModelsCommand prepares the CLI query without reading credentials.
func AntigravityModelsCommand(home, program string) Command {
	return CLIHomeCredentials(home).agyCommand(program, "models")
}

func (f CLICredentials) agyCommand(program string, args ...string) Command {
	if root, override := f.agyRoot(); override {
		args = append([]string{"--gemini_dir=" + root}, args...)
	}
	env := quotaEnv(f.Home, "SSH_CONNECTION", "SSH_CLIENT", "SSH_TTY",
		"AGY_ADC_AUTH", "AGY_CLI_FORCE_FILE_TOKEN_STORAGE", "GOOGLE_APPLICATION_CREDENTIALS")
	env = append(env, "AGY_CLI_DISABLE_AUTO_UPDATE=true")
	if runtime.GOOS == "windows" {
		env = append(env, "NoDefaultCurrentDirectoryInExePath=1", "PATH=")
	}
	return Command{Program: program, Dir: neutralDir(f.Home), Env: env, Args: args, Capture: true}
}

func (f Fallbacks) antigravity(ctx context.Context, program string, at time.Time, skipKeychain bool) readResult {
	raw, account, code := f.Local.ReadAntigravityUsage(ctx, f.Commands, program, at, skipKeychain)
	defer clear(raw)
	if code != "" {
		return readResult{AccountRef: account, Code: code, Transient: code == RequestFailed,
			KeychainDenied: code == KeychainDenied && !skipKeychain}
	}
	return complete(readResult{AccountRef: account}, q.Antigravity(raw))
}

type agyShellResult struct {
	program string
	at      time.Time
}

var agyShellCache = struct {
	sync.Mutex
	entries map[[2]string]agyShellResult
}{entries: map[[2]string]agyShellResult{}}

// FindAntigravity follows CC Switch's installed-binary search. A manually
// selected Crew path takes precedence and remains subject to the same checks.
func FindAntigravity(ctx context.Context, runner CommandRunner, home, selected string) (string, error) {
	if selected != "" {
		if isAgyBinary(selected) {
			return selected, nil
		}
		return "", exec.ErrNotFound
	}
	dirs := filepath.SplitList(os.Getenv("PATH"))
	dirs = append(dirs, filepath.Join(home, ".local", "bin"))
	name := "agy"
	if runtime.GOOS == "windows" {
		name = "agy.exe"
		if local := os.Getenv("LOCALAPPDATA"); filepath.IsAbs(local) {
			dirs = append(dirs, filepath.Join(local, "agy", "bin"))
		}
	} else {
		dirs = append(dirs, "/opt/homebrew/bin", "/usr/local/bin")
	}
	dirs = append(dirs, filepath.Join(home, ".gemini", "bin"))
	for _, dir := range dirs {
		if path := filepath.Join(dir, name); isAgyBinary(path) {
			return path, nil
		}
	}
	if shell := os.Getenv("SHELL"); runtime.GOOS != "windows" && filepath.IsAbs(shell) {
		if runner != nil && CLIHomeCredentials(home).agyGateway() {
			runner = nil
		}
		if found := agyFromShell(ctx, runner, home, shell); found != "" {
			return found, nil
		}
	}
	return "", exec.ErrNotFound
}

func isAgyBinary(path string) bool {
	if !filepath.IsAbs(path) || runtime.GOOS == "windows" && !strings.EqualFold(filepath.Ext(path), ".exe") {
		return false
	}
	info, err := os.Stat(path)
	if err != nil || !info.Mode().IsRegular() || runtime.GOOS != "windows" && info.Mode().Perm()&0111 == 0 {
		return false
	}
	f, err := os.Open(path)
	if err != nil {
		return false
	}
	defer f.Close()
	var head [256]byte
	n, err := f.Read(head[:])
	return (err == nil || errors.Is(err, io.EOF)) && !bytes.Contains(head[:n], []byte("cc-switch-agy-wrapper"))
}

func agyFromShell(ctx context.Context, runner CommandRunner, home, shell string) string {
	agyShellCache.Lock()
	defer agyShellCache.Unlock()
	key := [2]string{home, shell}
	if cached, ok := agyShellCache.entries[key]; ok &&
		(isAgyBinary(cached.program) || cached.program == "" && time.Since(cached.at) < time.Minute) {
		return cached.program
	}
	if runner == nil {
		return ""
	}
	probe := func(args ...string) string {
		probeCtx, cancel := context.WithTimeout(ctx, 2*time.Second)
		defer cancel()
		raw, err := runner.Run(probeCtx, Command{Program: shell, Dir: neutralDir(home), Env: quotaEnv(home), Args: args, Capture: true})
		defer clear(raw)
		if err == nil && utf8.Valid(raw) {
			lines := strings.Split(string(raw), "\n")
			for i := len(lines) - 1; i >= 0; i-- {
				if path := strings.TrimSpace(lines[i]); filepath.IsAbs(path) {
					if isAgyBinary(path) {
						return path
					}
					return ""
				}
			}
		}
		return ""
	}
	found := probe("-l", "-c", "command -v agy")
	if base := filepath.Base(shell); found == "" && (base == "zsh" || base == "bash") {
		found = probe("-l", "-i", "-c", "command -v agy")
	}
	agyShellCache.entries[key] = agyShellResult{program: found, at: time.Now()}
	return found
}

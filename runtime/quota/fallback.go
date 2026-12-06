package quota

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"os"
	"os/exec"
	"path/filepath"

	q "crew.local/runtime/internal/quotareading"
)

type CodexAppServer interface {
	ReadRateLimits(context.Context, string) (json.RawMessage, string, error)
}

type Command struct {
	Program, Dir string
	Args, Env    []string
	Capture      bool
}

type CommandRunner interface {
	Run(context.Context, Command) ([]byte, error)
}

type Fallbacks struct {
	Codex    CodexAppServer
	Commands CommandRunner
	Local    CLICredentials
}

func (f Fallbacks) codex(ctx context.Context, program string) (string, readResult) {
	if f.Codex == nil {
		return "", readResult{}
	}
	const name = "app-server"
	if program == "" {
		return name, readResult{Code: CLIMissing}
	}
	ctx, cancel := context.WithTimeout(ctx, requestTimeout)
	defer cancel()
	body, account, err := f.Codex.ReadRateLimits(ctx, program)
	defer clear(body)
	if err != nil {
		code := RequestFailed
		if errors.Is(err, os.ErrNotExist) || errors.Is(err, exec.ErrNotFound) {
			code = CLIMissing
		}
		return name, readResult{Code: code}
	}
	if len(body) == 0 || string(body) == "null" {
		return name, readResult{Code: NotSignedIn}
	}
	return name, complete(readResult{AccountRef: accountRef(account)}, q.Codex(body))
}

func quotaEnv(home string, extra ...string) []string {
	env := []string{"HOME=" + home}
	keys := []string{"PATH", "USER", "LOGNAME", "SHELL", "LANG", "LC_ALL", "TMPDIR", "TEMP", "TMP", "SystemRoot",
		"APPDATA", "LOCALAPPDATA", "USERPROFILE", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_RUNTIME_DIR",
		"DBUS_SESSION_BUS_ADDRESS", "HTTPS_PROXY", "HTTP_PROXY", "ALL_PROXY", "NO_PROXY",
		"https_proxy", "http_proxy", "all_proxy", "no_proxy", "SSL_CERT_FILE", "SSL_CERT_DIR", "NODE_EXTRA_CA_CERTS"}
	for _, key := range append(keys, extra...) {
		if val, ok := os.LookupEnv(key); ok {
			env = append(env, key+"="+val)
		}
	}
	return env
}

func neutralDir(home string) string {
	dir := os.TempDir()
	if info, err := os.Stat(dir); !filepath.IsAbs(dir) || err != nil || !info.IsDir() {
		return home
	}
	return dir
}

func readQuotaJSON(path string) []byte {
	const maxSize = 8 << 20
	info, err := os.Stat(path)
	if err != nil || !info.Mode().IsRegular() || info.Size() > maxSize {
		return nil
	}
	f, err := os.Open(path)
	if err != nil {
		return nil
	}
	defer f.Close()
	raw, err := io.ReadAll(io.LimitReader(f, maxSize+1))
	if err != nil || len(raw) > maxSize {
		clear(raw)
		return nil
	}
	return raw
}

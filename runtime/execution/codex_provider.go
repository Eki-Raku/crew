package execution

import (
	"bufio"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"net"
	"net/url"
	"os"
	"os/exec"
	"regexp"
	"strconv"
	"strings"
)

const providerPrefix = "codex-provider:"

var providerName = regexp.MustCompile(`^[a-zA-Z][a-zA-Z0-9_-]{0,63}$`)
var envName = regexp.MustCompile(`^[a-zA-Z_][a-zA-Z0-9_]{0,127}$`)

// providerRoute contains only fields from Codex's redacted modelProvider/list.
type providerRoute struct{ ID, BaseURL, EnvKey string }

func selectedProvider(app, kind, ref string) bool {
	return app == "codex" && (kind == "api" || kind == "relay") && strings.HasPrefix(ref, providerPrefix) && providerName.MatchString(strings.TrimPrefix(ref, providerPrefix))
}

func readProvider(ctx context.Context, program, ref string) (providerRoute, error) {
	var route providerRoute
	cmd := probeCommand(ctx, program, "app-server", "--listen", "stdio://")
	// Load the user's provider settings without applying the task workspace's configuration.
	dir, err := os.MkdirTemp("", "crew-provider-")
	if err != nil {
		return route, err
	}
	defer os.RemoveAll(dir)
	cmd.Dir = dir
	in, err := cmd.StdinPipe()
	if err != nil {
		return route, err
	}
	out, err := cmd.StdoutPipe()
	if err != nil {
		return route, err
	}
	if err = cmd.Start(); err != nil {
		return route, err
	}
	defer func() { in.Close(); _ = cmd.Process.Kill(); _ = cmd.Wait() }()
	encoder := json.NewEncoder(in)
	scanner := bufio.NewScanner(out)
	scanner.Buffer(make([]byte, 8192), 1<<20)
	call := func(id int, method string, params any, result any) bool {
		if encoder.Encode(map[string]any{"id": id, "method": method, "params": params}) != nil {
			return false
		}
		for scanner.Scan() {
			var m struct {
				ID     int
				Result json.RawMessage
			}
			if json.Unmarshal(scanner.Bytes(), &m) == nil && m.ID == id {
				return json.Unmarshal(m.Result, result) == nil
			}
		}
		return false
	}
	var init struct{ UserAgent string }
	if !call(1, "initialize", map[string]any{"clientInfo": map[string]string{"name": "crew", "version": "1"}, "capabilities": struct{}{}}, &init) || init.UserAgent == "" || encoder.Encode(map[string]string{"method": "initialized"}) != nil {
		return route, failure("provider_route_unverified")
	}
	var list struct {
		Data []struct {
			ID, BaseURL string
			Settings    struct {
				Type string
				Auth struct{ Mode, EnvKey string }
			}
		}
	}
	if !call(2, "modelProvider/list", struct{}{}, &list) {
		return route, failure("provider_route_unverified")
	}
	for _, p := range list.Data {
		if providerPrefix+p.ID != ref {
			continue
		}
		u, err := url.Parse(p.BaseURL)
		if err != nil || u.Hostname() == "" || u.User != nil || u.RawQuery != "" || u.ForceQuery || u.Fragment != "" || (u.Scheme != "https" && !(u.Scheme == "http" && net.ParseIP(u.Hostname()).IsLoopback())) || strings.ContainsAny(p.BaseURL, "\r\n") {
			break
		}
		if p.Settings.Type != "customGateway" || p.Settings.Auth.Mode != "environmentVariable" || !envName.MatchString(p.Settings.Auth.EnvKey) {
			break
		}
		return providerRoute{p.ID, strings.TrimRight(p.BaseURL, "/"), p.Settings.Auth.EnvKey}, nil
	}
	return route, failure("provider_route_unverified")
}

func (p providerRoute) scope(native string) string {
	b, _ := json.Marshal([]string{native, p.ID, p.BaseURL, p.EnvKey})
	return fmt.Sprintf("provider:%x", sha256.Sum256(b))
}

func (p providerRoute) args() []string {
	prefix := "model_providers." + p.ID + "."
	return []string{"-c", "model_provider=" + strconv.Quote(p.ID), "-c", prefix + "base_url=" + strconv.Quote(p.BaseURL), "-c", prefix + "env_key=" + strconv.Quote(p.EnvKey), "-c", prefix + `wire_api="responses"`}
}

// The HTTP client expands the existing provider's environment reference itself.
// The application receives only the response, never a credential or a header.
func (p providerRoute) catalog(ctx context.Context) ([]string, error) {
	fetch := func(auth bool) ([]byte, string, error) {
		args := []string{"--disable", "--silent", "--globoff", "--max-time", "8", "--max-filesize", "1048576", "--proto", "=https,http", "--write-out", "\n%{http_code}"}
		if auth {
			args = append(args, "--variable", "%"+p.EnvKey, "--expand-header", "Authorization: Bearer {{"+p.EnvKey+"}}")
		}
		cmd := exec.CommandContext(ctx, "curl", append(args, "--url", p.BaseURL+"/models")...)
		b, err := cmd.Output()
		if err != nil {
			return nil, "", failure("provider_catalog_unverified")
		}
		i := bytes.LastIndexByte(b, '\n')
		if i < 0 {
			return nil, "", failure("provider_catalog_unverified")
		}
		return b[:i], string(b[i+1:]), nil
	}
	_, status, err := fetch(false)
	if err != nil || (status != "401" && status != "403") {
		return nil, failure("provider_auth_unverified")
	}
	b, status, err := fetch(true)
	if err != nil || status != "200" {
		return nil, failure("provider_auth_unverified")
	}
	var list struct {
		Data    []struct{ ID string }
		HasMore bool `json:"has_more"`
	}
	if json.Unmarshal(b, &list) != nil || len(list.Data) == 0 || list.HasMore {
		return nil, failure("provider_catalog_unverified")
	}
	models := make([]string, 0, len(list.Data))
	seen := map[string]bool{}
	for _, m := range list.Data {
		if strings.TrimSpace(m.ID) != m.ID || m.ID == "" || seen[m.ID] {
			return nil, failure("provider_catalog_unverified")
		}
		seen[m.ID] = true
		models = append(models, m.ID)
	}
	return models, nil
}

package main

import (
	"crew.local/runtime/domain"
	"crew.local/runtime/execution"
	"errors"
	"os/exec"
	"slices"
)

var verifyAgain = errors.New("渠道的程序、配置或模型缺少匹配的核验记录，请在「接入渠道」重新验证")

func (d *Desktop) boundRoute(id, app, model string) (domain.ChannelBinding, error) {
	var ch domain.ChannelBinding
	d.org.mu.Lock()
	defer d.org.mu.Unlock()
	store, err := d.domainStore()
	if err != nil {
		return ch, err
	}
	b, err := store.ChannelBinding(d.ctx, id)
	if err != nil || b.AppID != app || !slices.Contains(b.Models, model) {
		return ch, verifyAgain
	}
	d.pathsMu.Lock()
	selected := d.paths[app]
	d.pathsMu.Unlock()
	candidate := b.ExecutablePath
	if selected != "" {
		candidate = selected
	} else {
		name := map[string]string{"codex": "codex", "antigravity": "agy", "claude": "claude"}[app]
		if found, err := exec.LookPath(name); err == nil {
			candidate = found
		}
	}
	if candidate != b.ExecutablePath {
		return ch, verifyAgain
	}
	if b.Kind == "api" || b.Kind == "relay" || b.AppID == "claude" {
		// The runner rechecks the verified provider identity immediately before launch.
		// NativeProfileScope alone identifies the installation, not its named provider.
		return b, nil
	}
	scope, err := execution.NativeProfileScope(app, candidate, b.Fingerprint)
	if err != nil || scope != b.ProviderScope {
		return ch, verifyAgain
	}
	return b, nil
}

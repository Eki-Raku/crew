package main

import (
	"context"
	"encoding/json"
	"errors"
	"log"
	"os"
	"runtime/debug"

	"crew.local/runtime/discovery"
	"crew.local/runtime/domain"
	"crew.local/runtime/execution"
	"crew.local/runtime/quota"
)

type quotaCLI struct{}

func (quotaCLI) ReadRateLimits(ctx context.Context, program string) (json.RawMessage, string, error) {
	return execution.ReadCodexDisplayQuota(ctx, program)
}
func (d *Desktop) startLocalQuota(ctx context.Context) {
	home, err := os.UserHomeDir()
	if err != nil {
		log.Print("quota code=home_unavailable")
		return
	}
	d.org.mu.Lock()
	defer d.org.mu.Unlock()
	store, err := d.domainStore()
	if err != nil {
		log.Print("quota code=store_unavailable")
		return
	}
	version := "0.0.0-dev"
	if build, ok := debug.ReadBuildInfo(); ok && build.Main.Version != "" && build.Main.Version != "(devel)" {
		version = build.Main.Version
	}
	local := quota.CLIHomeCredentials(home)
	cli := execution.QuotaCommandRunner{}
	d.startQuota(ctx, quota.Options{
		Store: store,
		Resolve: func(provider string) (string, error) {
			return d.quotaExecutable(ctx, cli, home, provider)
		},
		PassiveResolve: func(provider string) (string, error) {
			return d.quotaExecutable(ctx, nil, home, provider)
		},
		Web:      quota.NewFetcher(local, quota.Endpoints{}, nil, version),
		Fallback: quota.Fallbacks{Codex: quotaCLI{}, Commands: cli, Local: local},
		Report:   func(code string) { log.Printf("quota code=%s", code) },
	})
}

// The caller owns the organization lock while publishing the collector.
func (d *Desktop) startQuota(ctx context.Context, opt quota.Options) {
	d.org.quota.Store(quota.Start(ctx, opt))
}

func (d *Desktop) quotaExecutable(ctx context.Context, cli quota.CommandRunner, home, provider string) (string, error) {
	d.pathsMu.Lock()
	selected := d.paths[provider]
	d.pathsMu.Unlock()
	if provider == "antigravity" {
		return quota.FindAntigravity(ctx, cli, home, selected)
	}
	return discovery.LocalExecutable(provider, selected)
}

func (d *Desktop) callQuota(req domain.MVPRequest) (domain.MVPReply, error) {
	var args struct {
		Project string `json:"project_id"`
		Channel string `json:"channel_id"`
		Enabled *bool  `json:"web_read_enabled"`
	}
	if json.Unmarshal(req.Data, &args) != nil || args.Project == "" || args.Channel == "" ||
		req.Op == "quota.settings.update" && args.Enabled == nil {
		return domain.MVPFailure("invalid_request", "请选择项目和额度渠道，并提供所需设置。"), nil
	}
	d.org.mu.Lock()
	c, store := d.org.quota.Load(), d.org.store
	d.org.mu.Unlock()
	if c == nil {
		return domain.MVPFailure("unavailable", "额度采集器当前不可用。"), nil
	}
	status, err := c.Status(d.ctx, args.Project, args.Channel)
	switch {
	case errors.Is(err, quota.ErrUnknownChannel):
		return domain.MVPFailure("not_found", "找不到该项目的本机订阅渠道。"), nil
	case err != nil:
		return domain.MVPFailure("unavailable", "暂时无法读取额度状态。"), nil
	}
	switch req.Op {
	case "quota.refresh":
		status, err = c.Refresh(d.ctx, args.Project, args.Channel)
	case "quota.settings.update":
		settings := domain.ChannelCollectorSettings{WebReadEnabled: *args.Enabled}
		if !*args.Enabled {
			reason := "user"
			settings.DisabledReason = &reason
		}
		if err = store.SetChannelCollectorSettings(d.ctx, status.ChannelID, settings); err == nil {
			status, err = c.Status(d.ctx, args.Project, args.Channel)
		}
	}
	if err != nil {
		return domain.MVPFailure("unavailable", "暂时无法更新额度状态。"), nil
	}
	return domain.MVPReply{OK: true, Data: status}, nil
}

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
func (quotaCLI) Run(ctx context.Context, program string, args ...string) ([]byte, error) {
	if len(args) != 2 || args[0] != "usage" || args[1] != "--json" {
		return nil, errors.New("unsupported quota command")
	}
	return execution.ReadAntigravityUsage(ctx, program, "")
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
	d.startQuota(ctx, quota.Options{
		Store: store, Resolve: d.quotaExecutable,
		Web:      quota.NewFetcher(quota.CLIHomeCredentials(home), quota.Endpoints{}, nil, version),
		Fallback: quota.Fallbacks{Codex: quotaCLI{}, Commands: quotaCLI{}},
		Report:   func(code string) { log.Printf("quota code=%s", code) },
	})
}

// The caller owns the organization lock while publishing the collector.
func (d *Desktop) startQuota(ctx context.Context, opt quota.Options) {
	d.org.quota.Store(quota.Start(ctx, opt))
}

func (d *Desktop) quotaExecutable(provider string) (string, error) {
	d.pathsMu.Lock()
	selected := d.paths[provider]
	d.pathsMu.Unlock()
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

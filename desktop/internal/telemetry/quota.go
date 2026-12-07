package telemetry

import (
	"context"
	"encoding/json"
	"errors"
	"log"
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

// StartLocalQuota starts the collector using native credentials and CLI discovery.
func StartLocalQuota(ctx context.Context, home string, store *domain.Store, selectedPath func(string) string) *quota.Collector {
	version := "0.0.0-dev"
	if build, ok := debug.ReadBuildInfo(); ok && build.Main.Version != "" && build.Main.Version != "(devel)" {
		version = build.Main.Version
	}
	local := quota.CLIHomeCredentials(home)
	cli := execution.QuotaCommandRunner{}
	return quota.Start(ctx, quota.Options{
		Store: store,
		Resolve: func(provider string) (string, error) {
			return QuotaExecutable(ctx, home, provider, selectedPath(provider))
		},
		Web:      quota.NewFetcher(local, quota.Endpoints{}, nil, version),
		Fallback: quota.Fallbacks{Codex: quotaCLI{}, Commands: cli, Local: local},
		Report:   func(code string) { log.Printf("quota code=%s", code) },
	})
}

// QuotaExecutable resolves the selected CLI and falls back to local discovery.
func QuotaExecutable(ctx context.Context, home, provider, selected string) (string, error) {
	resolve := func(path string) (string, error) {
		if provider == "antigravity" {
			return quota.FindAntigravity(ctx, nil, home, path)
		}
		return discovery.LocalExecutable(provider, path)
	}
	if selected != "" {
		if program, err := resolve(selected); err == nil {
			return program, nil
		}
	}
	return resolve("")
}

// CallQuota handles the MVP requests backed by the local quota collector.
func CallQuota(ctx context.Context, c *quota.Collector, store *domain.Store, req domain.MVPRequest) (domain.MVPReply, error) {
	if req.Op == domain.MVPMachineQuotaOp {
		if len(req.Data) != 0 {
			var args map[string]json.RawMessage
			if json.Unmarshal(req.Data, &args) != nil || args == nil || len(args) != 0 {
				return domain.MVPFailure("invalid_request", "读取本机额度无需参数。"), nil
			}
		}
		if c == nil {
			return domain.MVPFailure("unavailable", "额度采集器当前不可用。"), nil
		}
		status, err := c.MachineStatus(ctx)
		if err != nil {
			return domain.MVPFailure("unavailable", "暂时无法读取本机额度。"), nil
		}
		return domain.MVPReply{OK: true, Data: status}, nil
	}
	var args struct {
		Project string `json:"project_id"`
		Channel string `json:"channel_id"`
		Enabled *bool  `json:"web_read_enabled"`
	}
	if json.Unmarshal(req.Data, &args) != nil || args.Channel == "" ||
		args.Project == "" && (req.Op == "quota.status.read" || !domain.IsMachineQuotaChannel(args.Channel)) ||
		req.Op == "quota.settings.update" && args.Enabled == nil {
		return domain.MVPFailure("invalid_request", "请选择额度渠道并提供所需设置。项目渠道需要项目 ID。"), nil
	}
	if c == nil {
		return domain.MVPFailure("unavailable", "额度采集器当前不可用。"), nil
	}
	status, err := c.Status(ctx, args.Project, args.Channel)
	switch {
	case errors.Is(err, quota.ErrUnknownChannel):
		return domain.MVPFailure("not_found", "找不到该项目的本机订阅渠道。"), nil
	case err != nil:
		return domain.MVPFailure("unavailable", "暂时无法读取额度状态。"), nil
	}
	switch req.Op {
	case "quota.refresh":
		status, err = c.Refresh(ctx, args.Project, args.Channel)
	case "quota.settings.update":
		settings := domain.ChannelCollectorSettings{WebReadEnabled: *args.Enabled}
		if !*args.Enabled {
			reason := "user"
			settings.DisabledReason = &reason
		}
		if args.Project == "" {
			err = store.SetMachineCollectorSettings(ctx, status.ChannelID, settings)
		} else {
			err = store.SetProjectQuotaSettings(ctx, status.ChannelID, settings)
		}
		if err == nil {
			status, err = c.Status(ctx, args.Project, args.Channel)
		}
	}
	if err != nil {
		return domain.MVPFailure("unavailable", "暂时无法更新额度状态。"), nil
	}
	return domain.MVPReply{OK: true, Data: status}, nil
}

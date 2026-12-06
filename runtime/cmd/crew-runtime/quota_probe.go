package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"io"
	"path/filepath"
	"runtime/debug"
	"strings"

	"crew.local/runtime/discovery"
	"crew.local/runtime/execution"
	"crew.local/runtime/quota"
)

func localQuotaProbe(credentials quota.CLICredentials) quota.ProbeOptions {
	version := "0.0.0-dev"
	if build, ok := debug.ReadBuildInfo(); ok && build.Main.Version != "" && build.Main.Version != "(devel)" {
		version = build.Main.Version
	}
	cli := execution.ReadOnlyQuotaCLI{Home: credentials.Home}
	return quota.ProbeOptions{
		Web:      quota.NewFetcher(credentials, quota.Endpoints{}, nil, version),
		Fallback: quota.Fallbacks{Codex: cli, Commands: cli, Local: credentials},
		Resolve: func(app string) (string, error) {
			if app == "antigravity" {
				return quota.FindAntigravity(context.Background(), cli, credentials.Home, "")
			}
			return discovery.LocalExecutableInHome(app, credentials.Home)
		},
	}
}

func quotaProbeCommand(ctx context.Context, args []string, out io.Writer, options func(quota.CLICredentials) quota.ProbeOptions) error {
	flags := flag.NewFlagSet("quota-probe", flag.ContinueOnError)
	flags.SetOutput(io.Discard)
	home := flags.String("home", "", "")
	selected := flags.String("channels", "codex,claude,antigravity", "")
	noKeychain := flags.Bool("no-keychain", false, "skip Crew Keychain lookups and pre-checks")
	if err := flags.Parse(args); err != nil || flags.NArg() != 0 || *home == "" {
		return errors.New("invalid_arguments")
	}
	dir, err := filepath.Abs(*home)
	if err != nil {
		return errors.New("invalid_arguments")
	}
	var channels []string
	seen := map[string]bool{}
	for _, raw := range strings.Split(*selected, ",") {
		app := strings.TrimSpace(raw)
		switch app {
		case "codex", "claude", "antigravity":
		default:
			return errors.New("invalid_arguments")
		}
		if !seen[app] {
			channels = append(channels, app)
			seen[app] = true
		}
	}
	credentials := quota.CLIHomeCredentials(dir)
	credentials.NoKeychain = *noKeychain
	if err := json.NewEncoder(out).Encode(quota.Probe(ctx, channels, options(credentials))); err != nil {
		return errors.New("output_failed")
	}
	return nil
}

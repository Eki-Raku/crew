package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"io"

	"crew.local/runtime/domain"
	"crew.local/runtime/usagescan"
)

var errUsageScanFailed = errors.New("usage scan failed")

type usageScanSummary struct {
	Sources         usagescan.Sources `json:"sources"`
	RecordsImported int               `json:"records_imported"`
	CrewImported    int               `json:"crew_records_imported"`
	NonCrewImported int               `json:"non_crew_records_imported"`
	UndatedSessions int               `json:"undated_sessions"`
	ZstdDecoded     int               `json:"zstd_decoded"`
	ErrorCode       string            `json:"error_code,omitempty"`
}

func usageScanCommand(ctx context.Context, args []string, out io.Writer) error {
	flags := flag.NewFlagSet("usage-scan", flag.ContinueOnError)
	flags.SetOutput(io.Discard)
	machine := flags.String("machine-dir", "", "")
	home := flags.String("home", "", "")
	dryRun := flags.Bool("dry-run", false, "")
	var summary usageScanSummary
	if err := flags.Parse(args); err != nil || flags.NArg() != 0 || *machine == "" || *home == "" {
		summary.ErrorCode = "invalid_arguments"
	} else {
		stats, undated, err := domain.ScanMachineUsage(ctx, *machine, usagescan.HomeRoots(*home), *dryRun)
		summary.Sources = stats.Sources
		summary.RecordsImported = stats.Imported
		summary.CrewImported = stats.CrewImported
		summary.NonCrewImported = stats.NonCrewImported
		summary.UndatedSessions = undated
		summary.ZstdDecoded = stats.CompressedDecoded
		if err != nil {
			summary.ErrorCode = "scan_failed"
		}
	}
	if err := json.NewEncoder(out).Encode(summary); err != nil || summary.ErrorCode != "" {
		return errUsageScanFailed
	}
	return nil
}

package telemetry

import (
	"context"
	"errors"
	"log"

	"crew.local/runtime/usagescan"
)

// StartUsageScan starts the local usage scheduler with desktop logging.
func StartUsageScan(ctx context.Context, store usagescan.Store, roots usagescan.Roots) *usagescan.Scheduler {
	return usagescan.Start(ctx, store, roots, reportUsageScan)
}

func reportUsageScan(stats usagescan.Stats, err error) {
	code := "ok"
	switch {
	case errors.Is(err, context.Canceled):
		return
	case errors.Is(err, usagescan.ErrScanPanic):
		code = "internal_error"
	case errors.Is(err, usagescan.ErrCompressed):
		code = "zstd_decode_failed"
	case err != nil:
		code = "scan_failed"
	}
	counts := stats.Sources
	log.Printf("usage_scan code=%s files_seen=%d files_skipped=%d files_imported=%d errors=%d records_imported=%d crew_records_imported=%d non_crew_records_imported=%d zstd_decoded=%d",
		code, counts.Claude.Seen+counts.Codex.Seen+counts.Antigravity.Seen,
		counts.Claude.Skipped+counts.Codex.Skipped+counts.Antigravity.Skipped,
		counts.Claude.Imported+counts.Codex.Imported+counts.Antigravity.Imported,
		counts.Claude.Errors+counts.Codex.Errors+counts.Antigravity.Errors, stats.Imported,
		stats.CrewImported, stats.NonCrewImported, stats.CompressedDecoded)
}

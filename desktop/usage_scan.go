package main

import (
	"context"
	"errors"
	"log"
	"os"

	"crew.local/runtime/usagescan"
)

func (d *Desktop) startLocalUsageScan(ctx context.Context) {
	home, err := os.UserHomeDir()
	if err != nil {
		log.Print("usage_scan code=home_unavailable")
		return
	}
	d.org.mu.Lock()
	defer d.org.mu.Unlock()
	store, err := d.domainStore()
	if err != nil {
		log.Print("usage_scan code=store_unavailable")
		return
	}
	d.startUsageScan(ctx, store, usagescan.HomeRoots(home))
}

// The startup caller holds the organization lock when publishing the scheduler.
func (d *Desktop) startUsageScan(ctx context.Context, store usagescan.Store, roots usagescan.Roots) {
	d.org.usageScan = usagescan.Start(ctx, store, roots, reportUsageScan)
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

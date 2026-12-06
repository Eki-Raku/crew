package domain

import (
	"context"
	"database/sql"
	"errors"
	"path/filepath"

	"crew.local/runtime/usagescan"
)

// ScanMachineUsage runs a diagnostic against an existing control database,
// without opening project directories or refreshing material projections.
func ScanMachineUsage(ctx context.Context, machine string, roots usagescan.Roots, dryRun bool) (usagescan.Stats, int, error) {
	path, err := filepath.Abs(filepath.Join(machine, "crew-v1", "control.sqlite3"))
	if err != nil {
		return usagescan.Stats{}, 0, err
	}
	db, err := openControlDBMode(path, "rw")
	if err != nil {
		return usagescan.Stats{}, 0, err
	}
	defer db.Close()
	if dryRun {
		tx, err := db.BeginTx(ctx, nil)
		if err != nil {
			return usagescan.Stats{}, 0, err
		}
		defer tx.Rollback()
		if err := initializeControl(tx); err != nil {
			return usagescan.Stats{}, 0, err
		}
		stats, undated, err := scanUsageSummary(ctx, usageScanPreview{usageScanReader{tx}, tx}, tx, roots)
		return stats, undated, errors.Join(err, tx.Rollback())
	}
	store := &Store{db: db}
	if err := store.initialize(); err != nil {
		return usagescan.Stats{}, 0, err
	}
	return scanUsageSummary(ctx, store, db, roots)
}

func scanUsageSummary(ctx context.Context, store usagescan.Store, q queryer, roots usagescan.Roots) (usagescan.Stats, int, error) {
	stats, scanErr := usagescan.Scan(ctx, store, roots)
	var undated int
	err := q.QueryRowContext(ctx, `SELECT count(*) FROM (`+usageHistoryUndatedFrom+
		` GROUP BY c.app_id,c.id,3 UNION ALL `+localUsageUndatedSQL+`)`).Scan(&undated)
	return stats, undated, errors.Join(scanErr, err)
}

// Each file retains the normal atomicity and deduplication behavior inside
// the outer transaction, which is always rolled back.
type usageScanPreview struct {
	usageScanReader
	tx *sql.Tx
}

func (p usageScanPreview) ApplyUsageScan(ctx context.Context, change usagescan.Change) (usagescan.Imports, error) {
	if _, err := p.tx.ExecContext(ctx, "SAVEPOINT usage_scan_file"); err != nil {
		return usagescan.Imports{}, err
	}
	written, applyErr := applyUsageScan(ctx, p.tx, change)
	if applyErr != nil {
		if _, err := p.tx.ExecContext(ctx, "ROLLBACK TO usage_scan_file"); err != nil {
			return usagescan.Imports{}, err
		}
	}
	_, err := p.tx.ExecContext(ctx, "RELEASE usage_scan_file")
	return written, errors.Join(applyErr, err)
}

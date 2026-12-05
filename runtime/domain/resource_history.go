package domain

import (
	"context"
	"encoding/json"
)

// SQLite equivalent of instantKey for validated UTC text. Keep all fractional
// digits rather than converting through SQLite's millisecond date functions.
func instantKeySQL(stamp string) string {
	return "(substr(" + stamp + ",1,19)||'.'||rtrim(substr(rtrim(" + stamp + ",'Z'),21),'0'))"
}

var resourceHistoryInstant = instantKeySQL("json_extract(body,'$.data.sampled_at')")

const resourceHistoryPredicate = `json_extract(body,'$.event')='resource.observed' AND json_type(body,'$.data.sampled_at')='text'`

var resourceHistoryIndexSQL = `CREATE INDEX IF NOT EXISTS resource_history_instant
	ON events(project_id,` + resourceHistoryInstant + `,seq) WHERE ` + resourceHistoryPredicate

var resourceHistorySQL = `SELECT body FROM events WHERE project_id=? AND ` + resourceHistoryPredicate +
	` AND ` + resourceHistoryInstant + `>=? AND ` + resourceHistoryInstant + `<? AND seq<=?
	ORDER BY ` + resourceHistoryInstant + `,seq`

// ReadResourceHistory reads raw resource events at a fixed project journal
// watermark. from and to are UTC instants defining a half-open interval.
func (s *Store) ReadResourceHistory(ctx context.Context, project, from, to string, highSeq int64) ([]json.RawMessage, error) {
	if project == "" || !validInstant(from) || !validInstant(to) || instantKey(from) >= instantKey(to) || highSeq < 0 {
		return nil, invalid("Invalid resource history interval or watermark.")
	}
	rows, err := s.db.QueryContext(ctx, resourceHistorySQL, project, instantKey(from), instantKey(to), highSeq)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	history := []json.RawMessage{}
	for rows.Next() {
		var body []byte
		if err := rows.Scan(&body); err != nil {
			return nil, err
		}
		history = append(history, body)
	}
	return history, rows.Err()
}

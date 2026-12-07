package native

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"crew.local/desktop/internal/localstate"
	"crew.local/runtime/domain"
	"crew.local/runtime/execution"
	"crew.local/runtime/projectrun"
)

// Only the desktop advances this cursor. Detached workers can append facts while it is absent.
type projectCursor struct {
	Settled   bool            `json:"settled,omitempty"`
	Opened    time.Time       `json:"desktop_started_at"`
	Confirmed time.Time       `json:"confirmed_at"`
	Count     int             `json:"events_read"`
	Last      execution.Event `json:"last_event"`
}

type projectGap struct {
	From     time.Time  `json:"from"`
	To       *time.Time `json:"to"`
	Coverage string     `json:"coverage"`
	Reason   string     `json:"reason"`
}

type projectObservation struct {
	Run        string       `json:"execution_id"`
	Connection string       `json:"connection"`
	LastSync   *time.Time   `json:"last_sync_at"`
	Gaps       []projectGap `json:"gaps"`
}

func backfill(cursor projectCursor, journal execution.Snapshot) (string, string) {
	if cursor.Count < 0 || cursor.Count > len(journal.Events) ||
		cursor.Count > 0 && journal.Events[cursor.Count-1] != cursor.Last {
		return "unknown", "独立执行日志的前后记录无法衔接"
	}
	var sources []string
	for _, ev := range journal.Events[cursor.Count:] {
		if ev.Source == "" || ev.Type == "" {
			continue
		}
		fact := ev.Source + " / " + ev.Type
		if !slices.Contains(sources, fact) {
			sources = append(sources, fact)
		}
	}
	if len(sources) == 0 {
		return "unknown", "独立执行日志中没有新增事件"
	}
	return "partial", "独立执行日志 · " + strings.Join(sources, "、")
}

// The first journal timestamp is a lower bound on independent activity. It is
// never used as a desktop confirmation if the desktop has no prior cursor.
func recoveryStart(cursor projectCursor, seen bool, opened time.Time, journal execution.Snapshot) (time.Time, string) {
	if seen {
		if !cursor.Opened.Equal(opened) {
			return cursor.Confirmed, "desktop-project-observer"
		}
	} else if len(journal.Events) > 0 && journal.Events[0].Time.Before(opened) {
		return journal.Events[0].Time, "desktop-project-first-read"
	}
	return time.Time{}, ""
}

func recordProjectGap(ctx context.Context, store *domain.Store, project string, o projectObservation, cursor projectCursor, journal execution.Snapshot, from time.Time, source string) (bool, error) {
	if slices.ContainsFunc(o.Gaps, func(g projectGap) bool { return g.From.Equal(from) }) {
		return false, nil
	}
	coverage, reason := backfill(cursor, journal)
	o.Connection, o.LastSync = "connected", &journal.ObservedAt
	o.Gaps = append(o.Gaps, projectGap{from, &journal.ObservedAt, coverage, reason})
	body, err := json.Marshal(o)
	if err != nil {
		return false, err
	}
	id := fmt.Sprintf("desktop-observation-%x", sha256.Sum256([]byte(o.Run+"/"+from.Format(time.RFC3339Nano))))
	err = store.RecordObservation(ctx, domain.Fact{ProjectID: project, EventID: id, SourceKind: "aggregator", SourceRef: source, OccurredAt: &journal.ObservedAt, Data: body})
	return err == nil, err
}

// ObserveProjectRead publishes one observation per interrupted execution. A retry after the fact
// committed but before the local cursor was replaced finds the same gap start.
func ObserveProjectRead(ctx context.Context, store *domain.Store, root string, opened time.Time, reply json.RawMessage) (bool, error) {
	var env struct {
		OK   bool
		Data struct {
			Project      struct{ ID string }
			Executions   []struct{ ID, State string }
			Observations []projectObservation
		}
	}
	if err := json.Unmarshal(reply, &env); err != nil || !env.OK {
		return false, err
	}
	p := env.Data.Project.ID
	path := filepath.Join(root, "crew-v1", "desktop-observer", fmt.Sprintf("%x.json", sha256.Sum256([]byte(p))))
	cursors := map[string]projectCursor{}
	b, err := os.ReadFile(path)
	if err == nil {
		if err := json.Unmarshal(b, &cursors); err != nil {
			return false, err
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		return false, err
	}
	changed, published := false, false
	for _, run := range env.Data.Executions {
		cursor, seen := cursors[run.ID]
		terminal := slices.Contains([]string{"exited", "failed", "stopped"}, run.State)
		if cursor.Settled {
			continue
		}
		journal, err := projectrun.ObserveJournal(root, p, run.ID)
		if errors.Is(err, os.ErrNotExist) { // Dispatch can precede creation of the journal.
			continue
		}
		if err != nil {
			return published, err
		}
		if journal.FailureCode == "partial_journal" {
			continue // Retry once the independent writer finishes its record.
		}
		from, source := recoveryStart(cursor, seen, opened, journal)
		if !from.IsZero() {
			o := projectObservation{Run: run.ID}
			for _, old := range env.Data.Observations {
				if old.Run == run.ID {
					o = old
					break
				}
			}
			recorded, err := recordProjectGap(ctx, store, p, o, cursor, journal, from, source)
			if err != nil {
				return published, err
			}
			published = published || recorded
		}
		next := projectCursor{Settled: terminal, Opened: opened, Confirmed: journal.ObservedAt, Count: len(journal.Events)}
		if next.Count > 0 {
			next.Last = journal.Events[next.Count-1]
		}
		cursors[run.ID] = next
		changed = true
	}
	if changed {
		err = localstate.WriteJSON(path, cursors)
	} else {
		err = nil
	}
	return published, err
}

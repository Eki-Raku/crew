package main

import (
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"crew.local/runtime/domain"
	"crew.local/runtime/execution"
	"crew.local/runtime/projectrun"
)

// Only the desktop advances this cursor. Detached workers can append facts while it is absent.
type projectCursor struct {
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

// A read publishes one observation per interrupted execution. A retry after the fact
// committed but before the local cursor was replaced finds the same gap start.
func (d *Desktop) observeProjectRead(store *domain.Store, reply json.RawMessage) (bool, error) {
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
	path := filepath.Join(d.org.root, "crew-v1", "desktop-observer", fmt.Sprintf("%x.json", sha256.Sum256([]byte(p))))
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
		if !seen && terminal {
			continue
		}
		if seen && terminal && cursor.Opened.Equal(d.org.opened) {
			delete(cursors, run.ID)
			changed = true
			continue
		}
		journal, err := projectrun.ObserveJournal(d.org.root, p, run.ID)
		if errors.Is(err, os.ErrNotExist) { // Dispatch can precede creation of the journal.
			continue
		}
		if err != nil {
			return published, err
		}
		if journal.FailureCode == "partial_journal" {
			continue // Retry once the independent writer finishes its record.
		}
		if seen && !cursor.Opened.Equal(d.org.opened) {
			o := projectObservation{Run: run.ID}
			for _, old := range env.Data.Observations {
				if old.Run == run.ID {
					o = old
					break
				}
			}
			if !slices.ContainsFunc(o.Gaps, func(g projectGap) bool { return g.From.Equal(cursor.Confirmed) }) {
				coverage, reason := backfill(cursor, journal)
				o.Connection, o.LastSync = "connected", &journal.ObservedAt
				o.Gaps = append(o.Gaps, projectGap{cursor.Confirmed, &journal.ObservedAt, coverage, reason})
				body, err := json.Marshal(o)
				if err != nil {
					return published, err
				}
				id := fmt.Sprintf("desktop-observation-%x", sha256.Sum256([]byte(run.ID+"/"+cursor.Confirmed.Format(time.RFC3339Nano))))
				err = store.RecordObservation(d.ctx, domain.Fact{ProjectID: p, EventID: id, SourceKind: "aggregator", SourceRef: "desktop-project-observer", OccurredAt: &journal.ObservedAt, Data: body})
				if err != nil {
					return published, err
				}
				published = true
			}
		}
		if terminal {
			delete(cursors, run.ID)
		} else {
			next := projectCursor{Opened: d.org.opened, Confirmed: journal.ObservedAt, Count: len(journal.Events)}
			if next.Count > 0 {
				next.Last = journal.Events[next.Count-1]
			}
			cursors[run.ID] = next
		}
		changed = true
	}
	if changed {
		err = writeJSON(path, cursors)
	} else {
		err = nil
	}
	return published, err
}

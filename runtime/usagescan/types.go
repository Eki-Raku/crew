// Package usagescan imports usage from local logs for Crew-attributed native sessions.
package usagescan

import (
	"context"
	"errors"
	"path/filepath"
	"time"

	q "crew.local/runtime/internal/quotareading"
)

const (
	Claude      = "claude"
	Codex       = "codex"
	Antigravity = "antigravity"
)

// Roots contains the Claude projects directory, both Codex log directories,
// and the Gemini directory (which contains the antigravity* profiles).
// Empty roots are disabled.
type Roots struct {
	ClaudeProjects, CodexSessions, CodexArchived, Gemini string
}

func HomeRoots(home string) Roots {
	return Roots{
		ClaudeProjects: filepath.Join(home, ".claude", "projects"),
		CodexSessions:  filepath.Join(home, ".codex", "sessions"),
		CodexArchived:  filepath.Join(home, ".codex", "archived_sessions"),
		Gemini:         filepath.Join(home, ".gemini"),
	}
}

type Session struct{ Provider, NativeID string }

type Target struct{ ProjectID, ChannelID string }

type Record struct {
	ReceiptID, Source, Model                    string
	ClaudeRequestID                             string
	OccurredAt                                  *time.Time
	SourceOffset                                string
	Input, CacheRead, CacheWrite, Output, Total *int64
	OutputIncludesReasoning                     *bool
}

// Checkpoint identifies a physical file. Root and Path are hashes of local
// paths. ParserState contains only usage parser counters and metadata.
type Checkpoint struct {
	Provider, Identity, Root, Path  string
	Size, Mtime, Offset, Revision   int64
	Head, BeforeOffset, ParserState string
	Tombstone                       bool
}

type Change struct {
	Prior, Next      Checkpoint
	Retire           Checkpoint // Replaced physical file at the same path, if any.
	Session          Session
	Target           Target
	Records          []Record
	CodexProviderRef string // Hash of the bound rollout header model_provider.
	Quota            map[[3]string]q.TimedWindow
	Replay           func(func(Record) error) error // Stream a validated batch into the store.
	Verify           func() error                   // Check the source again before committing.
}

var (
	ErrFileChanged = errors.New("native usage log changed during scan")
	ErrCompressed  = errors.New("invalid zstd usage log")
	ErrOutdated    = errors.New("native usage checkpoint or attribution changed")
)

type Store interface {
	UsageScanSessions(context.Context) (map[Session]Target, error)
	UsageScanCheckpoints(context.Context) ([]Checkpoint, error)
	ApplyUsageScan(context.Context, Change) (written int, err error)
}

type Stats struct {
	Imported, Unattributed, CompressedDecoded, LongLines, Changed, Tombstoned int
	Sources                                                                   Sources
}

type SourceStats struct {
	Seen     int `json:"files_seen"`
	Skipped  int `json:"files_skipped"`
	Imported int `json:"files_imported"`
	Errors   int `json:"errors"`
}

type Sources struct {
	Claude      SourceStats `json:"claude"`
	Codex       SourceStats `json:"codex"`
	Antigravity SourceStats `json:"antigravity"`
}

func (s *Sources) forProvider(provider string) *SourceStats {
	switch provider {
	case Claude:
		return &s.Claude
	case Codex:
		return &s.Codex
	default:
		return &s.Antigravity
	}
}

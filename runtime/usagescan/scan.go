package usagescan

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"
)

type scannerRoot struct{ provider, dir string }
type candidate struct {
	session Session
	path    string
	key     string
	root    string
}

var rolloutPrefix = regexp.MustCompile(`^rollout-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-`)

func (r scannerRoot) walk(visit func(path, native string) error) error {
	return filepath.WalkDir(r.dir, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			if path == r.dir && errors.Is(err, fs.ErrNotExist) {
				return nil
			}
			return err
		}
		if d.IsDir() {
			if r.provider != Antigravity || path == r.dir {
				return nil
			}
			rel, err := filepath.Rel(r.dir, path)
			if err != nil {
				return err
			}
			parts := strings.Split(rel, string(filepath.Separator))
			if len(parts) > 5 || !strings.HasPrefix(parts[0], "antigravity") ||
				len(parts) >= 2 && parts[1] != "brain" || len(parts) >= 4 && parts[3] != ".system_generated" ||
				len(parts) == 5 && parts[4] != "logs" {
				return filepath.SkipDir
			}
			return nil
		}
		if !d.Type().IsRegular() {
			return nil
		}
		base := d.Name()
		if r.provider == Antigravity {
			if base != "transcript_full.jsonl" {
				return nil
			}
			rel, err := filepath.Rel(r.dir, path)
			if err != nil {
				return err
			}
			parts := strings.Split(rel, string(filepath.Separator))
			if len(parts) == 6 && strings.HasPrefix(parts[0], "antigravity") && parts[1] == "brain" &&
				parts[3] == ".system_generated" && parts[4] == "logs" {
				return visit(path, parts[2])
			}
			return nil
		}
		name, zstd := strings.CutSuffix(base, ".zst")
		native, jsonl := strings.CutSuffix(name, ".jsonl")
		if r.provider == Codex && zstd {
			jsonl = true
		}
		if !jsonl || zstd && r.provider != Codex {
			return nil
		}
		if r.provider == Codex {
			native = rolloutPrefix.ReplaceAllString(native, "")
		}
		return visit(path, native)
	})
}

func digest(b []byte) string {
	sum := sha256.Sum256(b)
	return hex.EncodeToString(sum[:])
}

func Scan(ctx context.Context, store Store, roots Roots) (Stats, error) {
	return scan(ctx, store, roots, time.Now)
}

func scan(ctx context.Context, store Store, roots Roots, now func() time.Time) (Stats, error) {
	var stats Stats
	sessions, err := store.UsageScanSessions(ctx)
	if err != nil {
		return stats, err
	}
	checkpoints, err := store.UsageScanCheckpoints(ctx)
	if err != nil {
		return stats, err
	}
	byIdentity := make(map[[2]string]Checkpoint, len(checkpoints))
	byPath := make(map[string]Checkpoint)
	active := make(map[string][]Checkpoint)
	for _, cp := range checkpoints {
		byIdentity[[2]string{cp.Provider, cp.Identity}] = cp
		if !cp.Tombstone {
			byPath[cp.Path] = cp
			active[cp.Root] = append(active[cp.Root], cp)
		}
	}

	var failures []error
	var files []candidate
	missing := make(map[string]Checkpoint)
	for _, root := range []scannerRoot{{Claude, roots.ClaudeProjects}, {Codex, roots.CodexSessions},
		{Codex, roots.CodexArchived}, {Antigravity, roots.Gemini}} {
		if root.dir == "" {
			continue
		}
		root.dir, err = filepath.Abs(root.dir)
		if err != nil {
			failures = append(failures, err)
			continue
		}
		rootKey := digest([]byte(root.provider + "\x00" + root.dir))
		present := make(map[string]bool)
		err := root.walk(func(path, native string) error {
			if err := ctx.Err(); err != nil {
				return err
			}
			key := digest([]byte(root.provider + "\x00" + path))
			present[key] = true
			session := Session{root.provider, native}
			if _, known := sessions[session]; !known {
				stats.Unattributed++
				return nil
			}
			if strings.HasSuffix(path, ".zst") {
				stats.CompressedSkipped++
				return nil
			}
			files = append(files, candidate{session, path, key, rootKey})
			return nil
		})
		if err != nil {
			failures = append(failures, err)
			continue
		}
		for _, prior := range active[rootKey] {
			if !present[prior.Path] {
				missing[prior.Path] = prior
			}
		}
	}
	for _, file := range files {
		if err := ctx.Err(); err != nil {
			return stats, err
		}
		written, long, retired, err := scanFile(ctx, store, file, sessions[file.session], byIdentity, byPath, missing, now())
		if stats.applied(err, &failures) == nil {
			stats.Imported += written
			stats.LongLines += long
			stats.Tombstoned += retired
		}
	}
	for _, prior := range missing {
		next := prior
		next.Tombstone = true
		_, err := store.ApplyUsageScan(ctx, Change{Prior: prior, Next: next})
		if stats.applied(err, &failures) == nil {
			stats.Tombstoned++
		}
	}
	return stats, errors.Join(failures...)
}

func (s *Stats) applied(err error, failures *[]error) error {
	switch {
	case errors.Is(err, ErrFileChanged), errors.Is(err, ErrOutdated), errors.Is(err, fs.ErrNotExist):
		s.Changed++
	case err != nil:
		*failures = append(*failures, err)
	}
	return err
}

const digestBytes = 4 << 10

func windowDigest(f *os.File, end int64) (string, error) {
	length := min(end, digestBytes)
	data := make([]byte, length)
	if length > 0 {
		if _, err := f.ReadAt(data, end-length); err != nil {
			return "", err
		}
	}
	return digest(data), nil
}

func sameSnapshot(a, b os.FileInfo) bool {
	return b.Mode().IsRegular() && os.SameFile(a, b) && a.Size() == b.Size() && a.ModTime().Equal(b.ModTime())
}

func scanFile(ctx context.Context, store Store, file candidate, target Target,
	byIdentity map[[2]string]Checkpoint, byPath, missing map[string]Checkpoint, now time.Time) (int, int, int, error) {
	pathInfo, err := os.Lstat(file.path)
	if err != nil {
		return 0, 0, 0, err
	}
	if !pathInfo.Mode().IsRegular() {
		return 0, 0, 0, ErrFileChanged
	}
	f, err := openLog(file.path)
	if err != nil {
		return 0, 0, 0, err
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil || !sameSnapshot(pathInfo, info) {
		return 0, 0, 0, ErrFileChanged
	}
	identity, err := fileIdentity(f, info)
	if err != nil {
		return 0, 0, 0, err
	}
	key := [2]string{file.session.Provider, identity}
	prior := byIdentity[key]
	relocated := prior.Path != "" && prior.Path != file.key
	// Codex moves the same rollout between its active and archive roots. A
	// move observed in one pass retains its cursor. Once tombstoned, it
	// cannot be reactivated under any path.
	if prior.Tombstone || relocated && (file.session.Provider != Codex || prior.Root == file.root || missing[prior.Path].Revision == 0) {
		return 0, 0, 0, nil
	}
	next := Checkpoint{Provider: file.session.Provider, Identity: identity, Root: file.root, Path: file.key,
		Size: info.Size(), Mtime: info.ModTime().UnixNano(), Revision: prior.Revision + 1}
	var header parserState
	headerOffset := int64(0)
	if file.session.Provider == Codex {
		var ok bool
		headerOffset, ok = readCodexHeader(f, next.Size, file.session.NativeID, &header, now)
		if !ok {
			return 0, 0, 0, nil
		}
	}
	if relocated {
		delete(missing, prior.Path)
	}
	var state parserState
	if prior.Revision > 0 && next.Size >= prior.Size {
		head, err := windowDigest(f, min(prior.Size, digestBytes))
		if err != nil {
			return 0, 0, 0, ErrFileChanged
		}
		tail, err := windowDigest(f, prior.Offset)
		if err != nil {
			return 0, 0, 0, ErrFileChanged
		}
		if head == prior.Head && tail == prior.BeforeOffset && (next.Size > prior.Size || next.Mtime == prior.Mtime) {
			if !relocated && next.Size == prior.Size {
				return 0, 0, 0, nil
			}
			if err := json.Unmarshal([]byte(prior.ParserState), &state); err != nil {
				return 0, 0, 0, err
			}
			next.Offset = prior.Offset
		}
	}

	if file.session.Provider == Codex && next.Offset == 0 {
		next.Offset, state = headerOffset, header
	}
	next.Head, err = windowDigest(f, min(next.Size, digestBytes))
	if err != nil {
		return 0, 0, 0, ErrFileChanged
	}
	var records []Record
	offset, long, err := readLines(ctx, io.NewSectionReader(f, next.Offset, next.Size-next.Offset), next.Offset, &state.DiscardLine, state.gap, func(line []byte) bool {
		if record := state.parse(file.session, line, now); record != nil {
			records = append(records, *record)
		}
		return state.Codex == nil || !state.Codex.Invalid
	})
	if err != nil {
		return 0, 0, 0, err
	}
	if state.Codex != nil && state.Codex.Invalid {
		return 0, 0, 0, nil
	}
	next.Offset = offset
	next.BeforeOffset, err = windowDigest(f, next.Offset)
	if err != nil {
		return 0, 0, 0, ErrFileChanged
	}
	parser, err := json.Marshal(state)
	if err != nil {
		return 0, 0, 0, err
	}
	next.ParserState = string(parser)
	var retire Checkpoint
	pathPrior := byPath[file.key]
	if pathPrior.Identity != "" && pathPrior.Identity != identity {
		retire = pathPrior
	}
	change := Change{Prior: prior, Next: next, Retire: retire, Session: file.session, Target: target, Records: records,
		Verify: func() error { return verifySnapshot(f, file.path, info, next) }}
	written, err := store.ApplyUsageScan(ctx, change)
	if err != nil {
		return 0, 0, 0, err
	}
	byIdentity[key] = next
	if relocated {
		delete(byPath, prior.Path)
	}
	byPath[file.key] = next
	if retire.Identity != "" {
		retire.Tombstone = true
		byIdentity[[2]string{retire.Provider, retire.Identity}] = retire
		return written, long, 1, nil
	}
	return written, long, 0, nil
}

func readCodexHeader(f *os.File, size int64, native string, state *parserState, now time.Time) (int64, bool) {
	// The metadata record is bounded and read without buffering subsequent
	// lines until the thread ID is verified.
	r := io.NewSectionReader(f, 0, min(size, 64<<10))
	line := make([]byte, 0, 1024)
	var b [1]byte
	for {
		if _, err := r.Read(b[:]); err != nil {
			return 0, false
		}
		line = append(line, b[0])
		if b[0] == '\n' {
			state.parse(Session{Codex, native}, line, now)
			return int64(len(line)), state.Codex.Bound && !state.Codex.Invalid
		}
	}
}

func verifySnapshot(f *os.File, path string, before os.FileInfo, cp Checkpoint) error {
	head, headErr := windowDigest(f, min(cp.Size, digestBytes))
	tail, tailErr := windowDigest(f, cp.Offset)
	after, fdErr := f.Stat()
	pathAfter, pathErr := os.Lstat(path)
	if headErr != nil || tailErr != nil || fdErr != nil || pathErr != nil ||
		head != cp.Head || tail != cp.BeforeOffset || !sameSnapshot(before, after) || !sameSnapshot(before, pathAfter) {
		return ErrFileChanged
	}
	return nil
}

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

	q "crew.local/runtime/internal/quotareading"
)

type scannerRoot struct{ provider, dir string }
type candidate struct {
	session Session
	path    string
	key     string
	root    string
}

var rolloutPrefix = regexp.MustCompile(`^rollout-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-`)

func (r scannerRoot) walk(ctx context.Context, visit func(path, native string) error) error {
	return filepath.WalkDir(r.dir, func(path string, d fs.DirEntry, err error) error {
		if ctx.Err() != nil {
			return ctx.Err()
		}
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
		counts := stats.Sources.forProvider(root.provider)
		root.dir, err = filepath.Abs(root.dir)
		if err != nil {
			counts.Errors++
			failures = append(failures, safeScanError(err))
			continue
		}
		rootKey := digest([]byte(root.provider + "\x00" + root.dir))
		present := make(map[string]bool)
		err := root.walk(ctx, func(path, native string) error {
			counts.Seen++
			key := digest([]byte(root.provider + "\x00" + path))
			present[key] = true
			session := Session{root.provider, native}
			files = append(files, candidate{session, path, key, rootKey})
			return nil
		})
		if ctx.Err() != nil {
			return stats, ctx.Err()
		}
		if err != nil {
			counts.Errors++
			failures = append(failures, safeScanError(err))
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
		result, err := scanFile(ctx, store, file, sessions[file.session], byIdentity, byPath, missing, now())
		counts := stats.Sources.forProvider(file.session.Provider)
		if result.decoded {
			stats.CompressedDecoded++
		}
		switch stats.applied(err, &failures) {
		case nil:
			written := result.imports.Crew + result.imports.NonCrew
			stats.Imported += written
			stats.CrewImported += result.imports.Crew
			stats.NonCrewImported += result.imports.NonCrew
			stats.LongLines += result.long
			stats.Tombstoned += result.retired
			if written > 0 {
				counts.Imported++
			} else {
				counts.Skipped++
			}
		default:
			if scanDeferred(err) {
				counts.Skipped++
			} else {
				counts.Errors++
			}
		}
	}
	for _, prior := range missing {
		if err := ctx.Err(); err != nil {
			return stats, err
		}
		next := prior
		next.Tombstone = true
		_, err := store.ApplyUsageScan(ctx, Change{Prior: prior, Next: next})
		if stats.applied(err, &failures) == nil {
			stats.Tombstoned++
		} else if !scanDeferred(err) {
			stats.Sources.forProvider(prior.Provider).Errors++
		}
	}
	return stats, errors.Join(failures...)
}

func scanDeferred(err error) bool {
	return errors.Is(err, ErrFileChanged) || errors.Is(err, ErrOutdated) || errors.Is(err, fs.ErrNotExist)
}

func safeScanError(err error) error {
	var pathErr *fs.PathError
	if errors.As(err, &pathErr) {
		return pathErr.Err
	}
	return err
}

func (s *Stats) applied(err error, failures *[]error) error {
	switch {
	case scanDeferred(err):
		s.Changed++
	case err != nil:
		*failures = append(*failures, safeScanError(err))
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

type fileResult struct {
	imports       Imports
	long, retired int
	decoded       bool
}

func scanFile(ctx context.Context, store Store, file candidate, target Target,
	byIdentity map[[2]string]Checkpoint, byPath, missing map[string]Checkpoint, now time.Time) (fileResult, error) {
	pathInfo, err := os.Lstat(file.path)
	if err != nil {
		return fileResult{}, err
	}
	if !pathInfo.Mode().IsRegular() {
		return fileResult{}, ErrFileChanged
	}
	f, err := openLog(file.path)
	if err != nil {
		return fileResult{}, err
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil || !sameSnapshot(pathInfo, info) {
		return fileResult{}, ErrFileChanged
	}
	identity, err := fileIdentity(f, info)
	if err != nil {
		return fileResult{}, err
	}
	key := [2]string{file.session.Provider, identity}
	prior := byIdentity[key]
	relocated := prior.Path != "" && prior.Path != file.key
	// Codex moves the same rollout between its active and archive roots. A
	// move observed in one pass retains its cursor. Once tombstoned, it
	// cannot be reactivated under any path.
	if prior.Tombstone || relocated && (file.session.Provider != Codex || prior.Root == file.root || missing[prior.Path].Revision == 0) {
		return fileResult{}, nil
	}
	if relocated {
		delete(missing, prior.Path)
	}
	next := Checkpoint{Provider: file.session.Provider, Identity: identity, Root: file.root, Path: file.key,
		Size: info.Size(), Mtime: info.ModTime().UnixNano(), Revision: prior.Revision + 1}
	change := Change{Prior: prior, Session: file.session, Target: target}
	if file.session.Provider == Codex && target.ProjectID != "" {
		change.Quota = make(map[[3]string]q.TimedWindow)
	}
	var result fileResult
	var spool recordSpool
	defer spool.close()
	if strings.HasSuffix(file.path, ".zst") {
		result.long, result.decoded, err = readCompressed(ctx, f, info, file.path, next, relocated, now, &change, &spool)
	} else {
		result.long, err = readPlain(ctx, f, next, relocated, now, &change, &spool)
		change.Verify = func() error { return verifySnapshot(f, file.path, info, change.Next) }
	}
	if err != nil || change.Next.Revision == 0 {
		return result, err
	}
	var retire Checkpoint
	pathPrior := byPath[file.key]
	if pathPrior.Identity != "" && pathPrior.Identity != identity {
		retire = pathPrior
	}
	change.Retire = retire
	written, err := store.ApplyUsageScan(ctx, change)
	if err != nil {
		return result, err
	}
	result.imports = written
	byIdentity[key] = change.Next
	if relocated {
		delete(byPath, prior.Path)
	}
	byPath[file.key] = change.Next
	if retire.Identity != "" {
		retire.Tombstone = true
		byIdentity[[2]string{retire.Provider, retire.Identity}] = retire
		result.retired = 1
	}
	return result, nil
}

func readPlain(ctx context.Context, f *os.File, next Checkpoint, relocated bool, now time.Time, change *Change, spool *recordSpool) (int, error) {
	prior, session := change.Prior, change.Session
	attribution := attributionKey(change.Target)
	var header parserState
	headerOffset := int64(0)
	if session.Provider == Codex {
		var ok bool
		headerOffset, ok = readCodexHeader(f, next.Size, session.NativeID, &header, now)
		if !ok {
			return 0, nil
		}
		if change.Quota == nil {
			header.Codex.AccountRef = ""
		}
	}
	var state parserState
	var err error
	if prior.Revision > 0 && !isCompressedCheckpoint(prior) && next.Size >= prior.Size {
		head, err := windowDigest(f, min(prior.Size, digestBytes))
		if err != nil {
			return 0, ErrFileChanged
		}
		tail, err := windowDigest(f, prior.Offset)
		if err != nil {
			return 0, ErrFileChanged
		}
		if head == prior.Head && tail == prior.BeforeOffset && (next.Size > prior.Size || next.Mtime == prior.Mtime) {
			if err := json.Unmarshal([]byte(prior.ParserState), &state); err != nil {
				return 0, err
			}
			if state.Version == scannerVersion && state.Attribution == attribution &&
				(session.Provider != Codex || state.QuotaVersion == codexQuotaVersion) {
				if !relocated && next.Size == prior.Size {
					return 0, nil
				}
				next.Offset = prior.Offset
			}
		}
	}

	if next.Offset == 0 {
		state = header
		if session.Provider == Codex {
			next.Offset = headerOffset
			state.QuotaVersion = codexQuotaVersion
		}
	}
	state.Version = scannerVersion
	state.Attribution = attribution
	next.Head, err = windowDigest(f, min(next.Size, digestBytes))
	if err != nil {
		return 0, ErrFileChanged
	}

	var writeErr error
	offset, long, err := readLines(ctx, io.NewSectionReader(f, next.Offset, next.Size-next.Offset), next.Offset, &state.DiscardLine, state.gap, func(line []byte) bool {
		var record *Record
		if session.Provider == Codex {
			record = state.Codex.parse(session.NativeID, line, now, change.Quota)
		} else {
			record = state.parse(session, line, now)
		}
		if record != nil {
			writeErr = spool.write(*record)
		}
		return writeErr == nil && (state.Codex == nil || !state.Codex.Invalid)
	})
	if err != nil {
		return 0, err
	}
	if writeErr != nil {
		return 0, writeErr
	}
	if state.Codex != nil && state.Codex.Invalid {
		return 0, nil
	}
	if state.Codex != nil {
		change.CodexProviderRef = state.Codex.ProviderRef
	}
	next.Offset = offset
	next.BeforeOffset, err = windowDigest(f, next.Offset)
	if err != nil {
		return 0, ErrFileChanged
	}
	parser, err := json.Marshal(state)
	if err != nil {
		return 0, err
	}
	next.ParserState = string(parser)
	change.Next = next
	if spool.file != nil {
		change.Replay = spool.replay
	}
	return long, nil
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
	if headErr != nil || tailErr != nil || head != cp.Head || tail != cp.BeforeOffset {
		return ErrFileChanged
	}
	return verifyFileInfo(f, path, before)
}

func verifyFileInfo(f *os.File, path string, before os.FileInfo) error {
	after, fdErr := f.Stat()
	pathAfter, pathErr := os.Lstat(path)
	if fdErr != nil || pathErr != nil || !sameSnapshot(before, after) || !sameSnapshot(before, pathAfter) {
		return ErrFileChanged
	}
	return nil
}

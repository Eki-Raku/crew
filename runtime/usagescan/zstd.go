package usagescan

import (
	"bufio"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"os"
	"strings"
	"time"

	"github.com/klauspost/compress/zstd"
)

const compressedDigestPrefix = "zstd:"
const maxDecodeWindow = 64 << 20

type compressedCursor struct {
	parserState
	DecodedOffset int64 `json:"decoded_offset"`
}

func isCompressedCheckpoint(cp Checkpoint) bool {
	return strings.HasPrefix(cp.Head, compressedDigestPrefix)
}

func readCompressed(ctx context.Context, f *os.File, info os.FileInfo, path string, next Checkpoint,
	relocated bool, now time.Time, change *Change, spool *recordSpool) (int, bool, error) {
	prior := change.Prior
	verify := func() error { return verifyFileInfo(f, path, info) }
	attribution := attributionKey(change.Target)
	var cursor compressedCursor
	var err error
	next.Head, err = compressedDigest(ctx, f, next.Size)
	if err != nil {
		return 0, false, err
	}
	if err := verify(); err != nil {
		return 0, false, err
	}
	verifyDigest := func() error {
		hash, err := compressedDigest(ctx, f, next.Size)
		if err != nil {
			return err
		}
		if hash != next.Head {
			return ErrFileChanged
		}
		return verify()
	}
	if next.Size == 0 {
		return 0, false, ErrCompressed
	}
	if isCompressedCheckpoint(prior) && next.Size >= prior.Size {
		prefix := next.Head
		if next.Size > prior.Size {
			prefix, err = compressedDigest(ctx, f, prior.Size)
			if err != nil {
				return 0, false, err
			}
		}
		if prefix == prior.Head {
			if err := json.Unmarshal([]byte(prior.ParserState), &cursor); err != nil {
				return 0, false, err
			}
			if cursor.Version != scannerVersion || cursor.Attribution != attribution || cursor.QuotaVersion != codexQuotaVersion {
				cursor = compressedCursor{}
			} else if next.Size == prior.Size && next.Mtime == prior.Mtime {
				if relocated {
					next.ParserState = prior.ParserState
					change.Next, change.Verify = next, verifyDigest
					if cursor.Codex != nil {
						change.CodexProviderRef = cursor.Codex.ProviderRef
					}
				}
				return 0, false, nil
			}
		}
	}

	decodedDigest := sha256.New()
	raw := io.TeeReader(io.NewSectionReader(f, 0, next.Size), decodedDigest)
	decoder, err := zstd.NewReader(raw,
		zstd.WithDecoderConcurrency(1), zstd.WithDecoderLowmem(true),
		zstd.WithDecoderMaxWindow(maxDecodeWindow), zstd.WithDecoderMaxMemory(maxDecodeWindow))
	if err != nil {
		return 0, false, ErrCompressed
	}
	defer decoder.Close()
	r := scanReader{ctx, decoder}
	if cursor.DecodedOffset > 0 {
		// A compressed append preserves the old frame(s). Re-decode from
		// the start and discard bytes through the last consumed record;
		// the saved parser keeps the cumulative counters at that point.
		if _, err := io.CopyN(io.Discard, r, cursor.DecodedOffset); err != nil {
			return 0, false, compressedError(ctx, verify)
		}
	}

	var writeErr error
	state := &cursor.parserState
	native := change.Session.NativeID
	headerPending := cursor.DecodedOffset == 0
	offset, long, err := readLines(ctx, r, cursor.DecodedOffset, &state.DiscardLine, func() {
		if headerPending {
			state.Codex = &codexState{Invalid: true}
		}
		state.gap()
	}, func(line []byte) bool {
		// Drain the decoder even after rejecting session identity, so a broken
		// frame still counts as a decoding error.
		if state.Codex != nil && state.Codex.Invalid {
			return true
		}
		if headerPending {
			headerPending = false
			state.parse(change.Session, line, now)
			state.Codex.Invalid = len(line) > 64<<10 || !state.Codex.Bound
			if change.Quota == nil {
				state.Codex.AccountRef = ""
			}
			return true
		}
		if record := state.Codex.parse(native, line, now, change.Quota); record != nil {
			writeErr = spool.write(*record)
		}
		return writeErr == nil
	})
	if err != nil {
		return 0, false, compressedError(ctx, verify)
	}
	if writeErr != nil {
		return 0, false, writeErr
	}
	if compressedDigestPrefix+hex.EncodeToString(decodedDigest.Sum(nil)) != next.Head {
		return 0, false, ErrFileChanged
	}
	if state.Codex == nil || state.Codex.Invalid {
		return 0, true, nil
	}
	change.CodexProviderRef = state.Codex.ProviderRef
	cursor.DecodedOffset = offset
	cursor.Version = scannerVersion
	cursor.Attribution = attribution
	cursor.QuotaVersion = codexQuotaVersion
	parser, err := json.Marshal(cursor)
	if err != nil {
		return 0, true, err
	}
	next.ParserState = string(parser)
	change.Next = next
	if spool.file != nil {
		change.Replay = spool.replay
	}
	change.Verify = verifyDigest
	return long, true, nil
}

func compressedError(ctx context.Context, verify func() error) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	if err := verify(); err != nil {
		return err
	}
	return ErrCompressed
}

type scanReader struct {
	ctx context.Context
	io.Reader
}

func (r scanReader) Read(p []byte) (int, error) {
	if err := r.ctx.Err(); err != nil {
		return 0, err
	}
	return r.Reader.Read(p)
}

func compressedDigest(ctx context.Context, f *os.File, size int64) (string, error) {
	h := sha256.New()
	n, err := io.Copy(h, scanReader{ctx, io.NewSectionReader(f, 0, size)})
	if err != nil {
		return "", err
	}
	if n != size {
		return "", ErrFileChanged
	}
	return compressedDigestPrefix + hex.EncodeToString(h.Sum(nil)), nil
}

// Stage only parsed usage records in a private temporary file, so a
// truncated or corrupt frame cannot commit a partial batch or exhaust RAM.
type recordSpool struct {
	file *os.File
	buf  *bufio.Writer
	enc  *json.Encoder
}

func (s *recordSpool) write(r Record) error {
	if s.file == nil {
		file, err := os.CreateTemp("", "crew-usage-*")
		if err != nil {
			return err
		}
		s.file, s.buf = file, bufio.NewWriter(file)
		s.enc = json.NewEncoder(s.buf)
	}
	return s.enc.Encode(r)
}

func (s *recordSpool) replay(accept func(Record) error) error {
	if s.file == nil {
		return nil
	}
	if err := s.buf.Flush(); err != nil {
		return err
	}
	if _, err := s.file.Seek(0, io.SeekStart); err != nil {
		return err
	}
	dec := json.NewDecoder(s.file)
	for {
		var r Record
		if err := dec.Decode(&r); errors.Is(err, io.EOF) {
			return nil
		} else if err != nil {
			return err
		}
		if err := accept(r); err != nil {
			return err
		}
	}
}

func (s *recordSpool) close() {
	if s.file != nil {
		s.file.Close()
		os.Remove(s.file.Name())
	}
}

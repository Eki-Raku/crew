package usagescan

import (
	"bufio"
	"context"
	"errors"
	"io"
)

const maxLineBytes = 1 << 20

// Only committed newline boundaries advance the offset for ordinary lines.
// Oversized lines are discarded incrementally, including a partial tail.
func readLines(ctx context.Context, r io.Reader, offset int64, discard *bool, gap func(), accept func([]byte) bool) (int64, int, error) {
	reader := bufio.NewReaderSize(r, 64<<10)
	var line []byte
	var length int64
	var skipped int
	for {
		if err := ctx.Err(); err != nil {
			return offset, skipped, err
		}
		part, err := reader.ReadSlice('\n')
		length += int64(len(part))
		if !*discard && length > maxLineBytes {
			*discard = true
			skipped++
			gap()
			line = nil
		}
		if *discard {
			offset += length
			length = 0
		}
		switch {
		case err == nil:
			if !*discard {
				offset += length
				if !accept(append(line, part...)) {
					return offset, skipped, nil
				}
			}
			*discard = false
			line = nil
			length = 0
		case errors.Is(err, bufio.ErrBufferFull):
			if !*discard {
				line = append(line, part...)
			}
		case errors.Is(err, io.EOF):
			return offset, skipped, nil
		default:
			return offset, skipped, err
		}
	}
}

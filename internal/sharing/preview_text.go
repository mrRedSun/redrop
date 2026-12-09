package sharing

import (
	"bufio"
	"context"
	"errors"
	"io"
	"strings"
	"unicode/utf8"

	"github.com/mrRedSun/redrop/internal/store"
)

// previewChunkBytes bounds one emitted chunk, and so the scanner's working set.
const previewChunkBytes = 32 << 10

// ErrPreviewConsumer reports a missing chunk consumer.
var ErrPreviewConsumer = errors.New("text preview requires a chunk consumer")

// PreviewState distinguishes an unavailable preview from an empty UTF-8 file.
// Binary means a NUL or invalid UTF-8 was found within the inspected prefix.
// Bytes beyond the preview cap are not inspected or claimed to be valid text.
type PreviewState string

const (
	PreviewUnavailable PreviewState = ""
	PreviewEmpty       PreviewState = "empty"
	PreviewText        PreviewState = "text"
	PreviewBinary      PreviewState = "binary"
)

// PreviewSummary describes the accepted source prefix, without normalizing its
// bytes. PartialLine means a resource cap cut inside a logical line; a complete
// final unterminated line is not partial. Truncated means more source exists.
type PreviewSummary struct {
	State       PreviewState
	Bytes       int64
	Lines       int
	Truncated   bool
	PartialLine bool
}

type TextPreviewResult struct {
	PreviewSummary
	Text string
}

// ReadTextPreview collects a bounded preview. It returns no text on a read
// error or binary state, even if earlier chunks were valid. The input is not
// closed; its owner controls lifetime and deadlines.
func ReadTextPreview(ctx context.Context, r io.Reader, limits PreviewLimits) (TextPreviewResult, error) {
	var text strings.Builder
	summary, err := StreamTextPreview(ctx, r, limits, func(chunk string) error {
		text.WriteString(chunk)
		return nil
	})
	result := TextPreviewResult{PreviewSummary: summary}
	if err == nil && (summary.State == PreviewText || summary.State == PreviewEmpty) {
		result.Text = text.String()
	}
	return result, err
}

// StreamTextPreview emits original UTF-8 in chunks of at most 32 KiB, never
// splitting a code point or CRLF. It retains a final unterminated line and uses
// constant working memory, even for a single huge line. The reader consumes at
// most limits.Bytes+utf8.UTFMax bytes, including lookahead to distinguish an
// exact cap from truncation. A line cap can read ahead one bounded buffer.
//
// Consumers MUST discard previously emitted chunks on an error or PreviewBinary
// terminal state. A prefix cannot establish that the unread file is text.
// Context is checked before/after reads and callbacks. To interrupt a blocked
// underlying Read, its owner must also close it or set an I/O deadline. No
// cancellation goroutine is started. Callback errors propagate unchanged.
func StreamTextPreview(ctx context.Context, r io.Reader, limits PreviewLimits, emit func(string) error) (PreviewSummary, error) {
	if err := limits.validate(); err != nil {
		return PreviewSummary{}, err
	}
	if emit == nil {
		return PreviewSummary{}, ErrPreviewConsumer
	}
	if err := ctx.Err(); err != nil {
		return PreviewSummary{}, err
	}
	failures := &readFailure{r: contextReader{ctx: ctx, r: r}}
	return (&previewScan{
		ctx:      ctx,
		reader:   bufio.NewReaderSize(io.LimitReader(failures, limits.Bytes+utf8.UTFMax), 4096),
		failures: failures,
		limits:   limits,
		emit:     emit,
		chunk:    make([]byte, 0, previewChunkBytes),
	}).run()
}

// readFailure remembers a non-EOF read error. bufio reports a truncated code
// point before the error that caused it, which would pass for invalid UTF-8.
type readFailure struct {
	r   io.Reader
	err error
}

func (f *readFailure) Read(p []byte) (int, error) {
	n, err := f.r.Read(p)
	if err != nil && err != io.EOF {
		f.err = err
	}
	return n, err
}

// previewScan holds the state of one StreamTextPreview call. Admitted code
// points accumulate in chunk and are emitted as immutable strings.
type previewScan struct {
	ctx      context.Context
	reader   *bufio.Reader
	failures *readFailure
	limits   PreviewLimits
	emit     func(string) error
	chunk    []byte
	out      PreviewSummary
	inLine   bool
}

func (s *previewScan) run() (PreviewSummary, error) {
	for {
		r, size, err := s.readRune()
		if err == io.EOF {
			break
		}
		if err != nil {
			return PreviewSummary{}, err
		}
		// The next code point establishes truncation, but is not part of the
		// admitted prefix and must not classify an unread tail as binary.
		if s.exceedsCap(size) {
			s.out.Truncated = true
			break
		}
		if r == 0 || (r == utf8.RuneError && size == 1) {
			return PreviewSummary{State: PreviewBinary}, nil
		}
		if r == '\r' {
			// CRLF is one atomic line ending: it is never split across a byte
			// cap or chunk, and the original source is not normalized.
			crlf, err := s.nextIsLF()
			if err != nil {
				return PreviewSummary{}, err
			}
			if crlf {
				size++
				if s.out.Bytes+int64(size) > s.limits.Bytes {
					s.out.Truncated = true
					break
				}
				_, _ = s.reader.ReadByte() // nextIsLF established availability.
			}
		}
		if err := s.accept(r, size); err != nil {
			return PreviewSummary{}, err
		}
	}
	return s.finish()
}

// readRune returns the next code point, preferring a context or read failure
// over the RuneError it may have caused.
func (s *previewScan) readRune() (rune, int, error) {
	if err := s.ctx.Err(); err != nil {
		return 0, 0, err
	}
	r, size, err := s.reader.ReadRune()
	if err := s.ctx.Err(); err != nil {
		return 0, 0, err
	}
	if err == nil && r == utf8.RuneError && size == 1 && s.failures.err != nil {
		return 0, 0, s.failures.err
	}
	return r, size, err
}

// exceedsCap reports whether a code point of size bytes, or the start of
// another line, falls outside the limits.
func (s *previewScan) exceedsCap(size int) bool {
	return s.out.Bytes+int64(size) > s.limits.Bytes || (!s.inLine && s.out.Lines == s.limits.Lines)
}

// nextIsLF peeks at the byte after a CR without consuming it.
func (s *previewScan) nextIsLF() (bool, error) {
	next, err := s.reader.Peek(1)
	if ctxErr := s.ctx.Err(); ctxErr != nil {
		return false, ctxErr
	}
	if err != nil && err != io.EOF {
		return false, err
	}
	return len(next) != 0 && next[0] == '\n', nil
}

// accept admits one code point, or a CR LF pair when size is 2.
func (s *previewScan) accept(r rune, size int) error {
	if len(s.chunk)+size > previewChunkBytes {
		if err := s.flush(); err != nil {
			return err
		}
	}
	if !s.inLine {
		s.out.Lines++
	}
	if r == '\r' && size == 2 {
		s.chunk = append(s.chunk, '\r', '\n')
	} else {
		s.chunk = utf8.AppendRune(s.chunk, r)
	}
	s.out.Bytes += int64(size)
	s.inLine = r != '\n' && r != '\r'
	return nil
}

// flush hands the consumer its own immutable chunk and reuses the fixed buffer.
func (s *previewScan) flush() error {
	if err := s.ctx.Err(); err != nil {
		return err
	}
	if len(s.chunk) != 0 {
		if err := s.emit(string(s.chunk)); err != nil {
			return err
		}
		s.chunk = s.chunk[:0]
	}
	return s.ctx.Err()
}

func (s *previewScan) finish() (PreviewSummary, error) {
	s.out.PartialLine = s.out.Truncated && s.inLine
	s.out.State = PreviewText
	if s.out.Bytes == 0 && !s.out.Truncated {
		s.out.State = PreviewEmpty
	}
	if err := s.flush(); err != nil {
		return PreviewSummary{}, err
	}
	return s.out, nil
}

// PreviewText reads the SSR source prefix. Authorization and snapshot selection
// belong to the caller, as for OpenBlob; this helper never resolves a path or
// falls back to a bundle's entry/SPA page.
func (s *Service) PreviewText(ctx context.Context, f *store.File) (TextPreviewResult, error) {
	fh, err := s.OpenBlob(f)
	if err != nil {
		return TextPreviewResult{}, err
	}
	defer fh.Close()
	return ReadTextPreview(ctx, fh, DefaultSharePreviewPolicy().SSR)
}

// StreamSourceText streams the enhanced-preview prefix of a stored file to
// emit, under the StreamTextPreview contract. The source endpoint
// (internal/content) owns authorization, snapshot/ETag checks and headers, and
// must abort its response on an error or PreviewBinary summary rather than
// complete it.
func (s *Service) StreamSourceText(ctx context.Context, f *store.File, emit func(string) error) (PreviewSummary, error) {
	fh, err := s.OpenBlob(f)
	if err != nil {
		return PreviewSummary{}, err
	}
	defer fh.Close()
	return StreamTextPreview(ctx, fh, DefaultSharePreviewPolicy().Enhanced, emit)
}

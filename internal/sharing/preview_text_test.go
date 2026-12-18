package sharing

import (
	"bytes"
	"context"
	"errors"
	"io"
	"log/slog"
	"math/rand"
	"strings"
	"testing"
	"unicode/utf8"

	"github.com/mrRedSun/redrop/internal/blob"
	"github.com/mrRedSun/redrop/internal/store"
)

// shortPreviewReader forces arbitrary transport chunk boundaries, including
// inside UTF-8 sequences and CRLF. It also records the actual read budget.
type shortPreviewReader struct {
	r           io.Reader
	chunk, read int
}

func (r *shortPreviewReader) Read(p []byte) (int, error) {
	n, err := r.r.Read(p[:min(len(p), r.chunk)])
	r.read += n
	return n, err
}

func TestReadTextPreviewBoundaries(t *testing.T) {
	for _, tt := range []struct {
		name, input, text  string
		limits             PreviewLimits
		state              PreviewState
		lines              int
		truncated, partial bool
	}{
		{"empty", "", "", PreviewLimits{10, 10}, PreviewEmpty, 0, false, false},
		{"unterminated", "a", "a", PreviewLimits{10, 10}, PreviewText, 1, false, false},
		{"LF", "a\n", "a\n", PreviewLimits{10, 10}, PreviewText, 1, false, false},
		{"empty lines", "\n\n", "\n\n", PreviewLimits{10, 10}, PreviewText, 2, false, false},
		{"CRLF", "a\r\nb\r\nlast", "a\r\nb\r\nlast", PreviewLimits{30, 10}, PreviewText, 3, false, false},
		{"lone CR", "a\rb\r", "a\rb\r", PreviewLimits{10, 10}, PreviewText, 2, false, false},
		{"mixed", "\r\n\r\n\n\r", "\r\n\r\n\n\r", PreviewLimits{10, 10}, PreviewText, 4, false, false},
		{"exact bytes", "abc", "abc", PreviewLimits{3, 10}, PreviewText, 1, false, false},
		{"cut ASCII", "abcd", "abc", PreviewLimits{3, 10}, PreviewText, 1, true, true},
		{"cut after newline", "a\nb", "a\n", PreviewLimits{2, 10}, PreviewText, 1, true, false},
		{"exact lines", "a\nb", "a\nb", PreviewLimits{10, 2}, PreviewText, 2, false, false},
		{"exact lines terminated", "a\nb\n", "a\nb\n", PreviewLimits{10, 2}, PreviewText, 2, false, false},
		{"cut lines", "a\nb\nc", "a\nb\n", PreviewLimits{10, 2}, PreviewText, 2, true, false},
		{"cut blank lines", "\n\n\n", "\n\n", PreviewLimits{10, 2}, PreviewText, 2, true, false},
		{"CRLF line cap", "a\r\nb", "a\r\n", PreviewLimits{10, 1}, PreviewText, 1, true, false},
		{"CRLF byte cap", "a\r\nb", "a", PreviewLimits{2, 10}, PreviewText, 1, true, true},
		{"CRLF exact bytes", "a\r\n", "a\r\n", PreviewLimits{3, 10}, PreviewText, 1, false, false},
		{"CR byte cap", "a\rb", "a\r", PreviewLimits{2, 10}, PreviewText, 1, true, false},
		{"UTF8 exact", "a€", "a€", PreviewLimits{4, 10}, PreviewText, 1, false, false},
		{"UTF8 cut one", "a€b", "a", PreviewLimits{2, 10}, PreviewText, 1, true, true},
		{"UTF8 cut two", "a€b", "a", PreviewLimits{3, 10}, PreviewText, 1, true, true},
		{"UTF8 no code point fits", "😀x", "", PreviewLimits{3, 10}, PreviewText, 0, true, false},
		{"UTF8 largest", "😀", "😀", PreviewLimits{4, 10}, PreviewText, 1, false, false},
		{"replacement codepoint genuine", "a�b", "a�b", PreviewLimits{10, 10}, PreviewText, 1, false, false},
		{"NUL", "a\x00b", "", PreviewLimits{10, 10}, PreviewBinary, 0, false, false},
		{"NUL at cap", "a\x00b", "", PreviewLimits{2, 10}, PreviewBinary, 0, false, false},
		{"invalid", "a\xffb", "", PreviewLimits{10, 10}, PreviewBinary, 0, false, false},
		{"incomplete UTF8 at EOF", "a\xe2\x82", "", PreviewLimits{10, 10}, PreviewBinary, 0, false, false},
		{"overlong encoding", "\xc0\xaf", "", PreviewLimits{10, 10}, PreviewBinary, 0, false, false},
		{"surrogate", "\xed\xa0\x80", "", PreviewLimits{10, 10}, PreviewBinary, 0, false, false},
		{"invalid beyond bytes", "a\xff", "a", PreviewLimits{1, 10}, PreviewText, 1, true, true},
		{"NUL beyond lines", "a\n\x00", "a\n", PreviewLimits{10, 1}, PreviewText, 1, true, false},
	} {
		t.Run(tt.name, func(t *testing.T) {
			for size := 1; size <= 7; size++ {
				r := &shortPreviewReader{r: strings.NewReader(tt.input), chunk: size}
				got, err := ReadTextPreview(context.Background(), r, tt.limits)
				want := TextPreviewResult{PreviewSummary{tt.state, int64(len(tt.text)), tt.lines, tt.truncated, tt.partial}, tt.text}
				if err != nil || got != want {
					t.Fatalf("chunk=%d got=%+v, %v; want=%+v", size, got, err, want)
				}
				if int64(r.read) > tt.limits.Bytes+utf8.UTFMax {
					t.Fatalf("read %d exceeds budget %d", r.read, tt.limits.Bytes+utf8.UTFMax)
				}
			}
		})
	}
}

func TestTextPreviewPolicyCaps(t *testing.T) {
	for _, limits := range []PreviewLimits{DefaultSharePreviewPolicy().SSR, DefaultSharePreviewPolicy().Enhanced} {
		for _, delta := range []int{-1, 0, 1} {
			input := strings.Repeat("x", int(limits.Bytes)+delta)
			got, err := ReadTextPreview(context.Background(), strings.NewReader(input), limits)
			if err != nil || got.Bytes != min(int64(len(input)), limits.Bytes) || got.Truncated != (delta > 0) || got.PartialLine != (delta > 0) || got.Lines != 1 {
				t.Fatalf("byte cap=%+v delta=%d got summary=%+v err=%v", limits, delta, got.PreviewSummary, err)
			}
			input = strings.Repeat("x\r\n", limits.Lines+delta)
			got, err = ReadTextPreview(context.Background(), strings.NewReader(input), limits)
			if err != nil || got.Lines != min(limits.Lines+delta, limits.Lines) || got.Truncated != (delta > 0) || got.PartialLine {
				t.Fatalf("line cap=%+v delta=%d got summary=%+v err=%v", limits, delta, got.PreviewSummary, err)
			}
		}
	}
}

type previewReadFunc func([]byte) (int, error)

func (f previewReadFunc) Read(p []byte) (int, error) { return f(p) }

func TestTextPreviewErrorsAndCancellation(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	unread := previewReadFunc(func([]byte) (int, error) { t.Fatal("read after cancellation"); return 0, io.EOF })
	if _, err := ReadTextPreview(ctx, unread, PreviewLimits{10, 10}); !errors.Is(err, context.Canceled) {
		t.Fatalf("cancellation = %v", err)
	}
	sentinel := errors.New("read failed")
	for _, r := range []io.Reader{
		previewReadFunc(func(p []byte) (int, error) { copy(p, "abc"); return 3, sentinel }),
		io.MultiReader(strings.NewReader(strings.Repeat("x", 40000)), previewReadFunc(func([]byte) (int, error) { return 0, sentinel })),
	} {
		got, err := ReadTextPreview(context.Background(), r, DefaultSharePreviewPolicy().SSR)
		if !errors.Is(err, sentinel) || got.State != PreviewUnavailable || got.Text != "" {
			t.Fatalf("read error exposed text: %+v, %v", got.PreviewSummary, err)
		}
	}
	ctx, cancel = context.WithCancel(context.Background())
	r := previewReadFunc(func(p []byte) (int, error) { cancel(); p[0] = 'a'; return 1, nil })
	if got, err := ReadTextPreview(ctx, r, PreviewLimits{10, 10}); !errors.Is(err, context.Canceled) || got.Text != "" {
		t.Fatalf("cancel during read = %+v, %v", got, err)
	}
	ctx, cancel = context.WithCancel(context.Background())
	calls := 0
	_, err := StreamTextPreview(ctx, strings.NewReader(strings.Repeat("x", 100000)), DefaultSharePreviewPolicy().SSR, func(string) error {
		calls++
		cancel()
		return nil
	})
	if !errors.Is(err, context.Canceled) || calls != 1 {
		t.Fatalf("cancel during consumer = %v, %d calls", err, calls)
	}
	_, err = StreamTextPreview(context.Background(), strings.NewReader("abc"), PreviewLimits{10, 10}, func(string) error { return sentinel })
	if !errors.Is(err, sentinel) {
		t.Fatalf("consumer error = %v", err)
	}
	for _, limits := range []PreviewLimits{{}, {-1, 1}, {1, -1}, {DefaultSharePreviewPolicy().Enhanced.Bytes + 1, 1}, {1, DefaultSharePreviewPolicy().Enhanced.Lines + 1}} {
		if _, err := ReadTextPreview(context.Background(), unread, limits); !errors.Is(err, ErrPreviewLimits) {
			t.Errorf("limits %+v = %v, want ErrPreviewLimits", limits, err)
		}
	}
	if _, err := StreamTextPreview(context.Background(), unread, PreviewLimits{1, 1}, nil); !errors.Is(err, ErrPreviewConsumer) {
		t.Fatalf("nil consumer = %v", err)
	}
	// bufio bounds a broken reader's consecutive empty reads.
	_, err = ReadTextPreview(context.Background(), previewReadFunc(func([]byte) (int, error) { return 0, nil }), PreviewLimits{1, 1})
	if !errors.Is(err, io.ErrNoProgress) {
		t.Fatalf("stalled reader = %v", err)
	}
}

// A read failure after a partial code point must surface as the failure, not
// pass for invalid UTF-8 (bufio reports the RuneError first).
func TestTextPreviewReadErrorInsideCodePoint(t *testing.T) {
	sentinel := errors.New("disk failed")
	for _, prefix := range []string{"ab\xe2", "ab\xe2\x82", "\xf0\x9f\x98", "ab\r"} {
		r := io.MultiReader(strings.NewReader(prefix), previewReadFunc(func([]byte) (int, error) { return 0, sentinel }))
		got, err := ReadTextPreview(context.Background(), r, PreviewLimits{100, 10})
		if !errors.Is(err, sentinel) || got.State != PreviewUnavailable || got.Text != "" {
			t.Errorf("%q: state=%q err=%v", prefix, got.State, err)
		}
	}
}

func TestServiceStreamSourceText(t *testing.T) {
	bs, err := blob.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	s := &Service{&core{blobs: bs, log: slog.New(slog.DiscardHandler)}}
	// Over the SSR byte cap and several chunks long, with 3-byte code points
	// and CRLF crossing chunk boundaries: the endpoint uses the enhanced policy.
	source := strings.Repeat("€€\r\n", DefaultSharePreviewPolicy().Enhanced.Lines-1) + "last"
	if int64(len(source)) <= DefaultSharePreviewPolicy().SSR.Bytes {
		t.Fatal("fixture does not exceed the SSR byte cap")
	}
	var got strings.Builder
	summary, err := s.Files().StreamSourceText(context.Background(), previewBlob(t, s, source), func(c string) error {
		got.WriteString(c)
		return nil
	})
	if err != nil || summary.State != PreviewText || summary.Truncated || summary.Lines != DefaultSharePreviewPolicy().Enhanced.Lines || got.String() != source {
		t.Fatalf("summary=%+v err=%v streamed=%d/%d", summary, err, got.Len(), len(source))
	}
	capped := strings.Repeat("x\n", DefaultSharePreviewPolicy().Enhanced.Lines+1)
	summary, err = s.Files().StreamSourceText(context.Background(), previewBlob(t, s, capped), func(string) error { return nil })
	if err != nil || !summary.Truncated || summary.Lines != DefaultSharePreviewPolicy().Enhanced.Lines {
		t.Fatalf("line cap summary=%+v err=%v", summary, err)
	}
	if _, err := s.Files().StreamSourceText(context.Background(), &store.File{Blob: "missing"}, func(string) error { return nil }); err == nil {
		t.Fatal("missing blob streamed")
	}
}

func TestStreamTextPreviewChunksAndBinaryTail(t *testing.T) {
	input := strings.Repeat("ab😀\r\n", 6000) + "final"
	var chunks []string
	out, err := StreamTextPreview(context.Background(), &shortPreviewReader{r: strings.NewReader(input), chunk: 3}, DefaultSharePreviewPolicy().Enhanced, func(chunk string) error {
		if len(chunk) > 32<<10 || !utf8.ValidString(chunk) || strings.HasSuffix(chunk, "\r") {
			t.Fatalf("invalid chunk boundary/size: %d", len(chunk))
		}
		chunks = append(chunks, chunk)
		return nil
	})
	if err != nil || out.State != PreviewText || out.Truncated || out.Lines != 6001 || strings.Join(chunks, "") != input || len(chunks) < 2 {
		t.Fatalf("stream summary=%+v err=%v chunks=%d", out, err, len(chunks))
	}
	// A later binary byte invalidates even text already sent to a consumer.
	for _, tail := range []string{"\x00", "\xff", "\xe2\x82"} {
		got, err := ReadTextPreview(context.Background(), strings.NewReader(strings.Repeat("a", 40000)+tail), DefaultSharePreviewPolicy().SSR)
		if err != nil || got.State != PreviewBinary || got.Text != "" {
			t.Fatalf("late binary exposed text: %+v, %v", got.PreviewSummary, err)
		}
	}
}

// previewOracle works on a complete small fixture, independent of reader and
// buffering behavior. It identifies logical line ends first, then byte bounds.
func previewOracle(input []byte, limits PreviewLimits) TextPreviewResult {
	end := 0
	lines := 0
	inLine := false
	for end < len(input) {
		if int64(end) == limits.Bytes || (!inLine && lines == limits.Lines) {
			break
		}
		r, n := utf8.DecodeRune(input[end:])
		if int64(end+n) > limits.Bytes {
			break
		}
		if r == 0 || r == utf8.RuneError && n == 1 {
			return TextPreviewResult{PreviewSummary: PreviewSummary{State: PreviewBinary}}
		}
		if r == '\r' && end+n < len(input) && input[end+n] == '\n' {
			n++
			if int64(end+n) > limits.Bytes {
				break
			}
		}
		if !inLine {
			lines++
		}
		end += n
		inLine = r != '\r' && r != '\n'
	}
	state := PreviewText
	if len(input) == 0 {
		state = PreviewEmpty
	}
	truncated := end < len(input)
	return TextPreviewResult{PreviewSummary{state, int64(end), lines, truncated, truncated && inLine}, string(input[:end])}
}

func checkPreviewDifferential(t testing.TB, input []byte, byteCap, lineCap, chunk int) {
	t.Helper()
	limits := PreviewLimits{int64(byteCap), lineCap}
	r := &shortPreviewReader{r: bytes.NewReader(input), chunk: chunk}
	got, err := ReadTextPreview(context.Background(), r, limits)
	want := previewOracle(input, limits)
	if err != nil || got != want {
		t.Fatalf("input=%q limits=%+v chunk=%d got=%+v err=%v want=%+v", input, limits, chunk, got, err, want)
	}
	if int64(r.read) > limits.Bytes+utf8.UTFMax {
		t.Fatalf("read cap exceeded: %d", r.read)
	}
}

func TestPreviewDifferential(t *testing.T) {
	rng := rand.New(rand.NewSource(51))
	alphabet := []string{"a", "€", "😀", "\n", "\r", "\r\n", "�", "\x00", "\xff", "\xe2"}
	for i := 0; i < 3000; i++ {
		var input strings.Builder
		for n := rng.Intn(40); n > 0; n-- {
			input.WriteString(alphabet[rng.Intn(len(alphabet))])
		}
		checkPreviewDifferential(t, []byte(input.String()), 1+rng.Intn(80), 1+rng.Intn(20), 1+rng.Intn(9))
	}
}

func FuzzTextPreview(f *testing.F) {
	for _, seed := range []string{"", "a€😀\r\nfinal", "\xff", "a\x00", "\xe2\x82", "\n\r\r\n"} {
		f.Add([]byte(seed), uint16(4), uint16(2), uint8(1))
	}
	f.Fuzz(func(t *testing.T, input []byte, byteCap, lineCap uint16, chunk uint8) {
		if len(input) > 4096 {
			input = input[:4096]
		}
		checkPreviewDifferential(t, input, 1+int(byteCap%4096), 1+int(lineCap%100), 1+int(chunk%16))
	})
}

func BenchmarkStreamTextPreview(b *testing.B) {
	for _, tt := range []struct {
		name, input string
		limits      PreviewLimits
	}{
		{"SSR huge line", strings.Repeat("x", int(DefaultSharePreviewPolicy().SSR.Bytes)+1), DefaultSharePreviewPolicy().SSR},
		{"SSR CRLF", strings.Repeat("a€😀\r\n", 2001), DefaultSharePreviewPolicy().SSR},
		{"enhanced huge line", strings.Repeat("x", int(DefaultSharePreviewPolicy().Enhanced.Bytes)+1), DefaultSharePreviewPolicy().Enhanced},
	} {
		b.Run(tt.name, func(b *testing.B) {
			b.SetBytes(int64(min(len(tt.input), int(tt.limits.Bytes))))
			b.ReportAllocs()
			for b.Loop() {
				_, err := StreamTextPreview(context.Background(), strings.NewReader(tt.input), tt.limits, func(string) error { return nil })
				if err != nil {
					b.Fatal(err)
				}
			}
		})
	}
}

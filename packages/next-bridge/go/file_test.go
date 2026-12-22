package bridge

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"runtime"
	"strings"
	"sync/atomic"
	"testing"
	"testing/iotest"
	"time"
)

// source is a Body that counts how often it is closed.
type source struct {
	io.Reader
	closed atomic.Int32
}

func (s *source) Close() error { s.closed.Add(1); return nil }

type readFunc func([]byte) (int, error)

func (f readFunc) Read(p []byte) (int, error) { return f(p) }

func sendFile(body io.Reader) http.HandlerFunc {
	return File(func(context.Context, Empty) (FileResult, error) { return FileResult{Body: body}, nil })
}

// serveAborted is like serve, and also says whether h broke the connection.
func serveAborted(h http.Handler, r *http.Request) (w *httptest.ResponseRecorder, aborted bool) {
	w = httptest.NewRecorder()
	defer func() {
		if value := recover(); value != nil {
			if value != http.ErrAbortHandler { //nolint:errorlint // net/http compares it like this
				panic(value)
			}
			aborted = true
		}
	}()
	h.ServeHTTP(w, r)
	return w, false
}

func TestFile(t *testing.T) {
	t.Parallel()
	large := strings.Repeat("0123456789", 100_000)
	for name, body := range map[string]io.Reader{
		large:           strings.NewReader(large),
		"":              strings.NewReader(""),
		"half":          iotest.HalfReader(strings.NewReader("half")),
		"data with EOF": iotest.DataErrReader(strings.NewReader("data with EOF")),
	} {
		s := &source{Reader: body}
		w := serve(sendFile(s), get())
		if w.Code != 200 || w.Body.String() != name {
			t.Errorf("status %d with %d bytes, want %d", w.Code, w.Body.Len(), len(name))
		}
		equal(t, w.Header(), http.Header{"Content-Type": {"application/octet-stream"}, "Content-Disposition": {"attachment"}})
		equal(t, s.closed.Load(), int32(1))
	}
	// Reads without data are allowed.
	reads := 0
	w := serve(sendFile(readFunc(func(p []byte) (int, error) {
		reads++
		switch {
		case reads == 6:
			return 0, io.EOF
		case reads%2 == 1:
			return 0, nil
		}
		return copy(p, "ab"), nil
	})), get())
	equal(t, w.Body.String(), "abab")
}

func TestContentDisposition(t *testing.T) {
	t.Parallel()
	for filename, want := range map[string]string{
		"":                    "",
		"a b;c'.txt":          `; filename="a b;c'.txt"`,
		"é😀.txt":              `; filename="__.txt"; filename*=UTF-8''%C3%A9%F0%9F%98%80.txt`,
		`a"b\c%d`:             `; filename="a_b_c_d"; filename*=UTF-8''a%22b%5Cc%25d`,
		"a\r\nX: y\x00\x7f":   `; filename="a__X: y__"; filename*=UTF-8''a%0D%0AX%3A%20y%00%7F`,
		"é!#$&+-.^_`|~*'()/@": "; filename=\"_!#$&+-.^_`|~*'()/@\"; filename*=UTF-8''%C3%A9!#$&+-.^_`|~%2A%27%28%29%2F%40",
		"\xff":                `; filename="_"; filename*=UTF-8''%EF%BF%BD`,
	} {
		for _, inline := range []bool{true, false} {
			w := serve(File(func(context.Context, Empty) (FileResult, error) {
				return FileResult{Filename: filename, Inline: inline, ContentType: "text/plain; charset=utf-8", Body: strings.NewReader("x")}, nil
			}), get())
			kind := "attachment"
			if inline {
				kind = "inline"
			}
			equal(t, w.Header()["Content-Disposition"], []string{kind + want})
			equal(t, w.Header()["Content-Type"], []string{"text/plain; charset=utf-8"})
		}
	}
}

func TestFileResponseMeta(t *testing.T) {
	t.Parallel()
	w := serve(File(func(ctx context.Context, _ Empty) (FileResult, error) {
		Response(ctx).Status(201)
		for _, name := range []string{"Content-Type", "Content-Length", "Content-Disposition", "Cache-Control"} {
			Response(ctx).Header().Set(name, "1")
		}
		Response(ctx).SetCookie(&http.Cookie{Name: "a", Value: "b"})
		return FileResult{Body: strings.NewReader("abc")}, nil
	}), get())
	equal(t, w.Code, 201)
	equal(t, w.Header(), http.Header{
		"Content-Type": {"application/octet-stream"}, "Content-Disposition": {"attachment"},
		"Cache-Control": {"1"}, "Set-Cookie": {"a=b; Path=/"},
	})
}

// Everything that goes wrong before the first byte is an ordinary error response.
func TestFileErrorBeforeFirstByte(t *testing.T) {
	t.Parallel()
	broken := errors.New("disk")
	for name, c := range map[string]struct {
		body   io.Reader
		change func(*FileResult, *ResponseMeta) error
		status int
	}{
		"error of the handler": {strings.NewReader("x"), func(*FileResult, *ResponseMeta) error { return NotFound("") }, 404},
		"content type":         {strings.NewReader("x"), func(f *FileResult, _ *ResponseMeta) error { f.ContentType = "a\r\nX: y"; return nil }, 500},
		"content type, é":      {strings.NewReader("x"), func(f *FileResult, _ *ResponseMeta) error { f.ContentType = "text/é"; return nil }, 500},
		"204":                  {strings.NewReader("x"), func(_ *FileResult, m *ResponseMeta) error { m.Status(204); return nil }, 500},
		"205":                  {strings.NewReader("x"), func(_ *FileResult, m *ResponseMeta) error { m.Status(205); return nil }, 500},
		"read":                 {iotest.ErrReader(broken), nil, 500},
		"built-in error":       {iotest.ErrReader(NotFound("")), nil, 404},
		"data with an error":   {readFunc(func(p []byte) (int, error) { return copy(p, "ab"), broken }), nil, 500},
		"wrapped EOF":          {iotest.ErrReader(fmt.Errorf("reading: %w", io.EOF)), nil, 500},
		"panic":                {readFunc(func([]byte) (int, error) { panic("x") }), nil, 500},
		"invalid count":        {readFunc(func([]byte) (int, error) { return -1, nil }), nil, 500},
	} {
		s := &source{Reader: c.body}
		w := serve(File(func(ctx context.Context, _ Empty) (FileResult, error) {
			Response(ctx).Header().Set("X-Meta", "1")
			f := FileResult{Body: s, Filename: "a.txt"}
			if c.change != nil {
				return f, c.change(&f, Response(ctx))
			}
			return f, nil
		}), get())
		p := problemOf(t, w)
		if p.Status != c.status || s.closed.Load() != 1 || w.Header().Get("Content-Disposition")+w.Header().Get("X-Meta") != "" {
			t.Errorf("%s: status %d, closed %d times, headers %v", name, p.Status, s.closed.Load(), w.Header())
		}
	}
	// This EOF is not the end of the Body.
	problemOf(t, serve(File(func(context.Context, Empty) (FileResult, error) {
		return FileResult{Body: strings.NewReader("x")}, io.EOF
	}), get())).is(t, 500, "INTERNAL_SERVER_ERROR")
	problemOf(t, serve(sendFile(nil), get())).is(t, 500, "INTERNAL_SERVER_ERROR")
	problemOf(t, serve(File(func(context.Context, Empty) (FileResult, error) { panic("x") }), get())).is(t, 500, "INTERNAL_SERVER_ERROR")
}

// Not parallel, because it changes the logger.
func TestFileErrorAfterFirstByte(t *testing.T) {
	log := captureLog(t)
	for name, end := range map[string]func([]byte) (int, error){
		"error":           func([]byte) (int, error) { return 0, errors.New("disk") },
		"error with data": func(p []byte) (int, error) { return copy(p, "x"), errors.New("disk") },
		"short":           func([]byte) (int, error) { return 0, io.ErrUnexpectedEOF },
		"panic":           func([]byte) (int, error) { panic("disk") },
	} {
		log.Reset()
		s := &source{Reader: io.MultiReader(strings.NewReader("first"), readFunc(end))}
		w, aborted := serveAborted(sendFile(s), get())
		if !aborted || s.closed.Load() != 1 || w.Code != 200 || !strings.HasPrefix(w.Body.String(), "first") {
			t.Errorf("%s: aborted %v, closed %d times, %d %q", name, aborted, s.closed.Load(), w.Code, w.Body)
		}
		if strings.Count(log.String(), "\n") != 1 {
			t.Errorf("%s: logged %q", name, log)
		}

		// The client must not get a complete file.
		s = &source{Reader: io.MultiReader(strings.NewReader("first"), readFunc(end))}
		server := httptest.NewServer(sendFile(s))
		res, err := http.Get(server.URL)
		if err != nil {
			t.Fatal(err)
		}
		if data, err := io.ReadAll(res.Body); err == nil {
			t.Errorf("%s: the client got %q without an error", name, data)
		}
		_ = res.Body.Close()
		server.Close()
		equal(t, s.closed.Load(), int32(1))
	}
}

type badCloser struct{ io.Reader }

func (badCloser) Close() error { panic("close") }

func TestFileCloseFails(t *testing.T) {
	log := captureLog(t)
	w := serve(sendFile(badCloser{strings.NewReader("abc")}), get())
	equal(t, w.Body.String(), "abc")
	if !strings.Contains(log.String(), "close") {
		t.Errorf("logged %q", log)
	}
}

func TestFileFromUpload(t *testing.T) {
	count := tempFiles(t)
	content := strings.Repeat("a", 3*mb)
	for _, fail := range []bool{false, true} {
		h := File(func(_ context.Context, req single) (FileResult, error) {
			f, err := req.File.Open()
			if err != nil {
				return FileResult{}, err
			}
			var body io.Reader = f
			if fail {
				body = io.MultiReader(io.LimitReader(f, 2*mb), readFunc(func([]byte) (int, error) { panic("x") }))
			}
			check := readFunc(func(p []byte) (int, error) {
				equal(t, count(), 1)
				return body.Read(p)
			})
			return FileResult{Filename: req.File.Filename, Body: check}, nil
		})
		w, aborted := serveAborted(h, formRequest(file("file", "a", content)))
		equal(t, []any{w.Code, aborted, count()}, []any{200, fail, 0})
		if !fail && w.Body.String() != content {
			t.Error("the content is different")
		}
	}
}

func TestFileGoexit(t *testing.T) {
	count := tempFiles(t)
	s := &source{Reader: io.MultiReader(strings.NewReader("first"), readFunc(func([]byte) (int, error) { runtime.Goexit(); return 0, nil }))}
	done := make(chan struct{})
	go func() {
		defer close(done)
		serve(File(func(context.Context, single) (FileResult, error) { return FileResult{Body: s}, nil }),
			formRequest(file("file", "a", strings.Repeat("a", 2*mb))))
	}()
	<-done
	equal(t, []any{s.closed.Load(), count()}, []any{int32(1), 0})
}

func TestFileIsSentProgressively(t *testing.T) {
	t.Parallel()
	next := make(chan struct{})
	reads := 0
	h, _ := strict(t, sendFile(readFunc(func(p []byte) (int, error) {
		if reads++; reads > 1 {
			<-next // the client must get each chunk before the next one exists
		}
		if reads > 3 {
			return 0, io.EOF
		}
		return copy(p, "ab"), nil
	})))
	server := httptest.NewServer(h)
	defer server.Close()
	// The unread body must not break the connection.
	res, err := http.Post(server.URL, "text/plain", strings.NewReader(strings.Repeat("a", mb)))
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	equal(t, res.Close, false)
	for range 3 {
		got := make([]byte, 2)
		if _, err := io.ReadFull(res.Body, got); err != nil {
			t.Fatal(err)
		}
		equal(t, string(got), "ab")
		next <- struct{}{}
	}
	rest, err := io.ReadAll(res.Body)
	equal(t, string(rest), "")
	equal(t, err, nil)
}

// Not parallel, because it changes the logger.
func TestFileAfterDisconnect(t *testing.T) {
	log := captureLog(t)
	for _, first := range []bool{true, false} {
		for _, end := range []error{nil, errors.New("closed")} {
			ctx, cancel := context.WithCancel(t.Context())
			reads := 0
			s := &source{Reader: readFunc(func(p []byte) (int, error) {
				reads++
				if !first || reads == 2 {
					cancel()
					return 0, end
				}
				return copy(p, "ab"), nil
			})}
			_, aborted := serveAborted(sendFile(s), get().WithContext(ctx))
			want := 1
			if first {
				want = 2
			}
			equal(t, []any{aborted, reads, s.closed.Load()}, []any{first, want, int32(1)})
		}
	}
	w := &brokenWriter{ResponseRecorder: httptest.NewRecorder()}
	s := &source{Reader: strings.NewReader("abc")}
	func() {
		defer func() { equal(t, recover(), http.ErrAbortHandler) }()
		sendFile(s)(w, get())
	}()
	equal(t, []any{w.writes, s.closed.Load()}, []any{1, int32(1)})
	equal(t, log.String(), "")
}

// The buffers of the connection are full, so a write blocks until the client is gone.
func TestFileToSlowClient(t *testing.T) {
	log := captureLog(t)

	var last atomic.Int64
	s := &source{Reader: readFunc(func(p []byte) (int, error) {
		last.Store(time.Now().UnixNano())
		return len(p), nil
	})}
	finished := make(chan struct{})
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		defer close(finished)
		sendFile(s)(w, r)
	}))
	defer server.Close()
	conn, err := net.Dial("tcp", server.Listener.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	if _, err := io.WriteString(conn, "GET / HTTP/1.1\r\nHost: x\r\n\r\n"); err != nil {
		t.Fatal(err)
	}
	for last.Load() == 0 || time.Since(time.Unix(0, last.Load())) < 200*time.Millisecond {
		time.Sleep(10 * time.Millisecond)
	}
	_ = conn.Close()
	waitFor(t, "the handler did not stop", finished)
	equal(t, s.closed.Load(), int32(1))
	equal(t, log.String(), "")
}

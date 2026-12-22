package bridge

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"math"
	"net"
	"net/http"
	"net/http/httptest"
	"regexp"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"
)

type token struct {
	Text string   `json:"text"`
	Tags []string `json:"tags"`
}

const doneEvent = "event: done\ndata: {}\n\n"

func heartbeatEvery(d time.Duration) Option {
	return optionFunc(func(c *config) { c.heartbeat = d })
}

func stream[Chunk any](fn func(context.Context, Emitter[Chunk]) error, opts ...Option) http.HandlerFunc {
	return Stream(func(ctx context.Context, _ Empty, emit Emitter[Chunk]) error { return fn(ctx, emit) }, opts...)
}

func get() *http.Request { return httptest.NewRequest("GET", "/x?secret=1", nil) }

// captureLog must not be used in parallel tests.
func captureLog(t *testing.T) *bytes.Buffer {
	t.Helper()
	log := &bytes.Buffer{}
	old := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(log, nil)))
	t.Cleanup(func() { slog.SetDefault(old) })
	return log
}

// strictWriter reports each use after the handler has returned, and writes that are never flushed.
type strictWriter struct {
	http.ResponseWriter
	t        *testing.T
	returned atomic.Bool
	pending  atomic.Int32
}

func (w *strictWriter) Write(data []byte) (int, error) {
	if w.returned.Load() {
		w.t.Errorf("write after the handler returned: %q", data)
	}
	w.pending.Add(1)
	return w.ResponseWriter.Write(data)
}

func (w *strictWriter) FlushError() error {
	if w.returned.Load() {
		w.t.Error("flush after the handler returned")
	}
	w.pending.Store(0)
	return http.NewResponseController(w.ResponseWriter).Flush()
}

func (w *strictWriter) SetWriteDeadline(d time.Time) error {
	if w.returned.Load() {
		w.t.Error("deadline after the handler returned")
	}
	return http.NewResponseController(w.ResponseWriter).SetWriteDeadline(d)
}

// strict wraps h and closes the returned channel when it has returned for the first time. The stream
// only gets a writer with the method Unwrap, as behind a middleware.
func strict(t *testing.T, h http.Handler) (http.Handler, <-chan struct{}) {
	finished := make(chan struct{})
	var once sync.Once
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		s := &strictWriter{ResponseWriter: w, t: t}
		h.ServeHTTP(struct{ unwrapper }{unwrapper{s}}, r)
		s.returned.Store(true)
		if n := s.pending.Load(); n > 0 && r.Context().Err() == nil && w.Header().Get("Content-Type") == "text/event-stream" {
			t.Errorf("%d writes were not flushed", n)
		}
		once.Do(func() { close(finished) })
	}), finished
}

// unwrapper has no method Flush of its own.
type unwrapper struct{ w http.ResponseWriter }

func (u unwrapper) Header() http.Header            { return u.w.Header() }
func (u unwrapper) Write(data []byte) (int, error) { return u.w.Write(data) }
func (u unwrapper) WriteHeader(status int)         { u.w.WriteHeader(status) }
func (u unwrapper) Unwrap() http.ResponseWriter    { return u.w }

func waitFor(t *testing.T, what string, c <-chan struct{}) {
	t.Helper()
	select {
	case <-c:
	case <-time.After(5 * time.Second):
		t.Fatalf("timeout: %s", what)
	}
}

// noStreamGoroutines must not be used in parallel tests. A goroutine that has finished its work may
// still need a moment to disappear.
func noStreamGoroutines(t *testing.T) {
	t.Helper()
	var stacks string
	for range 200 {
		buf := make([]byte, 1<<20)
		stacks = string(buf[:runtime.Stack(buf, true)])
		if !strings.Contains(stacks, "(*streamWriter)") {
			return
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Errorf("goroutines left:\n%s", stacks)
}

func TestStream(t *testing.T) {
	t.Parallel()
	w := serve(stream(func(_ context.Context, emit Emitter[token]) error {
		return errors.Join(emit(token{Text: "Hal\no"}), emit(token{Text: "é", Tags: []string{"a"}}))
	}), get())
	equal(t, w.Code, 200)
	equal(t, w.Flushed, true)
	equal(t, w.Header(), http.Header{
		"Content-Type":      {"text/event-stream"},
		"Cache-Control":     {"no-cache, no-transform"},
		"X-Accel-Buffering": {"no"},
	})
	equal(t, w.Body.String(), "event: data\ndata: {\"text\":\"Hal\\no\",\"tags\":[]}\n\n"+
		"event: data\ndata: {\"text\":\"é\",\"tags\":[\"a\"]}\n\n"+doneEvent)
}

func TestStreamChunks(t *testing.T) {
	t.Parallel()
	w := serve(stream(func(_ context.Context, emit Emitter[any]) error {
		for _, chunk := range []any{nil, []int(nil), map[string]int(nil), "", 0, json.RawMessage("{\n\"a\":\r\n1}")} {
			if err := emit(chunk); err != nil {
				return err
			}
		}
		return nil
	}), get())
	want := ""
	for _, data := range []string{"null", "[]", "{}", `""`, "0", `{"a":1}`} {
		want += "event: data\ndata: " + data + "\n\n"
	}
	equal(t, w.Body.String(), want+doneEvent)
}

func TestEmptyStream(t *testing.T) {
	t.Parallel()
	w := serve(stream(func(ctx context.Context, _ Emitter[token]) error {
		Response(ctx).Status(202)
		return nil
	}), get())
	equal(t, w.Code, 202)
	equal(t, w.Header().Get("Content-Type"), "text/event-stream")
	equal(t, w.Body.String(), doneEvent)
}

func TestStreamPipeline(t *testing.T) {
	t.Parallel()
	type body struct {
		Name string `json:"name" validate:"min=3"`
	}
	type req struct {
		ID   int `query:"id"`
		Body body
	}
	h := Stream(func(ctx context.Context, r req, emit Emitter[string]) error {
		return emit(fmt.Sprint(r.ID, r.Body.Name, Request(ctx).Method))
	}, MaxBodySize(100))
	w := serve(h, jsonRequest("POST", "/?id=7", `{"name":"abc"}`))
	equal(t, w.Body.String(), "event: data\ndata: \"7abcPOST\"\n\n"+doneEvent)

	problemOf(t, serve(h, jsonRequest("POST", "/?id=7", `{"name":"a"}`))).paths(t, "body.name")
	problemOf(t, serve(h, jsonRequest("POST", "/", `{"name":"abc"}`))).paths(t, "id")
	problemOf(t, serve(h, jsonRequest("POST", "/?id=7", strings.Repeat(" ", 101)))).is(t, 413, "PAYLOAD_TOO_LARGE")
	r := jsonRequest("POST", "/?id=7", `{"name":"abc"}`)
	r.Header.Set("Sec-Fetch-Site", "cross-site")
	problemOf(t, serve(h, r)).is(t, 403, "CROSS_ORIGIN_REQUEST")
}

func TestStreamErrorBeforeFirstEvent(t *testing.T) {
	t.Parallel()
	fail := func(err error, opts ...Option) *httptest.ResponseRecorder {
		return serve(stream(func(ctx context.Context, _ Emitter[token]) error {
			Response(ctx).Header().Set("X-Test", "1")
			Response(ctx).SetCookie(&http.Cookie{Name: "a", Value: "b"})
			return err
		}, opts...), get())
	}
	w := fail(errLocked.New(Empty{}, "Locked"), WithErrors(errLocked))
	equal(t, w.Code, 423)
	equal(t, w.Body.String(), `{"code":"LOCKED","message":"Locked"}`)
	equal(t, w.Header(), http.Header{"Content-Type": {"application/json"}, "Content-Length": {"36"}})
	problemOf(t, fail(errLocked.New(Empty{}, "Locked"))).is(t, 500, "INTERNAL_SERVER_ERROR")
	problemOf(t, serve(stream(func(context.Context, Emitter[token]) error { panic("boom") }), get())).is(t, 500, "INTERNAL_SERVER_ERROR")
}

func TestStreamRejectsEmptyChunks(t *testing.T) {
	t.Parallel()
	w := serve(stream(func(context.Context, Emitter[Empty]) error {
		t.Error("the handler was called")
		return nil
	}), get())
	problemOf(t, w).is(t, 500, "INTERNAL_SERVER_ERROR")
}

// Not parallel, because it changes the environment and the logger.
func TestStreamErrorAfterFirstEvent(t *testing.T) {
	log := captureLog(t)
	for _, c := range []struct {
		name   string
		fail   func() error
		data   string // in production
		detail string // in the log, and in development also in the event
	}{
		{"built-in", func() error { return fmt.Errorf("wrapped: %w", NotFound("Gone")) }, `{"code":"NOT_FOUND","message":"Gone"}`, ""},
		{"registered", func() error { return errStock.New(stockData{Available: 2}, "Low") }, `{"code":"INSUFFICIENT_STOCK","message":"Low","data":{"available":2,"shops":[]}}`, ""},
		{"not registered", func() error { return errLocked.New(Empty{}, "x") }, `{"code":"INTERNAL_SERVER_ERROR","message":"Internal server error"}`, "WithErrors"},
		{"ordinary", func() error { return errors.New("password wrong") }, `{"code":"INTERNAL_SERVER_ERROR","message":"Internal server error"}`, "password wrong"},
		{"panic", func() error { panic("boom") }, `{"code":"INTERNAL_SERVER_ERROR","message":"Internal server error"}`, "panic: boom"},
		{"canceled by itself", func() error { return context.Canceled }, `{"code":"INTERNAL_SERVER_ERROR","message":"Internal server error"}`, "canceled"},
	} {
		for _, env := range []string{"production", "", "development"} {
			t.Setenv("NODE_ENV", env)
			log.Reset()
			w := serve(stream(func(_ context.Context, emit Emitter[int]) error {
				if err := emit(1); err != nil {
					return err
				}
				return c.fail()
			}, WithErrors(errStock)), get())
			equal(t, w.Code, 200)
			event, ok := strings.CutPrefix(w.Body.String(), "event: data\ndata: 1\n\nevent: error\ndata: ")
			if !ok {
				t.Fatalf("%s: %q", c.name, w.Body)
			}
			if env == "development" && c.detail != "" {
				if !strings.Contains(event, c.detail) || strings.Count(event, "\n") != 2 || !strings.HasSuffix(event, "\n\n") {
					t.Errorf("%s: %q", c.name, event)
				}
			} else {
				equal(t, event, c.data+"\n\n")
			}
			if c.detail == "" && log.Len() > 0 || !strings.Contains(log.String(), c.detail) || strings.Contains(log.String(), "secret") {
				t.Errorf("%s: log %q", c.name, log)
			}
		}
	}
}

func TestStreamResponseMeta(t *testing.T) {
	t.Parallel()
	h := stream(func(ctx context.Context, emit Emitter[int]) error {
		res := Response(ctx)
		res.Status(201)
		res.Header().Set("X-Test", "1")
		for _, name := range []string{"Content-Type", "Cache-Control", "X-Accel-Buffering", "Content-Length"} {
			res.Header().Set(name, "5")
		}
		res.SetCookie(&http.Cookie{Name: "a", Value: "b"})
		err := emit(1)
		// Too late.
		res.Status(202)
		res.Header().Set("X-Test", "2")
		res.Header().Set("X-Late", "1")
		return err
	})
	w := httptest.NewRecorder()
	w.Header().Set("Set-Cookie", "proxy=1")
	w.Header().Set("Content-Length", "9")
	h(w, get())
	equal(t, w.Code, 201)
	equal(t, w.Result().Header, http.Header{
		"Content-Type":      {"text/event-stream"},
		"Cache-Control":     {"no-cache, no-transform"},
		"X-Accel-Buffering": {"no"},
		"X-Test":            {"1"},
		"Set-Cookie":        {"proxy=1", "a=b; Path=/"},
	})
}

func TestStreamStatusWithoutBody(t *testing.T) {
	t.Parallel()
	for _, status := range []int{204, 205} {
		for name, run := range map[string]func(Emitter[int]) error{
			"returned": func(emit Emitter[int]) error { return emit(1) },
			"ignored":  func(emit Emitter[int]) error { _ = emit(1); return nil },
			"no chunk": func(Emitter[int]) error { return nil },
		} {
			w := serve(stream(func(ctx context.Context, emit Emitter[int]) error {
				Response(ctx).Status(status)
				return run(emit)
			}), get())
			if w.Code != 500 {
				t.Errorf("%d %s: status %d", status, name, w.Code)
			}
			problemOf(t, w).is(t, 500, "INTERNAL_SERVER_ERROR")
		}
	}
}

func TestStreamInvalidChunk(t *testing.T) {
	t.Parallel()
	// Nothing is written, so the response can still be a JSON error.
	w := serve(stream(func(_ context.Context, emit Emitter[float64]) error { return emit(math.NaN()) }), get())
	problemOf(t, w).is(t, 500, "INTERNAL_SERVER_ERROR")
	// The stream can go on.
	w = serve(stream(func(_ context.Context, emit Emitter[float64]) error {
		if emit(1) != nil || emit(math.NaN()) == nil {
			t.Error("wrong result of emit")
		}
		return emit(2)
	}), get())
	equal(t, w.Body.String(), "event: data\ndata: 1\n\nevent: data\ndata: 2\n\n"+doneEvent)
}

func TestStreamDiscardsBodyFirst(t *testing.T) {
	t.Parallel()
	for name, fn := range map[string]func(context.Context, Emitter[int]) error{
		"chunk":    func(_ context.Context, emit Emitter[int]) error { return emit(1) },
		"no chunk": func(context.Context, Emitter[int]) error { return nil },
		"error":    func(context.Context, Emitter[int]) error { return NotFound("x") },
	} {
		body := strings.NewReader(strings.Repeat("a", 1<<20))
		w := &bodyCheck{ResponseRecorder: httptest.NewRecorder(), body: body}
		stream(fn)(w, httptest.NewRequest("POST", "/", body))
		if !w.written || w.left != 0 {
			t.Errorf("%s: written %v with %d bytes of the body left", name, w.written, w.left)
		}
	}
}

type bodyCheck struct {
	*httptest.ResponseRecorder
	body    *strings.Reader
	left    int
	written bool
}

func (w *bodyCheck) WriteHeader(status int) {
	w.left, w.written = w.body.Len(), true
	w.ResponseRecorder.WriteHeader(status)
}

// The clock in synctest is fake, so this checks the real interval.
func TestHeartbeat(t *testing.T) {
	t.Parallel()
	synctest.Test(t, func(t *testing.T) {
		start := time.Now()
		h, _ := strict(t, stream(func(_ context.Context, emit Emitter[int]) error {
			time.Sleep(time.Minute) // no heartbeat before the first event
			if err := emit(1); err != nil {
				return err
			}
			time.Sleep(31 * time.Second)
			return emit(2)
		}))
		w := serve(h, get())
		equal(t, w.Body.String(), "event: data\ndata: 1\n\n: ping\n\n: ping\n\nevent: data\ndata: 2\n\n"+doneEvent)
		equal(t, time.Since(start), 91*time.Second)
		time.Sleep(time.Minute) // strict reports a late heartbeat
	})
}

func TestSlowStartThenError(t *testing.T) {
	t.Parallel()
	synctest.Test(t, func(t *testing.T) {
		w := serve(stream(func(context.Context, Emitter[int]) error {
			time.Sleep(time.Hour)
			return NotFound("x")
		}), get())
		problemOf(t, w).is(t, 404, "NOT_FOUND")
	})
}

// Run with -race.
func TestConcurrentEmit(t *testing.T) {
	t.Parallel()
	h, _ := strict(t, stream(func(_ context.Context, emit Emitter[string]) error {
		var wg sync.WaitGroup
		for range 8 {
			wg.Go(func() {
				for range 200 {
					if err := emit("abc"); err != nil {
						t.Error(err)
					}
				}
			})
		}
		wg.Wait()
		time.Sleep(5 * time.Millisecond)
		return nil
	}, heartbeatEvery(20*time.Microsecond)))
	w := serve(h, get())
	event := "event: data\ndata: \"abc\"\n\n"
	body := w.Body.String()
	equal(t, strings.Count(body, event), 1600)
	if !regexp.MustCompile(`^(event: data\ndata: "abc"\n\n|: ping\n\n)+event: done\ndata: \{\}\n\n$`).MatchString(body) {
		t.Error("events are mixed up")
	}
	if !strings.Contains(body, ": ping") {
		t.Error("no heartbeat")
	}
}

// Run with -race.
func TestEmitAfterReturn(t *testing.T) {
	t.Parallel()
	for name, result := range map[string]error{"success": nil, "error": NotFound("x")} {
		for _, first := range []bool{true, false} {
			var leftover Emitter[int]
			var wg sync.WaitGroup
			h, _ := strict(t, stream(func(_ context.Context, emit Emitter[int]) error {
				leftover = emit
				if first {
					_ = emit(0)
				}
				for range 4 {
					wg.Go(func() {
						for emit(1) == nil {
						}
					})
				}
				return result
			}, heartbeatEvery(10*time.Microsecond)))
			w := serve(h, get())
			body := w.Body.String()
			wg.Wait()
			if leftover(2) == nil {
				t.Errorf("%s: no error", name)
			}
			equal(t, w.Body.String(), body)
			if n := strings.Count(body, "event: done") + strings.Count(body, "event: error") + strings.Count(body, `{"code":"NOT_FOUND"`); result == nil && n != 1 {
				t.Errorf("%s: %d terminal events in %q", name, n, body)
			}
		}
	}
}

// Not parallel, because it looks at all goroutines.
func TestStreamGoroutines(t *testing.T) {
	for name, end := range map[string]func(cancel func()) error{
		"success":    func(func()) error { return nil },
		"error":      func(func()) error { return errors.New("x") },
		"panic":      func(func()) error { panic("x") },
		"disconnect": func(cancel func()) error { cancel(); return nil },
	} {
		t.Run(name, func(t *testing.T) {
			ctx, cancel := context.WithCancel(context.Background())
			defer cancel()
			h, _ := strict(t, stream(func(_ context.Context, emit Emitter[int]) error {
				_ = emit(1)
				time.Sleep(time.Millisecond)
				return end(cancel)
			}, heartbeatEvery(50*time.Microsecond)))
			for range 20 {
				serve(h, get().WithContext(ctx))
			}
			noStreamGoroutines(t)
		})
	}
}

func TestCloseWaitsForHeartbeat(t *testing.T) {
	t.Parallel()
	synctest.Test(t, func(t *testing.T) {
		ctx, cancel := context.WithCancel(t.Context())
		defer cancel()
		s := newStreamWriter(httptest.NewRecorder(), get().WithContext(ctx), cancel)
		s.stopped.Go(func() {
			<-s.stop
			time.Sleep(time.Second)
		})
		start := time.Now()
		s.release()
		equal(t, time.Since(start), time.Second)
	})
}

// Not parallel, because it changes the logger.
func TestStreamAfterDisconnect(t *testing.T) {
	log := captureLog(t)
	for name, c := range map[string]struct {
		end    func(emitted error) error
		logged bool
	}{
		"success":           {func(error) error { return nil }, false},
		"error of emit":     {func(err error) error { return err }, false},
		"wrapped":           {func(err error) error { return fmt.Errorf("sending: %w", err) }, false},
		"another error":     {func(error) error { return errors.New("disk full") }, true},
		"registered error":  {func(error) error { return errLocked.New(Empty{}, "") }, false},
		"panic":             {func(error) error { panic("real bug") }, true},
		"panic with errors": {func(err error) error { panic(fmt.Sprint(err)) }, true},
	} {
		for _, first := range []bool{true, false} {
			log.Reset()
			ctx, cancel := context.WithCancel(context.Background())
			w := serve(stream(func(ctx context.Context, emit Emitter[int]) error {
				if first {
					_ = emit(1)
				}
				cancel()
				err := emit(2)
				if !errors.Is(err, context.Canceled) || ctx.Err() == nil {
					t.Errorf("%s: emit returned %v", name, err)
				}
				return c.end(err)
			}, WithErrors(errLocked)), get().WithContext(ctx))
			want := ""
			if first {
				want = "event: data\ndata: 1\n\n"
			}
			equal(t, w.Body.String(), want)
			if logged := log.Len() > 0; logged != c.logged {
				t.Errorf("%s: logged %q", name, log)
			}
		}
	}
}

type brokenWriter struct {
	*httptest.ResponseRecorder
	writes int
}

func (w *brokenWriter) Write([]byte) (int, error) { w.writes++; return 0, errors.New("broken pipe") }

// A write can fail before the server notices that the client is gone. Not parallel, because it
// changes the logger.
func TestStreamWriteFails(t *testing.T) {
	log := captureLog(t)
	w := &brokenWriter{ResponseRecorder: httptest.NewRecorder()}
	stream(func(ctx context.Context, emit Emitter[int]) error {
		err := emit(1)
		if err == nil || !strings.Contains(err.Error(), "broken pipe") {
			t.Errorf("emit returned %v", err)
		}
		<-ctx.Done()
		if emit(2) == nil {
			t.Error("the second emit worked")
		}
		return fmt.Errorf("wrapped: %w", err)
	})(w, get())
	equal(t, w.writes, 1)
	equal(t, log.String(), "")
}

// A deadline is not a disconnect: the client still waits for the result.
func TestStreamDeadline(t *testing.T) {
	t.Parallel()
	for _, first := range []bool{true, false} {
		synctest.Test(t, func(t *testing.T) {
			ctx, cancel := context.WithTimeout(t.Context(), time.Second)
			defer cancel()
			w := serve(stream(func(ctx context.Context, emit Emitter[int]) error {
				if first {
					_ = emit(1)
				}
				<-ctx.Done()
				return emit(2)
			}), get().WithContext(ctx))
			want := `{"code":"INTERNAL_SERVER_ERROR","message":"Internal server error"}`
			if first {
				want = "event: data\ndata: 1\n\nevent: error\ndata: " + want + "\n\n"
			}
			equal(t, w.Body.String(), want)
		})
	}
}

func TestStreamOverHTTP(t *testing.T) {
	t.Parallel()
	next := make(chan struct{})
	h, _ := strict(t, stream(func(_ context.Context, emit Emitter[int]) error {
		for i := range 3 {
			if err := emit(i); err != nil {
				return err
			}
			<-next // the client must get each event before the next one exists
		}
		return nil
	}))
	server := httptest.NewServer(h)
	defer server.Close()
	// The unread body must not break the connection.
	res, err := http.Post(server.URL, "text/plain", strings.NewReader(strings.Repeat("a", 1<<20)))
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	equal(t, res.Close, false)
	for i := range 3 {
		want := fmt.Sprintf("event: data\ndata: %d\n\n", i)
		got := make([]byte, len(want))
		if _, err := io.ReadFull(res.Body, got); err != nil {
			t.Fatal(err)
		}
		equal(t, string(got), want)
		next <- struct{}{}
	}
	rest, err := io.ReadAll(res.Body)
	equal(t, string(rest), doneEvent)
	equal(t, err, nil)
}

// A silent handler learns about the disconnect from ctx, long before the next heartbeat.
func TestDisconnectOfSilentStream(t *testing.T) {
	t.Parallel()
	for _, method := range []string{"GET", "POST"} {
		h, finished := strict(t, stream(func(ctx context.Context, emit Emitter[int]) error {
			if err := emit(1); err != nil {
				return err
			}
			<-ctx.Done()
			return ctx.Err()
		}))
		server := httptest.NewServer(h)
		ctx, cancel := context.WithCancel(t.Context())
		r, _ := http.NewRequestWithContext(ctx, method, server.URL, strings.NewReader("unread"))
		res, err := http.DefaultClient.Do(r)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := bufio.NewReader(res.Body).ReadString('\n'); err != nil {
			t.Fatal(err)
		}
		cancel()
		waitFor(t, "the handler did not stop", finished)
		_ = res.Body.Close()
		server.Close()
	}
}

// The buffers of the connection are full, so a write blocks. The handler must still end when the
// client goes away, also if the client only closes its half of the connection.
func TestDisconnectOfSlowClient(t *testing.T) {
	t.Parallel()
	for name, leave := range map[string]func(*net.TCPConn) error{
		"close":      (*net.TCPConn).Close,
		"half close": (*net.TCPConn).CloseWrite,
	} {
		for _, heartbeat := range []time.Duration{time.Hour, time.Millisecond} {
			var last atomic.Int64
			h, finished := strict(t, stream(func(_ context.Context, emit Emitter[string]) error {
				chunk := strings.Repeat("a", 1<<20)
				for {
					last.Store(time.Now().UnixNano())
					if err := emit(chunk); err != nil {
						return err
					}
				}
			}, heartbeatEvery(heartbeat)))
			server := httptest.NewServer(h)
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
			if err := leave(conn.(*net.TCPConn)); err != nil {
				t.Fatal(err)
			}
			waitFor(t, name+": the handler did not stop", finished)
			_ = conn.Close()
			server.Close()
		}
	}
}

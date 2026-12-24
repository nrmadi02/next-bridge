package bridge

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"log"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

type userKey struct{}

// logEntry is what a custom handler gets.
type logEntry struct {
	user  any
	level slog.Level
	attrs map[string]any
}

type recordingHandler struct {
	slog.Handler
	entries []logEntry
}

func (h *recordingHandler) Enabled(context.Context, slog.Level) bool { return true }

func (h *recordingHandler) Handle(ctx context.Context, r slog.Record) error {
	entry := logEntry{ctx.Value(userKey{}), r.Level, map[string]any{}}
	r.Attrs(func(a slog.Attr) bool { entry.attrs[a.Key] = a.Value.Any(); return true })
	h.entries = append(h.entries, entry)
	return nil
}

// recordLog must not be used in parallel tests.
func recordLog(t *testing.T) *recordingHandler {
	t.Helper()
	h := &recordingHandler{Handler: slog.DiscardHandler}
	old := slog.Default()
	slog.SetDefault(slog.New(h))
	t.Cleanup(func() { slog.SetDefault(old) })
	return h
}

type queryError struct{ table string }

func (e *queryError) Error() string { return "no table " + e.table }

type failure struct {
	handler http.HandlerFunc
	aborts  bool // the connection breaks instead of an error response
}

// failures returns a handler for each way in which fail can end a request.
func failures(fail func() error) map[string]failure {
	read := readFunc(func([]byte) (int, error) { return 0, fail() })
	return map[string]failure{
		"JSON":         {Handle(func(context.Context, Empty) (Empty, error) { return Empty{}, fail() }), false},
		"stream":       {stream(func(context.Context, Emitter[int]) error { return fail() }), false},
		"later stream": {stream(func(_ context.Context, emit Emitter[int]) error { _ = emit(1); return fail() }), false},
		"file":         {File(func(context.Context, Empty) (FileResult, error) { return FileResult{}, fail() }), false},
		"body":         {sendFile(read), false},
		"later body":   {sendFile(io.MultiReader(strings.NewReader("first"), read)), true},
	}
}

func requestOfUser() *http.Request {
	r := get()
	return r.WithContext(context.WithValue(r.Context(), userKey{}, "ann"))
}

// Not parallel, because it changes the logger.
func TestLogHasTheError(t *testing.T) {
	recorded := recordLog(t)
	cause := &queryError{"users"}
	err := fmt.Errorf("loading: %w", cause)
	for name, f := range failures(func() error { return err }) {
		recorded.entries = nil
		if _, aborted := serveAborted(f.handler, requestOfUser()); aborted != f.aborts {
			t.Errorf("%s: aborted is %v", name, aborted)
		}
		if len(recorded.entries) != 1 {
			t.Fatalf("%s: %d entries", name, len(recorded.entries))
		}
		equal(t, recorded.entries[0], logEntry{"ann", slog.LevelError, map[string]any{"method": "GET", "path": "/x", "error": err}})
		logged, _ := recorded.entries[0].attrs["error"].(error)
		var query *queryError
		if !errors.Is(logged, cause) || !errors.As(logged, &query) || query != cause {
			t.Errorf("%s: logged %#v", name, logged)
		}
	}

	// The reason is added to the error, which can still be found.
	recorded.entries = nil
	locked := errLocked.New(Empty{}, "x")
	failWith(locked)
	logged, _ := recorded.entries[0].attrs["error"].(error)
	if !errors.Is(logged, locked) || !strings.Contains(logged.Error(), "WithErrors") {
		t.Errorf("logged %#v", logged)
	}
}

// Not parallel, because it changes the logger.
func TestLogOfPanic(t *testing.T) {
	recorded := recordLog(t)
	notFound := NotFound("x")
	for name, f := range failures(func() error { panic(notFound) }) {
		recorded.entries = nil
		if w, _ := serveAborted(f.handler, requestOfUser()); w.Code != 500 && !strings.HasPrefix(name, "later") {
			t.Errorf("%s: status %d", name, w.Code)
		}
		if len(recorded.entries) != 1 {
			t.Fatalf("%s: %d entries", name, len(recorded.entries))
		}
		entry := recorded.entries[0]
		equal(t, entry.user, "ann")
		logged, ok := entry.attrs["error"].(error)
		if !ok || logged.Error() != "panic: NOT_FOUND: x" {
			t.Fatalf("%s: logged %#v", name, entry.attrs["error"])
		}
		// Otherwise, the panic would be answered like a returned error.
		if errors.Is(logged, notFound) {
			t.Errorf("%s: the panic wraps its value", name)
		}
		if stack, _ := entry.attrs["stack"].(string); !strings.Contains(stack, "log_test.go") {
			t.Errorf("%s: stack %q", name, stack)
		}
	}
}

// Not parallel, because it changes the logger.
func TestLogOfErrorWithoutText(t *testing.T) {
	var out bytes.Buffer
	old, oldWriter, oldFlags := slog.Default(), log.Writer(), log.Flags()
	t.Cleanup(func() {
		slog.SetDefault(old)
		log.SetOutput(oldWriter)
		log.SetFlags(oldFlags)
	})
	for name, logger := range map[string]*slog.Logger{
		"JSON":     slog.New(slog.NewJSONHandler(&out, nil)),
		"text":     slog.New(slog.NewTextHandler(&out, nil)),
		"built-in": builtinLogger,
	} {
		slog.SetDefault(logger)
		log.SetOutput(&out) // after SetDefault, which changes it
		for kind, f := range failures(func() error { return badError{} }) {
			out.Reset()
			w, aborted := serveAborted(f.handler, get())
			equal(t, aborted, f.aborts)
			if !strings.HasPrefix(kind, "later") {
				problemOf(t, w).is(t, 500, "INTERNAL_SERVER_ERROR")
			}
			if strings.Count(out.String(), "\n") != 1 || !strings.Contains(out.String(), "panic: no text") {
				t.Errorf("%s, %s: logged %q", name, kind, out.String())
			}
		}
	}
}

// Not parallel, because it changes the environment and the logger.
func TestLogOfTemporaryFile(t *testing.T) {
	recorded := recordLog(t)
	tempFiles(t)
	r := formRequest(file("file", "a", strings.Repeat("a", 2*mb)))
	w := httptest.NewRecorder()
	Handle(func(context.Context, single) (Empty, error) {
		for _, name := range must(filepath.Glob(filepath.Join(os.TempDir(), "next-bridge-*"))) {
			if err := os.Remove(name); err != nil {
				t.Skip("the system does not remove open files")
			}
		}
		return Empty{}, nil
	})(w, r.WithContext(context.WithValue(r.Context(), userKey{}, "ann")))
	equal(t, w.Code, 204)
	if len(recorded.entries) != 1 {
		t.Fatalf("%d entries", len(recorded.entries))
	}
	equal(t, recorded.entries[0].user, "ann")
	if logged, _ := recorded.entries[0].attrs["error"].(error); !errors.Is(logged, os.ErrNotExist) {
		t.Errorf("logged %#v", logged)
	}
}

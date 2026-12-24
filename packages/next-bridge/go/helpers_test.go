package bridge

import (
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"reflect"
	"strings"
	"testing"
)

// builtinLogger is the logger of a program that does not set one.
var builtinLogger = slog.Default()

func TestMain(m *testing.M) {
	// Tests that look at the log set their own logger.
	slog.SetDefault(slog.New(slog.DiscardHandler))
	os.Exit(m.Run())
}

// nextRequest builds a request like the code that Next generates around a route: it matches the
// encoded path against the folder pattern and sets the path values.
func nextRequest(t *testing.T, method, pattern, target string, body io.Reader) *http.Request {
	t.Helper()
	r := httptest.NewRequest(method, target, body)
	split := func(path string) []string {
		path = strings.TrimSuffix(strings.TrimPrefix(path, "/"), "/")
		if path == "" {
			return nil
		}
		return strings.Split(path, "/")
	}
	var segments []string
	for _, s := range split(r.URL.EscapedPath()) {
		decoded, err := url.PathUnescape(s)
		if err != nil {
			t.Fatal(err)
		}
		segments = append(segments, decoded)
	}
	for i, s := range split(pattern) {
		name := strings.Trim(s, "[]")
		rest, isCatchAll := strings.CutPrefix(name, "...")
		switch {
		case isCatchAll:
			var values []string
			if i < len(segments) {
				values = segments[i:]
			}
			for j := range values {
				values[j] = strings.TrimPrefix(values[j], "_NEXTSEP_")
			}
			r.SetPathValue(rest, strings.Join(values, "/"))
		case i >= len(segments):
			t.Fatalf("%s does not match %s", target, pattern)
		case strings.HasPrefix(s, "["):
			r.SetPathValue(name, segments[i])
		case s != segments[i]:
			t.Fatalf("%s does not match %s", target, pattern)
		}
	}
	return r
}

func jsonRequest(method, target, body string) *http.Request {
	r := httptest.NewRequest(method, target, strings.NewReader(body))
	r.Header.Set("Content-Type", "application/json")
	return r
}

func serve(h http.Handler, r *http.Request) *httptest.ResponseRecorder {
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	return w
}

// capture handles r and returns the request value that the handler got, or fails the test.
func capture[Req any](t *testing.T, r *http.Request, opts ...Option) Req {
	t.Helper()
	var got Req
	w := serve(Handle(func(_ context.Context, req Req) (Empty, error) {
		got = req
		return Empty{}, nil
	}, opts...), r)
	if w.Code != http.StatusNoContent {
		t.Fatalf("status %d: %s", w.Code, w.Body)
	}
	return got
}

// reject handles r with a handler that must not be reached.
func reject[Req any](t *testing.T, r *http.Request, opts ...Option) problem {
	t.Helper()
	return problemOf(t, serve(Handle(func(_ context.Context, req Req) (Empty, error) {
		t.Errorf("the handler was called with %+v", req)
		return Empty{}, nil
	}, opts...), r))
}

type problem struct {
	Status  int             `json:"-"`
	Code    string          `json:"code"`
	Message string          `json:"message"`
	Data    json.RawMessage `json:"data"`
}

func problemOf(t *testing.T, w *httptest.ResponseRecorder) problem {
	t.Helper()
	p := problem{Status: w.Code}
	if err := json.Unmarshal(w.Body.Bytes(), &p); err != nil {
		t.Fatalf("%v in %q", err, w.Body)
	}
	if got := w.Header().Get("Content-Type"); got != "application/json" {
		t.Errorf("content type %q", got)
	}
	return p
}

func (p problem) is(t *testing.T, status int, code string) {
	t.Helper()
	if p.Status != status || p.Code != code {
		t.Fatalf("got %d %s (%s), want %d %s", p.Status, p.Code, p.Message, status, code)
	}
}

func (p problem) issues(t *testing.T) []issue {
	t.Helper()
	p.is(t, 400, "VALIDATION_ERROR")
	var data struct {
		Issues []issue `json:"issues"`
	}
	if err := json.Unmarshal(p.Data, &data); err != nil {
		t.Fatal(err)
	}
	return data.Issues
}

func (p problem) paths(t *testing.T, want ...string) {
	t.Helper()
	got := []string{}
	for _, i := range p.issues(t) {
		got = append(got, i.Path)
		if i.Message == "" {
			t.Errorf("no message for %q", i.Path)
		}
	}
	equal(t, got, want)
}

func equal(t *testing.T, got, want any) {
	t.Helper()
	if !reflect.DeepEqual(got, want) {
		t.Errorf("got  %#v\nwant %#v", got, want)
	}
}

func ptr[T any](v T) *T { return &v }

func typeOf[T any]() reflect.Type { return reflect.TypeFor[T]() }

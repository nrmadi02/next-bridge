package bridge

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
)

type user struct{ Name string }

func userFromCookie(ctx context.Context) (user, error) {
	cookie, err := Request(ctx).Cookie("session")
	if err != nil {
		return user{}, Unauthorized("Log in first")
	}
	return user{cookie.Value}, nil
}

func as(name string, r *http.Request) *http.Request {
	r.AddCookie(&http.Cookie{Name: "session", Value: name})
	return r
}

// everyKind returns fn as a handler of JSON, a stream, and a file.
func everyKind[Req any](fn func(context.Context, Req) error, opts ...Option) map[string]http.HandlerFunc {
	return map[string]http.HandlerFunc{
		"JSON": Handle(func(ctx context.Context, req Req) (string, error) { return "ok", fn(ctx, req) }, opts...),
		"stream": Stream(func(ctx context.Context, req Req, emit Emitter[string]) error {
			if err := fn(ctx, req); err != nil {
				return err
			}
			return emit("ok")
		}, opts...),
		"file": File(func(ctx context.Context, req Req) (FileResult, error) {
			return FileResult{Body: strings.NewReader("ok")}, fn(ctx, req)
		}, opts...),
	}
}

func accept(context.Context, Empty) error { return nil }

func TestGuardOrder(t *testing.T) {
	t.Parallel()
	request := func(site string) *http.Request {
		r := httptest.NewRequest("POST", "/?id=0", strings.NewReader("{"+strings.Repeat("x", 30)))
		r.Header.Set("Content-Type", "text/plain")
		r.Header.Set("Sec-Fetch-Site", site)
		return r
	}
	var calls int
	guard := Before(func(ctx context.Context) (user, error) { calls++; return userFromCookie(ctx) })
	for name, h := range everyKind(func(context.Context, ordered) error {
		t.Error("the handler was called")
		return nil
	}, MaxBodySize(20), guard) {
		calls = 0
		problemOf(t, serve(h, request("cross-site"))).is(t, 403, "CROSS_ORIGIN_REQUEST")
		if calls != 0 {
			t.Errorf("%s: the guard ran for another origin", name)
		}
		problemOf(t, serve(h, request("same-origin"))).is(t, 401, "UNAUTHORIZED")
		problemOf(t, serve(h, as("ann", request("same-origin")))).is(t, 413, "PAYLOAD_TOO_LARGE")
		equal(t, calls, 2)
	}
}

func TestSeveralGuards(t *testing.T) {
	t.Parallel()
	var order []string
	step := func(name string, err error) Option {
		return Before(func(context.Context) (bool, error) { order = append(order, name); return true, err })
	}
	for name, h := range everyKind(accept, step("a", nil), step("b", Forbidden("b")), step("c", NotFound("c"))) {
		order = nil
		problemOf(t, serve(h, get())).is(t, 403, "FORBIDDEN")
		if strings.Join(order, "") != "ab" {
			t.Errorf("%s: order %v", name, order)
		}
	}
}

// Run with -race.
func TestGuardRunsOncePerRequest(t *testing.T) {
	t.Parallel()
	var lookups, adminChecks atomic.Int32
	requireUser := DefineGuard(func(ctx context.Context) (user, error) {
		lookups.Add(1)
		return userFromCookie(ctx)
	})
	requireAdmin := DefineGuard(func(ctx context.Context) (user, error) {
		adminChecks.Add(1)
		u, err := requireUser(ctx)
		if err == nil && u.Name != "root" {
			return user{}, Forbidden("Only for admins")
		}
		return u, err
	})
	inHandler := func(ctx context.Context, _ Empty) error {
		errs := make([]error, 20)
		var group sync.WaitGroup
		for i := range errs {
			group.Go(func() {
				u, err := requireAdmin(ctx)
				if err == nil {
					u, err = requireUser(ctx)
				}
				if err == nil && u.Name != "root" {
					t.Errorf("got the user %q", u.Name)
				}
				errs[i] = err
			})
		}
		group.Wait()
		return errors.Join(errs...)
	}
	for _, opts := range [][]Option{nil, {Before(requireUser)}, {Before(requireAdmin)}, {Before(requireUser), Before(requireAdmin)}} {
		for name, h := range everyKind(inHandler, opts...) {
			for _, c := range []struct {
				r              *http.Request
				status, admins int32
			}{{as("root", get()), 200, 1}, {get(), 401, 1}, {as("ann", get()), 403, 1}} {
				lookups.Store(0)
				adminChecks.Store(0)
				w := serve(h, c.r)
				if int32(w.Code) != c.status || lookups.Load() != 1 || adminChecks.Load() > c.admins {
					t.Errorf("%s: status %d, want %d, with %d lookups and %d admin checks", name, w.Code, c.status, lookups.Load(), adminChecks.Load())
				}
			}
		}
	}
}

func TestGuardResultsAreNotMixedUp(t *testing.T) {
	t.Parallel()
	define := func(prefix string) func(context.Context) (string, error) {
		return DefineGuard(func(ctx context.Context) (string, error) {
			u, err := userFromCookie(ctx)
			return prefix + u.Name, err
		})
	}
	first, second := define("first "), define("second ")
	var group sync.WaitGroup
	for _, name := range []string{"ann", "bob", "cid", "dee", "eve"} {
		for kind, h := range everyKind(func(ctx context.Context, _ Empty) error {
			a, errA := first(ctx)
			b, errB := second(ctx)
			if a != "first "+name || b != "second "+name {
				t.Errorf("%s got %q and %q", name, a, b)
			}
			return errors.Join(errA, errB)
		}, Before(first), Before(second)) {
			group.Go(func() {
				for range 20 {
					if w := serve(h, as(name, get())); w.Code != 200 {
						t.Errorf("%s: status %d", kind, w.Code)
					}
				}
			})
		}
	}
	group.Wait()
}

// The result counts for the whole request, so it must not depend on the context of one caller.
func TestGuardIgnoresTheCancellationOfItsCaller(t *testing.T) {
	t.Parallel()
	guard := DefineGuard(func(ctx context.Context) (user, error) { return user{"ann"}, ctx.Err() })
	for name, h := range everyKind(func(ctx context.Context, _ Empty) error {
		canceled, cancel := context.WithCancel(ctx)
		cancel()
		_, _ = guard(canceled)
		_, err := guard(ctx)
		return err
	}) {
		if w := serve(h, get()); w.Code != 200 {
			t.Errorf("%s: status %d", name, w.Code)
		}
	}
}

// guardCase is a guard that has forgotten its result type.
type guardCase struct {
	before Option
	call   func(context.Context) error
}

func guardOf[T any](check func(context.Context) (T, error)) guardCase {
	defined := DefineGuard(check)
	return guardCase{Before(check), func(ctx context.Context) error { _, err := defined(ctx); return err }}
}

func returning[T any](v T) guardCase {
	return guardOf(func(context.Context) (T, error) { return v, nil })
}

// Not parallel, because it changes the logger.
func TestEmptyGuardResult(t *testing.T) {
	recorded := recordLog(t)
	for name, c := range map[string]struct {
		guard guardCase
		empty bool
	}{
		"nil pointer":            {returning[*user](nil), true},
		"zero struct":            {returning(user{}), true},
		"false":                  {returning(false), true},
		"empty string":           {returning(""), true},
		"nil interface":          {returning[any](nil), true},
		"interface of nil":       {returning[any]((*user)(nil)), true},
		"interface of false":     {returning[any](false), true},
		"struct without fields":  {returning(struct{}{}), true},
		"returned rejection":     {returning[any](Unauthorized("x")), true},
		"nil guard":              {guardOf[user](nil), true},
		"true":                   {returning(true), false},
		"user":                   {returning(user{"ann"}), false},
		"pointer":                {returning(&user{}), false},
		"interface of a user":    {returning[any](user{"ann"}), false},
		"bridge.Empty":           {returning(Empty{}), false},
		"interface of the Empty": {returning[any](Empty{}), false},
	} {
		direct := func(ctx context.Context, _ Empty) error { return c.guard.call(ctx) }
		for place, handlers := range map[string]map[string]http.HandlerFunc{
			"Before": everyKind(accept, c.guard.before), "handler": everyKind(direct),
		} {
			for kind, h := range handlers {
				recorded.entries = nil
				w := serve(h, get())
				if !c.empty {
					if w.Code != 200 || len(recorded.entries) != 0 {
						t.Errorf("%s, %s, %s: status %d with %v", name, place, kind, w.Code, recorded.entries)
					}
					continue
				}
				problemOf(t, w).is(t, 500, "INTERNAL_SERVER_ERROR")
				if len(recorded.entries) != 1 {
					t.Fatalf("%s, %s, %s: %d log entries", name, place, kind, len(recorded.entries))
				}
				if err, _ := recorded.entries[0].attrs["error"].(error); err == nil || !strings.Contains(err.Error(), "guard") {
					t.Errorf("%s, %s, %s: logged %v", name, place, kind, err)
				}
			}
		}
	}
}

// Not parallel, because it changes the logger.
func TestGuardPanic(t *testing.T) {
	recorded := recordLog(t)
	calls := 0
	guard := DefineGuard(func(context.Context) (user, error) { calls++; panic(NotFound("x")) })
	again := func(ctx context.Context, _ Empty) error {
		// The panic happens in a goroutine of the user, where nothing would recover it.
		var first error
		done := make(chan struct{})
		go func() { defer close(done); _, first = guard(ctx) }()
		<-done
		_, second := guard(ctx)
		if first == nil || second == nil {
			t.Errorf("got the errors %v and %v", first, second)
		}
		return second
	}
	for place, handlers := range map[string]map[string]http.HandlerFunc{
		"Before":          everyKind(accept, Before(guard)),
		"without define":  everyKind(accept, Before(func(context.Context) (user, error) { calls++; panic("x") })),
		"handler":         everyKind(again),
		"inside of guard": everyKind(accept, Before(DefineGuard(guard))),
	} {
		for kind, h := range handlers {
			recorded.entries, calls = nil, 0
			problemOf(t, serve(h, get())).is(t, 500, "INTERNAL_SERVER_ERROR")
			equal(t, calls, 1)
			if len(recorded.entries) != 1 {
				t.Fatalf("%s, %s: %d log entries", place, kind, len(recorded.entries))
			}
			if stack, _ := recorded.entries[0].attrs["stack"].(string); !strings.Contains(stack, "before_test.go") {
				t.Errorf("%s, %s: stack %q", place, kind, stack)
			}
		}
	}
}

func TestGuardGoexit(t *testing.T) {
	t.Parallel()
	guard := DefineGuard(func(context.Context) (user, error) { runtime.Goexit(); return user{"ann"}, nil })
	for _, h := range everyKind(func(ctx context.Context, _ Empty) error {
		var group sync.WaitGroup
		group.Go(func() { _, _ = guard(ctx) })
		group.Wait()
		u, err := guard(ctx)
		if err == nil {
			t.Errorf("got %v without an error", u)
		}
		return err
	}) {
		problemOf(t, serve(h, get())).is(t, 500, "INTERNAL_SERVER_ERROR")
	}
}

// A handler that ignores the error must not get a user.
func TestRejectingGuardHasNoResult(t *testing.T) {
	t.Parallel()
	guard := DefineGuard(func(context.Context) (user, error) { return user{"ann"}, Unauthorized("expired") })
	serve(Handle(func(ctx context.Context, _ Empty) (Empty, error) {
		for range 2 {
			u, err := guard(ctx)
			equal(t, u, user{})
			equal(t, err, Unauthorized("expired"))
		}
		return Empty{}, nil
	}), get())
}

func TestGuardOutsideOfAHandler(t *testing.T) {
	t.Parallel()
	defer func() {
		if text, _ := recover().(string); !strings.Contains(text, "does not come from a bridge handler") {
			t.Errorf("panic %q", text)
		}
	}()
	_, _ = DefineGuard(userFromCookie)(context.Background())
}

func TestGuardDomainError(t *testing.T) {
	t.Parallel()
	guard := Before(DefineGuard(func(context.Context) (user, error) { return user{}, errLocked.New(Empty{}, "Locked") }))
	for _, h := range everyKind(accept, guard) {
		problemOf(t, serve(h, get())).is(t, 500, "INTERNAL_SERVER_ERROR")
	}
	for _, h := range everyKind(accept, guard, WithErrors(errLocked)) {
		p := problemOf(t, serve(h, get()))
		p.is(t, errLocked.def.status, errLocked.def.code)
		equal(t, p.Message, "Locked")
	}
}

func TestGuardCookie(t *testing.T) {
	t.Parallel()
	setCookie := func(ctx context.Context) (user, error) {
		Response(ctx).SetCookie(&http.Cookie{Name: "session", Value: "longer"})
		return user{"ann"}, nil
	}
	fail := func(context.Context, Empty) error { return NotFound("x") }
	deny := Before(func(context.Context) (bool, error) { return false, Forbidden("x") })
	for kind, h := range everyKind(accept, Before(setCookie)) {
		w := serve(h, get())
		if got := w.Header()["Set-Cookie"]; w.Code != 200 || len(got) != 1 || got[0] != "session=longer; Path=/" {
			t.Errorf("%s: status %d with the cookies %q", kind, w.Code, got)
		}
	}
	for _, handlers := range []map[string]http.HandlerFunc{
		everyKind(fail, Before(setCookie)), everyKind(accept, Before(setCookie), deny),
	} {
		for kind, h := range handlers {
			w := serve(h, get())
			if got := w.Header()["Set-Cookie"]; w.Code < 400 || got != nil {
				t.Errorf("%s: status %d with the cookies %q", kind, w.Code, got)
			}
		}
	}
}

// Not parallel, because it changes the environment.
func TestRejectedUpload(t *testing.T) {
	// Creating a temporary file fails here, so a form that is read is a 500.
	missing := filepath.Join(t.TempDir(), "missing")
	t.Setenv("TMPDIR", missing)
	t.Setenv("TMP", missing)
	content := formBody(file("file", "a", strings.Repeat("a", 3*mb)))
	var body *strings.Reader
	guard := Before(func(ctx context.Context) (user, error) {
		equal(t, body.Len(), len(content))
		return userFromCookie(ctx)
	})
	for kind, h := range everyKind(func(context.Context, single) error { return nil }, guard) {
		for _, length := range []int64{int64(len(content)), -1} {
			request := func() *http.Request {
				body = strings.NewReader(content)
				r := formRequest()
				r.Body, r.ContentLength = io.NopCloser(body), length
				return r
			}
			problemOf(t, serve(h, request())).is(t, 401, "UNAUTHORIZED")
			if body.Len() != 0 {
				t.Errorf("%s: %d bytes are left", kind, body.Len())
			}
			if _, err := os.Stat(missing); !errors.Is(err, os.ErrNotExist) {
				t.Errorf("%s: the directory for temporary files: %v", kind, err)
			}
			// Shows that the check above can fail.
			problemOf(t, serve(h, as("ann", request()))).is(t, 500, "INTERNAL_SERVER_ERROR")
		}
	}
}

// Over a real connection, the response arrives and the connection stays usable.
func TestRejectedUploadOverHTTP(t *testing.T) {
	t.Parallel()
	content := formBody(file("file", "a", strings.Repeat("a", 8*mb)))
	for kind, h := range everyKind(func(context.Context, single) error { return nil }, Before(userFromCookie)) {
		server := httptest.NewServer(h)
		for _, reader := range []io.Reader{strings.NewReader(content), io.MultiReader(strings.NewReader(content))} {
			res, err := http.Post(server.URL, "multipart/form-data; boundary=XX", reader)
			if err != nil {
				t.Fatal(err)
			}
			_ = res.Body.Close()
			if res.StatusCode != 401 || res.Close {
				t.Errorf("%s: status %d, connection closed: %v", kind, res.StatusCode, res.Close)
			}
		}
		server.Close()
	}
}

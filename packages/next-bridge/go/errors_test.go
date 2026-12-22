package bridge

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"log/slog"
	"math"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

type stockData struct {
	Available int      `json:"available"`
	Shops     []string `json:"shops"`
}

var (
	errStock  = DefineError[stockData]("INSUFFICIENT_STOCK", http.StatusConflict)
	errLocked = DefineError[Empty]("LOCKED", http.StatusLocked)
)

func failWith(err error, opts ...Option) *httptest.ResponseRecorder {
	return serve(Handle(func(context.Context, Empty) (Empty, error) { return Empty{}, err }, opts...), httptest.NewRequest("GET", "/x?secret=1", nil))
}

func TestDomainErrors(t *testing.T) {
	t.Parallel()
	registered := WithErrors(errStock, errLocked)
	w := failWith(errStock.New(stockData{Available: 2}, "Not enough"), registered)
	equal(t, w.Code, 409)
	equal(t, w.Body.String(), `{"code":"INSUFFICIENT_STOCK","message":"Not enough","data":{"available":2,"shops":[]}}`)
	// There is no property "data" without data.
	w = failWith(fmt.Errorf("saving: %w", errLocked.New(Empty{}, "Locked")), registered)
	equal(t, w.Code, 423)
	equal(t, w.Body.String(), `{"code":"LOCKED","message":"Locked"}`)
	// Several options add up.
	equal(t, failWith(errLocked.New(Empty{}, ""), WithErrors(errLocked), WithErrors(errStock)).Code, 423)
}

func TestUnregisteredDomainError(t *testing.T) {
	t.Parallel()
	err := errStock.New(stockData{}, "Not enough")
	other := DefineError[Empty]("INSUFFICIENT_STOCK", 422)
	for _, opts := range [][]Option{nil, {WithErrors(errLocked)}, {WithErrors(other)}} {
		problemOf(t, failWith(err, opts...)).is(t, 500, "INTERNAL_SERVER_ERROR")
	}
}

func TestInvalidDefinition(t *testing.T) {
	t.Parallel()
	for _, def := range []ErrorDef[Empty]{DefineError[Empty]("OK", 200), DefineError[Empty]("X", 600), DefineError[Empty]("", 400)} {
		problemOf(t, failWith(nil, WithErrors(def))).is(t, 500, "INTERNAL_SERVER_ERROR")
	}
}

func TestBuiltinErrors(t *testing.T) {
	t.Parallel()
	for _, c := range []struct {
		err    error
		status int
		code   string
	}{
		{BadRequest("m"), 400, "BAD_REQUEST"},
		{Unauthorized("m"), 401, "UNAUTHORIZED"},
		{Forbidden("m"), 403, "FORBIDDEN"},
		{NotFound("m"), 404, "NOT_FOUND"},
		{Conflict("m"), 409, "CONFLICT"},
		{TooManyRequests("m"), 429, "TOO_MANY_REQUESTS"},
	} {
		w := failWith(fmt.Errorf("wrapped: %w", c.err))
		equal(t, w.Code, c.status)
		equal(t, w.Body.String(), `{"code":"`+c.code+`","message":"m"}`)
	}
}

type badError struct{}

func (badError) Error() string { panic("no text") }

// Not parallel, because it changes the environment and the logger.
func TestInternalErrors(t *testing.T) {
	var log bytes.Buffer
	old := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(&log, nil)))
	defer slog.SetDefault(old)

	type run = func() *httptest.ResponseRecorder
	panics := func(value any) run {
		return func() *httptest.ResponseRecorder {
			return serve(Handle(func(context.Context, Empty) (Empty, error) { panic(value) }), httptest.NewRequest("GET", "/x?secret=1", nil))
		}
	}
	fails := func(err error, opts ...Option) run {
		return func() *httptest.ResponseRecorder { return failWith(err, opts...) }
	}
	nan := DefineError[float64]("NAN", 400)
	for _, c := range []struct {
		run    run
		detail string
	}{
		{fails(errors.New("password wrong")), "password wrong"},
		{panics("boom"), "boom"},
		{panics(NotFound("not a result")), "not a result"},
		{fails(errLocked.New(Empty{}, "x")), "WithErrors"},
		{fails(badError{}), "no text"},
		{fails(nan.New(math.NaN(), "x"), WithErrors(nan)), "NaN"},
	} {
		for env, visible := range map[string]bool{"production": false, "": false, "test": false, "Development": false, "development": true} {
			t.Setenv("NODE_ENV", env)
			log.Reset()
			p := problemOf(t, c.run())
			p.is(t, 500, "INTERNAL_SERVER_ERROR")
			if strings.Contains(p.Message, c.detail) != visible || p.Message == "" || p.Data != nil {
				t.Errorf("NODE_ENV=%q: message %q, data %s", env, p.Message, p.Data)
			}
			if !strings.Contains(log.String(), c.detail) || !strings.Contains(log.String(), "path=/x") {
				t.Errorf("log %q", log.String())
			}
			if strings.Contains(log.String(), "secret") {
				t.Error("the query was logged")
			}
		}
	}

	log.Reset()
	panics("boom")()
	if !strings.Contains(log.String(), "errors_test.go") {
		t.Errorf("no stack in %q", log.String())
	}
	for _, status := range []int{204, 302} {
		log.Reset()
		respondWithStatus(status, 1)
		if !strings.Contains(log.String(), fmt.Sprint(status)) {
			t.Errorf("log %q", log.String())
		}
	}
	// Errors that belong to the client are not logged. Neither is what follows from a disconnect.
	log.Reset()
	failWith(NotFound("x"))
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	serve(Handle(func(ctx context.Context, _ Empty) (Empty, error) { return Empty{}, ctx.Err() }),
		httptest.NewRequest("GET", "/", nil).WithContext(ctx))
	equal(t, log.String(), "")
}

// Not parallel, because it changes the logger.
func TestLogAfterDisconnect(t *testing.T) {
	var log bytes.Buffer
	old := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(&log, nil)))
	defer slog.SetDefault(old)

	for name, c := range map[string]struct {
		fail   func(context.Context) error
		logged bool
	}{
		"caused by the disconnect": {func(ctx context.Context) error { return fmt.Errorf("query: %w", ctx.Err()) }, false},
		"another error":            {func(context.Context) error { return errors.New("disk full") }, true},
		"panic":                    {func(context.Context) error { panic("real bug") }, true},
	} {
		log.Reset()
		ctx, cancel := context.WithCancel(context.Background())
		cancel()
		serve(Handle(func(ctx context.Context, _ Empty) (Empty, error) { return Empty{}, c.fail(ctx) }),
			httptest.NewRequest("GET", "/", nil).WithContext(ctx))
		if logged := log.Len() > 0; logged != c.logged {
			t.Errorf("%s: logged is %v, want %v", name, logged, c.logged)
		}
	}
}

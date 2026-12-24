package errorlog

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	bridge "github.com/nrmadi02/next-bridge/go"
)

type sent struct {
	err     error
	stack   string
	request any
}

type requestID struct{}

// record replaces the service. The text of the log goes to the buffer.
func record(t *testing.T) (*[]sent, *bytes.Buffer) {
	if _, ok := slog.Default().Handler().(handler); !ok {
		t.Fatal("init did not set the logger")
	}
	var all []sent
	var text bytes.Buffer
	old := slog.Default()
	t.Cleanup(func() { slog.SetDefault(old) })
	slog.SetDefault(slog.New(handler{slog.NewTextHandler(&text, nil), func(ctx context.Context, err error, stack string) {
		all = append(all, sent{err, stack, ctx.Value(requestID{})})
	}}))
	return &all, &text
}

func serve(ctx context.Context, fail func() error) int {
	r := httptest.NewRequest("GET", "/api/x", nil)
	w := httptest.NewRecorder()
	bridge.Handle(func(context.Context, bridge.Empty) (bridge.Empty, error) { return bridge.Empty{}, fail() })(w, r.WithContext(ctx))
	return w.Code
}

var errDatabase = errors.New("no connection")

func TestInternalErrors(t *testing.T) {
	all, text := record(t)
	ctx := context.WithValue(t.Context(), requestID{}, "r1")

	if status := serve(ctx, func() error { return fmt.Errorf("notes: %w", errDatabase) }); status != http.StatusInternalServerError {
		t.Errorf("status %d", status)
	}
	if status := serve(ctx, func() error { panic("a bug") }); status != http.StatusInternalServerError {
		t.Errorf("status %d", status)
	}
	if len(*all) != 2 {
		t.Fatalf("sent %v", *all)
	}
	if first := (*all)[0]; !errors.Is(first.err, errDatabase) || first.stack != "" || first.request != "r1" {
		t.Errorf("sent %+v", first)
	}
	if second := (*all)[1]; !strings.Contains(second.err.Error(), "a bug") || !strings.Contains(second.stack, "errorlog_test.go") {
		t.Errorf("sent %+v", second)
	}
	if !strings.Contains(text.String(), "no connection") {
		t.Errorf("logged %q", text)
	}
}

func TestOtherErrors(t *testing.T) {
	all, _ := record(t)
	serve(t.Context(), func() error { return bridge.NotFound("x") })
	gone, cancel := context.WithCancel(t.Context())
	cancel()
	serve(gone, gone.Err)
	if len(*all) != 0 {
		t.Errorf("sent %v", *all)
	}
}

func TestOtherLoggers(t *testing.T) {
	all, _ := record(t)
	slog.With("a", 1).WithGroup("b").Error("x", "error", errDatabase)
	if len(*all) != 1 {
		t.Errorf("sent %v", *all)
	}
}

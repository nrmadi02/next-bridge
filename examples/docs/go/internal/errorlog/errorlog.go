// Package errorlog sends the internal errors of the routes that import it to another service.
package errorlog

import (
	"context"
	"log/slog"
	"os"
)

func init() {
	slog.SetDefault(slog.New(handler{slog.NewTextHandler(os.Stderr, nil), send}))
}

// send gets the original error. For a panic, stack says where it happened.
func send(ctx context.Context, err error, stack string) {
	// Call the SDK of your service here.
}

// handler writes the log, and also passes the errors to send.
type handler struct {
	slog.Handler
	send func(ctx context.Context, err error, stack string)
}

func (h handler) Handle(ctx context.Context, record slog.Record) error {
	var err error
	var stack string
	record.Attrs(func(attr slog.Attr) bool {
		switch attr.Key {
		case "error":
			err, _ = attr.Value.Any().(error)
		case "stack":
			stack = attr.Value.String()
		}
		return true
	})
	if err != nil && record.Level >= slog.LevelError {
		h.send(ctx, err, stack)
	}
	return h.Handler.Handle(ctx, record)
}

// Without these two, the loggers from slog.With and slog.WithGroup would not call send.

func (h handler) WithAttrs(attrs []slog.Attr) slog.Handler {
	return handler{h.Handler.WithAttrs(attrs), h.send}
}

func (h handler) WithGroup(name string) slog.Handler {
	return handler{h.Handler.WithGroup(name), h.send}
}

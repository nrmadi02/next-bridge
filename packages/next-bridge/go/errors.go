package bridge

import (
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"reflect"
)

// bridgeError is an error with a response of its own.
type bridgeError struct {
	code    string
	status  int
	message string
	data    any
	hasData bool
	domain  bool // needs to be registered with WithErrors
}

func (e *bridgeError) Error() string { return e.code + ": " + e.message }

func newError(code string, status int, message string) *bridgeError {
	return &bridgeError{code: code, status: status, message: message}
}

// BadRequest returns a BAD_REQUEST error with status 400. Like the other built-in errors, it does
// not need to be registered.
func BadRequest(message string) error {
	return newError("BAD_REQUEST", http.StatusBadRequest, message)
}

// Unauthorized returns an UNAUTHORIZED error with status 401.
func Unauthorized(message string) error {
	return newError("UNAUTHORIZED", http.StatusUnauthorized, message)
}

// Forbidden returns a FORBIDDEN error with status 403.
func Forbidden(message string) error { return newError("FORBIDDEN", http.StatusForbidden, message) }

// NotFound returns a NOT_FOUND error with status 404.
func NotFound(message string) error { return newError("NOT_FOUND", http.StatusNotFound, message) }

// Conflict returns a CONFLICT error with status 409.
func Conflict(message string) error { return newError("CONFLICT", http.StatusConflict, message) }

// TooManyRequests returns a TOO_MANY_REQUESTS error with status 429.
func TooManyRequests(message string) error {
	return newError("TOO_MANY_REQUESTS", http.StatusTooManyRequests, message)
}

// DomainError is an error definition, as returned by [DefineError].
type DomainError interface{ key() errorKey }

type errorKey struct {
	code   string
	status int
}

// ErrorDef defines a domain error whose data has type T.
type ErrorDef[T any] struct{ def errorKey }

func (d ErrorDef[T]) key() errorKey { return d.def }

// DefineError defines a domain error. Use [Empty] as T for an error without data. The status must be
// between 400 and 599.
//
//	var ErrInsufficientStock = bridge.DefineError[StockErrData]("INSUFFICIENT_STOCK", http.StatusConflict)
//
// Handlers that return the error must register it with [WithErrors].
func DefineError[T any](code string, status int) ErrorDef[T] {
	return ErrorDef[T]{errorKey{code, status}}
}

// New returns an error to return from a handler. The client gets the message and the data. The
// error may be wrapped; the text of the wrapping error is not sent.
func (d ErrorDef[T]) New(data T, message string) error {
	e := newError(d.def.code, d.def.status, message)
	e.domain = true
	if _, empty := any(data).(Empty); !empty {
		e.data, e.hasData = data, true
	}
	return e
}

// WithErrors registers the domain errors that a handler can return, which makes them part of the
// type of the operation. Other domain errors become INTERNAL_SERVER_ERROR.
func WithErrors(errs ...DomainError) Option {
	return optionFunc(func(c *config) {
		if c.errors == nil {
			c.errors = make(map[errorKey]bool, len(errs))
		}
		for _, e := range errs {
			k := e.key()
			// Not checked in DefineError: a panic there would stop the server for all routes.
			if k.code == "" || k.status < 400 || k.status > 599 {
				panic(fmt.Sprintf("bridge: the error %q needs a code and a status between 400 and 599, not %d", k.code, k.status))
			}
			c.errors[k] = true
		}
	})
}

type panicError struct {
	value any
	stack []byte
}

func (e *panicError) Error() string { return fmt.Sprintf("panic: %v", e.value) }

func errorReply(r *http.Request, cfg *config, err error) *reply {
	result, failed := protect(func() (*reply, error) {
		var e *bridgeError
		if errors.As(err, &e) {
			if !e.domain || cfg.errors[errorKey{e.code, e.status}] {
				return e.reply()
			}
			err = fmt.Errorf("the domain error is not registered with bridge.WithErrors: %w", err)
		}
		return internalError(r, err).reply()
	})
	if failed != nil {
		// The data of the error cannot be encoded, or its method Error panics.
		result, _ = internalError(r, failed).reply()
	}
	return result
}

func (e *bridgeError) reply() (*reply, error) {
	type body struct {
		Code    string `json:"code"`
		Message string `json:"message"`
	}
	var value any = body{e.code, e.message}
	if e.hasData {
		value = struct {
			body
			Data any `json:"data"`
		}{body{e.code, e.message}, e.data}
	}
	data, err := encodeJSON(reflect.ValueOf(value))
	result := &reply{status: e.status, body: data}
	if e.status == http.StatusRequestEntityTooLarge {
		// The rest of the body is not read, so the connection cannot be used again.
		result.header = http.Header{"Connection": {"close"}}
	}
	return result, err
}

// internalError logs the details. The client only gets them if NODE_ENV is "development".
func internalError(r *http.Request, err error) *bridgeError {
	text := err.Error()
	level := slog.LevelError
	if r.Context().Err() != nil {
		level = slog.LevelDebug // the client is gone, which usually is the reason for the error
	}
	args := []any{"method", r.Method, "path", r.URL.Path, "error", text}
	if p := (*panicError)(nil); errors.As(err, &p) {
		args = append(args, "stack", string(p.stack))
	}
	slog.Log(r.Context(), level, "next-bridge: internal error", args...)

	message := "Internal server error"
	if os.Getenv("NODE_ENV") == "development" {
		message = text
	}
	return newError("INTERNAL_SERVER_ERROR", http.StatusInternalServerError, message)
}

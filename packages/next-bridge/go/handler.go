package bridge

import (
	"context"
	"net/http"
	"reflect"
	"runtime/debug"
	"sync"
	"time"
)

// Option changes the behavior of one handler.
type Option interface{ apply(*config) }

type optionFunc func(*config)

func (f optionFunc) apply(c *config) { f(c) }

type config struct {
	maxBodySize int64 // 0 if it is not set
	origins     *http.CrossOriginProtection
	guards      []func(context.Context) error
	errors      map[errorKey]bool
	heartbeat   time.Duration // only for Stream
}

func newConfig() config {
	return config{origins: defaultOrigins, heartbeat: heartbeatInterval}
}

// Handle turns fn into an HTTP handler. A request passes these steps, and the first failure is
// the response:
//
//  1. origin (403)
//  2. the guards of [Before]
//  3. body size (413)
//  4. content type (415)
//  5. JSON or form syntax (400 BAD_REQUEST), then required fields and types (400 VALIDATION_ERROR)
//  6. `validate` tags (400 VALIDATION_ERROR)
//  7. the method `Validate() error` of Req, if it has one with a value receiver
//  8. fn
//
// Steps 3 to 5 only look at the body if Req has a field named Body, which is sent as JSON, or fields
// with a `form` tag, which are sent as multipart/form-data. It cannot have both. Files of a form are
// described at [Upload].
//
// An error from step 2, 7, or 8 that is neither a built-in error nor registered with [WithErrors]
// becomes INTERNAL_SERVER_ERROR, as does a panic. There is one exception: an ordinary error from
// Validate becomes a VALIDATION_ERROR, and its text is sent to the client.
func Handle[Req, Res any](fn func(context.Context, Req) (Res, error), opts ...Option) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		cfg := newConfig()
		result, err := protect(func() (*reply, error) {
			var files uploads
			defer files.remove(r.Context())
			req, e, err := prepare[Req](r, &cfg, &files, opts)
			if err != nil {
				return nil, err
			}
			res, err := fn(e.context(), req)
			if err != nil {
				return nil, err
			}
			return newReply(&res, e.response)
		})
		if err != nil {
			result = errorReply(r, &cfg, err)
		}
		discardBody(r)
		result.write(w)
	}
}

// prepare runs the steps 1 to 7 of [Handle]. The caller must remove the files, also after an error.
func prepare[Req any](r *http.Request, cfg *config, files *uploads, opts []Option) (req Req, e *exchange, err error) {
	for _, opt := range opts {
		opt.apply(cfg)
	}
	if err := checkOrigin(cfg, r); err != nil {
		return req, nil, err
	}
	e = &exchange{request: r, response: &ResponseMeta{header: http.Header{}}}
	for _, guard := range cfg.guards {
		if err := guard(e.context()); err != nil {
			return req, nil, err
		}
	}
	if err := bind(reflect.ValueOf(&req).Elem(), r, cfg, files); err != nil {
		return req, nil, err
	}
	if err := validateRequest(&req); err != nil {
		return req, nil, err
	}
	return req, e, nil
}

// protect turns a panic into an error. [Handle] writes nothing before the whole response is known,
// so its client always gets a complete response.
func protect[T any](f func() (T, error)) (result T, err error) {
	defer func() {
		if value := recover(); value != nil {
			result, err = *new(T), &panicError{value: value, stack: debug.Stack()}
		}
	}()
	return f()
}

type exchangeKey struct{}

type exchange struct {
	request  *http.Request
	response *ResponseMeta
	guards   sync.Map // the results of DefineGuard: *func(context.Context) (T, error) -> *guardCall[T]
}

func (e *exchange) context() context.Context {
	return context.WithValue(e.request.Context(), exchangeKey{}, e)
}

func exchangeFrom(ctx context.Context, caller string) *exchange {
	e, ok := ctx.Value(exchangeKey{}).(*exchange)
	if !ok {
		panic("bridge." + caller + ": the context does not come from a bridge handler")
	}
	return e
}

// Request returns the HTTP request that is being handled, for example to read a header or cookie.
// If the request type has a Body or fields with a `form` tag, the request body is already consumed
// when the handler runs.
// Request panics if ctx does not come from a bridge handler.
func Request(ctx context.Context) *http.Request { return exchangeFrom(ctx, "Request").request }

// Response returns the status and headers of the response that is being built. They are only sent
// if the handler returns a nil error. An error response has none of them, not even cookies.
// In a [Stream], they are sent with the first event, and later changes have no effect. In a [File],
// they are sent with the first bytes. Response panics if ctx does not come from a bridge handler.
func Response(ctx context.Context) *ResponseMeta { return exchangeFrom(ctx, "Response").response }

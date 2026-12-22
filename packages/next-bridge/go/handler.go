package bridge

import (
	"context"
	"net/http"
	"reflect"
	"runtime/debug"
)

const defaultMaxBodySize = 1 << 20

// Option changes the behavior of one handler.
type Option interface{ apply(*config) }

type optionFunc func(*config)

func (f optionFunc) apply(c *config) { f(c) }

type config struct {
	maxBodySize int64
	origins     *http.CrossOriginProtection
	errors      map[errorKey]bool
}

// Handle turns fn into an HTTP handler. A request passes these steps, and the first failure is
// the response:
//
//  1. origin (403)
//  2. body size (413)
//  3. content type (415)
//  4. JSON syntax (400 BAD_REQUEST), then required fields and types (400 VALIDATION_ERROR)
//  5. `validate` tags (400 VALIDATION_ERROR)
//  6. the method `Validate() error` of Req, if it has one with a value receiver
//  7. fn
//
// Steps 2 to 4 only look at the body if Req has a field named Body.
//
// An error from step 6 or 7 that is neither a built-in error nor registered with [WithErrors]
// becomes INTERNAL_SERVER_ERROR, as does a panic. There is one exception: an ordinary error from
// Validate becomes a VALIDATION_ERROR, and its text is sent to the client.
func Handle[Req, Res any](fn func(context.Context, Req) (Res, error), opts ...Option) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		cfg := config{maxBodySize: defaultMaxBodySize, origins: defaultOrigins}
		result, err := protect(func() (*reply, error) {
			for _, opt := range opts {
				opt.apply(&cfg)
			}
			if err := checkOrigin(&cfg, r); err != nil {
				return nil, err
			}
			var req Req
			if err := bind(reflect.ValueOf(&req).Elem(), r, &cfg); err != nil {
				return nil, err
			}
			if err := validateRequest(&req); err != nil {
				return nil, err
			}
			meta := &ResponseMeta{header: http.Header{}}
			ctx := context.WithValue(r.Context(), exchangeKey{}, &exchange{request: r, response: meta})
			res, err := fn(ctx, req)
			if err != nil {
				return nil, err
			}
			return newReply(&res, meta)
		})
		if err != nil {
			result = errorReply(r, &cfg, err)
		}
		discardBody(r)
		result.write(w)
	}
}

// protect turns a panic into an error. Nothing is written to the client before the whole
// response is known, so the client always gets a complete response.
func protect(f func() (*reply, error)) (result *reply, err error) {
	defer func() {
		if value := recover(); value != nil {
			result, err = nil, &panicError{value: value, stack: debug.Stack()}
		}
	}()
	return f()
}

type exchangeKey struct{}

type exchange struct {
	request  *http.Request
	response *ResponseMeta
}

func exchangeFrom(ctx context.Context, caller string) *exchange {
	e, ok := ctx.Value(exchangeKey{}).(*exchange)
	if !ok {
		panic("bridge." + caller + ": the context does not come from a bridge handler")
	}
	return e
}

// Request returns the HTTP request that is being handled, for example to read a header or cookie.
// If the request type has a Body, the request body is already consumed. Request panics if ctx does
// not come from a bridge handler.
func Request(ctx context.Context) *http.Request { return exchangeFrom(ctx, "Request").request }

// Response returns the status and headers of the response that is being built. They are only sent
// if the handler returns a nil error. An error response has none of them, not even cookies.
// Response panics if ctx does not come from a bridge handler.
func Response(ctx context.Context) *ResponseMeta { return exchangeFrom(ctx, "Response").response }

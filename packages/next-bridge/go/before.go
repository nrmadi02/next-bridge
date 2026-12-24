package bridge

import (
	"context"
	"errors"
	"fmt"
	"reflect"
	"sync"
)

// Before runs guard before the request body is read and before any input is checked, so a caller
// without a session gets a 401 instead of a VALIDATION_ERROR, and its uploads are never stored. The
// guard is usually made with [DefineGuard], which also gives its result to the handler.
//
//	bridge.Handle(create, bridge.Before(auth.RequireUser))(w, r)
//
// An error of the guard is the response, with the same rules as an error of the handler: domain
// errors must be registered with [WithErrors]. An empty result without an error, such as nil, false,
// or a struct with only zero values, becomes INTERNAL_SERVER_ERROR. A guard that has nothing to
// return can return true or [Empty].
//
// The guard can use [Request] and [Response], but it must not read the request body, which would then
// be missing for the handler. With several Before options, the guards run in their order until one of
// them fails.
func Before[T any](guard func(context.Context) (T, error)) Option {
	return optionFunc(func(c *config) {
		c.guards = append(c.guards, func(ctx context.Context) error {
			_, err := runGuard(ctx, guard)
			return err
		})
	})
}

// DefineGuard returns a function that runs check at most once per request and remembers its result,
// also if that is an error or a panic. Use the function with [Before], and call it in the handler to
// get the result:
//
//	var RequireUser = bridge.DefineGuard(func(ctx context.Context) (User, error) { ... })
//
//	func create(ctx context.Context, req CreateReq) (Note, error) {
//		user, err := auth.RequireUser(ctx)
//		if err != nil {
//			return Note{}, err
//		}
//		...
//	}
//
// If a route has no Before, the call in the handler still rejects the request. An empty result is an
// error there too, as described at [Before]. A guard can call other guards.
//
// The function is safe for concurrent use, but [ResponseMeta] is not: do not run several guards that
// change the response at the same time. All callers get the same value, so do not change what it points
// to. A guard that calls itself never returns.
//
// Because the result counts for the whole request, check gets the context of the request, without the
// values and deadlines that a caller has added. The function panics if its ctx does not come from a
// bridge handler.
func DefineGuard[T any](check func(context.Context) (T, error)) func(context.Context) (T, error) {
	key := &check // a different one for each guard, also if the functions are the same
	return func(ctx context.Context) (T, error) {
		e := exchangeFrom(ctx, "DefineGuard")
		stored, _ := e.guards.LoadOrStore(key, &guardCall[T]{})
		call := stored.(*guardCall[T])
		call.once.Do(func() {
			// Stays if check ends its goroutine with runtime.Goexit.
			call.err = errors.New("the guard did not return")
			call.result, call.err = protect(func() (T, error) { return runGuard(e.context(), check) })
		})
		return call.result, call.err
	}
}

// guardCall is the call of one guard in one request.
type guardCall[T any] struct {
	once   sync.Once
	result T
	err    error
}

// runGuard rejects a guard that is written wrongly, instead of letting every caller pass.
func runGuard[T any](ctx context.Context, guard func(context.Context) (T, error)) (T, error) {
	var none T
	if guard == nil {
		return none, errors.New("the guard is nil")
	}
	result, err := guard(ctx)
	if err != nil {
		return none, err
	}
	if _, isError := any(result).(error); isError {
		return none, errors.New("the guard returned an error as its result; return it as the error to reject the request")
	}
	if isEmptyResult(reflect.ValueOf(&result).Elem()) {
		return none, fmt.Errorf("the guard returned an empty %s without an error; "+
			"return an error to reject the request, or true or bridge.Empty if there is no result", reflect.TypeFor[T]())
	}
	return result, nil
}

func isEmptyResult(v reflect.Value) bool {
	for v.Kind() == reflect.Interface {
		if v.IsNil() {
			return true
		}
		v = v.Elem() // an interface that holds a nil pointer is not a zero value itself
	}
	return v.IsZero() && v.Type() != reflect.TypeFor[Empty]()
}

// Package auth has the guard of the lab. Its twin is lib/auth.ts.
package auth

import (
	"context"
	"net/http"

	bridge "github.com/nrmadi02/next-bridge/go"
)

type User struct {
	Name string
}

// RequireUser reads the cookie of /api/go/session, which is the user name without a signature. Never do this
// in a real app. It keeps no state, because every route.go is a process of its own in `next dev`.
var RequireUser = bridge.DefineGuard(func(ctx context.Context) (User, error) {
	cookie, err := bridge.Request(ctx).Cookie("session")
	if err != nil {
		return User{}, bridge.Unauthorized("You are not logged in")
	}
	res := bridge.Response(ctx)
	res.Header().Set("X-User", cookie.Value)
	res.SetCookie(&http.Cookie{Name: "renewed", Value: cookie.Value})
	return User{Name: cookie.Value}, nil
})

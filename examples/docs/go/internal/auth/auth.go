// Package auth finds out who sent a request.
package auth

import (
	"context"

	bridge "github.com/nrmadi02/next-bridge/go"
)

// RequireUser returns the user who sent the request, or an UNAUTHORIZED error.
func RequireUser(ctx context.Context) (User, error) {
	cookie, err := bridge.Request(ctx).Cookie("session")
	if err != nil {
		return User{}, bridge.Unauthorized("You are not logged in")
	}
	user, found, err := FindSession(ctx, cookie.Value)
	if err != nil {
		return User{}, err // the caller gets INTERNAL_SERVER_ERROR
	}
	if !found {
		return User{}, bridge.Unauthorized("You are not logged in")
	}
	return user, nil
}

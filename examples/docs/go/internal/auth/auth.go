// #region user

// Package auth finds out who sent a request.
package auth

import (
	"context"

	bridge "github.com/nrmadi02/next-bridge/go"
)

// RequireUser returns the user who sent the request, or an UNAUTHORIZED error.
var RequireUser = bridge.DefineGuard(requireUser)

func requireUser(ctx context.Context) (User, error) {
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

// #endregion

// #region admin
// RequireAdmin returns the user, and rejects everyone who is not an admin.
var RequireAdmin = bridge.DefineGuard(requireAdmin)

func requireAdmin(ctx context.Context) (User, error) {
	user, err := RequireUser(ctx)
	if err != nil {
		return User{}, err
	}
	if user.Role != "admin" {
		return User{}, bridge.Forbidden("Only an admin can do this")
	}
	return user, nil
}

// #endregion

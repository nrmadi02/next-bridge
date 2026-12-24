// Package auth has guards for the routes in app/api/guards.
package auth

import (
	"context"

	sdk "github.com/nrmadi02/next-bridge/go"
)

type User struct{ Name string }

var RequireUser = sdk.DefineGuard(requireUser)

func requireUser(ctx context.Context) (User, error) { return User{}, nil }

func Check(ctx context.Context) (User, error) { return User{}, nil }

func RequireRole(role string) func(context.Context) (User, error) { return Check }

func Allow[T any](ctx context.Context) (T, error) { panic("stub") }

type Service struct {
	Admin func(context.Context) (User, error)
}

func (*Service) Require(ctx context.Context) (User, error) { return User{}, nil }

var Default = &Service{Admin: Check}

var (
	Private = sdk.Before(RequireUser)
	Alias   = Private

	// These do not keep the guard.
	Changed    = sdk.Before(RequireUser)
	Addressed  = sdk.Before(RequireUser)
	Overridden = sdk.Before(RequireUser)
)

func init() {
	Changed = sdk.MaxBodySize(1)
	disable(&Addressed)
}

func disable(option *sdk.Option) { *option = sdk.MaxBodySize(1) }

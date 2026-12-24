package route

import (
	"context"
	"net/http"

	"example.com/demo/internal/auth"
	bridge "github.com/nrmadi02/next-bridge/go"
)

// Guards that are written wrongly: they find no user, but return no error.

func findUser(context.Context) (*auth.User, error) { return nil, nil }

func isLoggedIn(context.Context) (bool, error) { return false, nil }

func withNil(context.Context, bridge.Empty) (bridge.Empty, error) { return bridge.Empty{}, nil }

func POST(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(withNil, bridge.Before(findUser))(w, r)
}

func withFalse(context.Context, bridge.Empty) (bridge.Empty, error) { return bridge.Empty{}, nil }

func DELETE(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(withFalse, bridge.Before(isLoggedIn))(w, r)
}

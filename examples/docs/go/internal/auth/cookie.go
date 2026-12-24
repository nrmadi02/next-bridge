package auth

import (
	"context"
	"net/http"
	"os"
	"time"

	bridge "github.com/nrmadi02/next-bridge/go"
)

// #region set
// SetSessionCookie sends the ID to the browser. With a negative lifetime, the browser deletes the cookie.
func SetSessionCookie(ctx context.Context, id string, lifetime time.Duration) {
	bridge.Response(ctx).SetCookie(&http.Cookie{
		Name:     "session",
		Value:    id,
		MaxAge:   int(lifetime.Seconds()),
		HttpOnly: true,
		SameSite: http.SameSiteLaxMode,
		Secure:   os.Getenv("NODE_ENV") != "development",
	})
}

// #endregion

// #region keep
// KeepSession does the same as RequireUser, and the session starts its lifetime again.
var KeepSession = bridge.DefineGuard(keepSession)

func keepSession(ctx context.Context) (User, error) {
	user, err := RequireUser(ctx)
	if err != nil {
		return User{}, err
	}
	cookie, err := bridge.Request(ctx).Cookie("session")
	if err != nil {
		return User{}, err
	}
	if err := ExtendSession(ctx, cookie.Value); err != nil {
		return User{}, err
	}
	SetSessionCookie(ctx, cookie.Value, SessionLifetime)
	return user, nil
}

// #endregion

// #region cookies
package tokens

import (
	"context"
	"net/http"
	"os"
	"time"

	"example.com/docs/internal/auth"
	bridge "github.com/nrmadi02/next-bridge/go"
)

// RequireUser returns the user who sent the request, or an UNAUTHORIZED error.
var RequireUser = bridge.DefineGuard(requireUser)

func requireUser(ctx context.Context) (auth.User, error) {
	cookie, err := bridge.Request(ctx).Cookie("access_token")
	if err != nil {
		return auth.User{}, bridge.Unauthorized("You are not logged in")
	}
	user, found, err := FindUser(ctx, cookie.Value)
	if err != nil {
		return auth.User{}, err
	}
	if !found {
		return auth.User{}, bridge.Unauthorized("You are not logged in")
	}
	return user, nil
}

// SetCookies sends the tokens to the browser. A cookie disappears when its token expires.
func SetCookies(ctx context.Context, tokens Tokens) {
	setCookie(ctx, "access_token", tokens.Access, tokens.AccessLifetime)
	setCookie(ctx, "refresh_token", tokens.Refresh, tokens.LoginLifetime)
}

// DeleteCookies removes the tokens from the browser.
func DeleteCookies(ctx context.Context) {
	setCookie(ctx, "access_token", "", -time.Second)
	setCookie(ctx, "refresh_token", "", -time.Second)
}

func setCookie(ctx context.Context, name, value string, lifetime time.Duration) {
	bridge.Response(ctx).SetCookie(&http.Cookie{
		Name:     name,
		Value:    value,
		MaxAge:   int(lifetime.Seconds()),
		HttpOnly: true,
		SameSite: http.SameSiteLaxMode,
		Secure:   os.Getenv("NODE_ENV") != "development",
	})
}

// #endregion

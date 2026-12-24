// #region tokens

// Package tokens creates, renews, and revokes the tokens of a login.
package tokens

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"sync"
	"time"

	"example.com/docs/internal/auth"
)

var (
	accessLifetime = 15 * time.Minute
	loginLifetime  = 30 * 24 * time.Hour // then the user must log in again
	gracePeriod    = 10 * time.Second
)

// Tokens are for the cookies of the user. Do not write them to a log.
type Tokens struct {
	Access, Refresh               string
	AccessLifetime, LoginLifetime time.Duration
}

type login struct {
	user    auth.User
	expires time.Time
}

type accessToken struct {
	login   string
	expires time.Time
}

type refreshToken struct {
	login    string
	replaced time.Time // zero until the token, or another one of the same age, is used
}

type hash = [sha256.Size]byte

// Use a database here. Its tables have the same fields. Only the hash of a token is stored.
var (
	mu            sync.Mutex
	logins        = map[string]login{}
	accessTokens  = map[hash]accessToken{}
	refreshTokens = map[hash]refreshToken{}
)

func hashOf(token string) hash { return sha256.Sum256([]byte(token)) }

// Start begins a new login. Check the password first.
func Start(_ context.Context, user auth.User) (Tokens, error) {
	mu.Lock()
	defer mu.Unlock()
	id := rand.Text()
	logins[id] = login{user, time.Now().Add(loginLifetime)}
	return issue(id), nil
}

// Renew replaces a refresh token. It returns false if the user has to log in again.
// In a database, all of this is one transaction that first locks the row of the login.
func Renew(_ context.Context, refresh string) (Tokens, bool, error) {
	mu.Lock()
	defer mu.Unlock()
	now := time.Now()
	used, known := refreshTokens[hashOf(refresh)]
	current, active := logins[used.login]
	if !known || !active || !now.Before(current.expires) {
		return Tokens{}, false, nil
	}
	if !used.replaced.IsZero() && now.Sub(used.replaced) > gracePeriod {
		// Two callers have this token, and one of them may have stolen it. So the login ends for both.
		delete(logins, used.login)
		return Tokens{}, false, nil
	}
	if used.replaced.IsZero() {
		for key, other := range refreshTokens {
			if other.login == used.login && other.replaced.IsZero() {
				other.replaced = now
				refreshTokens[key] = other
			}
		}
	}
	return issue(used.login), true, nil
}

// End ends the login that a refresh token belongs to. All of its tokens stop working.
func End(_ context.Context, refresh string) error {
	mu.Lock()
	defer mu.Unlock()
	delete(logins, refreshTokens[hashOf(refresh)].login)
	return nil
}

// FindUser returns the user that an access token belongs to.
func FindUser(_ context.Context, access string) (auth.User, bool, error) {
	mu.Lock()
	defer mu.Unlock()
	now := time.Now()
	token, known := accessTokens[hashOf(access)]
	current, active := logins[token.login]
	if !known || !active || !now.Before(token.expires) || !now.Before(current.expires) {
		return auth.User{}, false, nil
	}
	return current.user, true, nil
}

// issue creates new tokens for a login. The caller holds the lock.
func issue(id string) Tokens {
	tokens := Tokens{
		Access:         rand.Text(),
		Refresh:        rand.Text(),
		AccessLifetime: accessLifetime,
		LoginLifetime:  time.Until(logins[id].expires),
	}
	accessTokens[hashOf(tokens.Access)] = accessToken{id, time.Now().Add(accessLifetime)}
	refreshTokens[hashOf(tokens.Refresh)] = refreshToken{login: id}
	return tokens
}

// #endregion

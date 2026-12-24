package auth

import (
	"context"
	"crypto/rand"
	"crypto/subtle"
	"sync"
	"time"
)

// A real app keeps users and sessions in a database. This only works in production: in `next dev`,
// each route.go is a process of its own, with its own variables.

type User struct {
	Name string
	Role string
}

type session struct {
	user    User
	expires time.Time
}

const SessionLifetime = 7 * 24 * time.Hour

var (
	mu       sync.Mutex
	sessions = map[string]session{}
)

// NewSession returns a random ID, which only the browser of the user may know.
func NewSession(_ context.Context, user User) (string, error) {
	mu.Lock()
	defer mu.Unlock()
	id := rand.Text()
	sessions[id] = session{user, time.Now().Add(SessionLifetime)}
	return id, nil
}

func FindSession(_ context.Context, id string) (User, bool, error) {
	mu.Lock()
	defer mu.Unlock()
	found, ok := sessions[id]
	if !ok || time.Now().After(found.expires) {
		return User{}, false, nil
	}
	return found.user, true, nil
}

// ExtendSession does nothing if the session has ended in the meantime.
func ExtendSession(_ context.Context, id string) error {
	mu.Lock()
	defer mu.Unlock()
	if found, ok := sessions[id]; ok {
		found.expires = time.Now().Add(SessionLifetime)
		sessions[id] = found
	}
	return nil
}

func EndSession(_ context.Context, id string) error {
	mu.Lock()
	defer mu.Unlock()
	delete(sessions, id)
	return nil
}

// CheckPassword is only for this example. A real app stores a hash that was made for passwords, such as
// the one of bcrypt.
func CheckPassword(_ context.Context, name, password string) (User, bool, error) {
	roles := map[string]string{"ann": "member", "bob": "member", "eve": "admin"}
	role, known := roles[name]
	if !known || subtle.ConstantTimeCompare([]byte(password), []byte("example-"+name)) != 1 {
		return User{}, false, nil
	}
	return User{Name: name, Role: role}, true, nil
}

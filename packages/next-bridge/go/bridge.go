// Package bridge turns typed Go functions into Next.js Route Handlers.
package bridge

import (
	// Keeps the dependency in go.mod until validate.go uses it.
	_ "github.com/go-playground/validator/v10"
)

// Empty means "no input" as a request type and "204 No Content" as a response type.
type Empty struct{}

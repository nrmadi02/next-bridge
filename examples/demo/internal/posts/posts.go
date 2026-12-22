// Package posts is the Go twin of lib/posts.ts.
package posts

import (
	"net/http"
	"time"

	bridge "github.com/nrmadi02/next-bridge/go"
)

type Status string

const (
	StatusDraft     Status = "draft"
	StatusPublished Status = "published"
)

type Post struct {
	ID        string     `json:"id"`
	Title     string     `json:"title"`
	Status    Status     `json:"status"`
	Tags      []string   `json:"tags"`
	Note      *string    `json:"note"`
	Version   int32      `json:"version"`
	Locked    bool       `json:"locked"`
	CreatedAt time.Time  `json:"createdAt"`
	EditedAt  *time.Time `json:"editedAt,omitempty"`
}

type VersionData struct {
	Current int32 `json:"current"`
}

var (
	ErrLocked          = bridge.DefineError[bridge.Empty]("POST_LOCKED", http.StatusLocked)
	ErrVersionConflict = bridge.DefineError[VersionData]("VERSION_CONFLICT", http.StatusConflict)
)

package blog

import "time"

type Status string

const (
	StatusDraft     Status = "draft"
	StatusPublished Status = "published"
)

// Post looks different in a request and in a response, because of its pointer fields.
type Post struct {
	ID        string            `json:"id"`
	Title     string            `json:"title"`
	Status    Status            `json:"status"`
	Subtitle  *string           `json:"subtitle"`
	Replies   []Post            `json:"replies"`
	Headers   map[string]string `json:"x-headers"`
	CreatedAt time.Time         `json:"createdAt"`
}

type Page[T any] struct {
	Items []T `json:"items"`
	Total int `json:"total"`
}

package route

import (
	"context"
	"net/http"
	"slices"
	"time"

	bridge "github.com/nrmadi02/next-bridge/go"
)

type Item struct {
	ID   string   `json:"id"`
	Tags []string `json:"tags"`
}

var items = []Item{{ID: "1", Tags: []string{"go", "web"}}, {ID: "2", Tags: []string{"web"}}}

// #region list
type ListReq struct {
	Tags  []string `query:"tags,omitempty"`
	Limit *int32   `query:"limit" validate:"omitempty,min=1,max=50"`
}

type ListRes struct {
	Items []Item `json:"items"`
}

func list(ctx context.Context, req ListReq) (ListRes, error) {
	var found []Item
	for _, item := range items {
		if req.Limit != nil && len(found) == int(*req.Limit) {
			break
		}
		if !slices.ContainsFunc(req.Tags, func(tag string) bool { return !slices.Contains(item.Tags, tag) }) {
			found = append(found, item)
		}
	}
	return ListRes{Items: found}, nil
}

func GET(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(list)(w, r)
}

// #endregion

// #region create
type Status string

const (
	StatusDraft     Status = "draft"
	StatusPublished Status = "published"
)

type CreateReq struct {
	Body struct {
		Title  string   `json:"title" validate:"min=3,max=100"`
		Status Status   `json:"status" validate:"oneof=draft published"`
		Tags   []string `json:"tags" validate:"max=5,dive,min=1"`
		Note   *string  `json:"note" validate:"omitempty,max=500"`
	}
}

type Created struct {
	ID        string    `json:"id"`
	Title     string    `json:"title"`
	Status    Status    `json:"status"`
	Note      *string   `json:"note"`
	CreatedAt time.Time `json:"createdAt"`
}

func create(ctx context.Context, req CreateReq) (Created, error) {
	post := Created{
		ID:        "43",
		Title:     req.Body.Title,
		Status:    req.Body.Status,
		Note:      req.Body.Note,
		CreatedAt: time.Now(),
	}

	res := bridge.Response(ctx)
	res.Status(http.StatusCreated)
	res.Header().Set("Location", "/posts/"+post.ID)
	return post, nil
}

func POST(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(create)(w, r)
}

// #endregion

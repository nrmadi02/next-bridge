package route

import (
	"context"
	"net/http"
	"slices"
	"time"

	"example.com/demo/internal/posts"
	bridge "github.com/nrmadi02/next-bridge/go"
)

type ListReq struct {
	Status *posts.Status `query:"status" validate:"omitempty,oneof=draft published"`
	Tags   []string      `query:"tags,omitempty"`
	Limit  *int32        `query:"limit" validate:"omitempty,min=1,max=100"`
}

type Page struct {
	Items []posts.Post `json:"items"`
	Total int32        `json:"total"`
}

// list returns the posts that have the status and all of the tags.
func list(ctx context.Context, req ListReq) (Page, error) {
	all, err := posts.List()
	if err != nil {
		return Page{}, err
	}
	var found []posts.Post
	for _, post := range all {
		if req.Status != nil && post.Status != *req.Status {
			continue
		}
		if slices.ContainsFunc(req.Tags, func(tag string) bool { return !slices.Contains(post.Tags, tag) }) {
			continue
		}
		found = append(found, post)
	}
	page := Page{Items: found, Total: int32(len(found))}
	if req.Limit != nil {
		page.Items = found[:min(len(found), int(*req.Limit))]
	}
	return page, nil
}

func GET(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(list)(w, r)
}

type CreateReq struct {
	Body struct {
		Title  string       `json:"title" validate:"min=3,max=100"`
		Status posts.Status `json:"status" validate:"oneof=draft published"`
		Tags   []string     `json:"tags" validate:"max=5,dive,min=1"`
		Note   *string      `json:"note" validate:"omitempty,max=500"`
	}
}

func create(ctx context.Context, req CreateReq) (posts.Post, error) {
	post := posts.Post{
		ID:        posts.NewID(),
		Title:     req.Body.Title,
		Status:    req.Body.Status,
		Tags:      req.Body.Tags,
		Note:      req.Body.Note,
		Version:   1,
		CreatedAt: time.Now().UTC(),
	}
	if err := posts.Save(post); err != nil {
		return posts.Post{}, err
	}
	bridge.Response(ctx).Status(http.StatusCreated)
	bridge.Response(ctx).Header().Set("X-Post-Id", post.ID)
	return post, nil
}

func POST(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(create)(w, r)
}

package route

import (
	"context"
	"net/http"

	bridge "github.com/nrmadi02/next-bridge/go"
)

type GetReq struct {
	ID    string `path:"id" validate:"max=20"`
	Limit int32  `query:"limit" validate:"min=1,max=100"`
}

type Item struct {
	ID    string `json:"id"`
	Limit int32  `json:"limit"`
}

type PostReq struct {
	ID   string `path:"id" validate:"max=20"`
	Body struct {
		Title string   `json:"title" validate:"min=3,max=100"`
		Email string   `json:"email" validate:"email"`
		Count int32    `json:"count" validate:"min=1,max=1000"`
		Tags  []string `json:"tags" validate:"max=10,dive,min=1,max=20"`
	}
}

type Post struct {
	ID    string   `json:"id"`
	Title string   `json:"title"`
	Email string   `json:"email"`
	Count int32    `json:"count"`
	Tags  []string `json:"tags"`
}

func getById(ctx context.Context, req GetReq) (Item, error) {
	return Item{ID: req.ID, Limit: req.Limit}, nil
}

func create(ctx context.Context, req PostReq) (Post, error) {
	body := req.Body
	return Post{ID: req.ID, Title: body.Title, Email: body.Email, Count: body.Count, Tags: body.Tags}, nil
}

func GET(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(getById)(w, r)
}

func POST(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(create)(w, r)
}

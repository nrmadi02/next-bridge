// #region quick-start
package route

import (
	"context"
	"net/http"

	bridge "github.com/nrmadi02/next-bridge/go"
)

type GetReq struct {
	ID string `path:"id" validate:"max=20"`
}

type Post struct {
	ID    string `json:"id"`
	Title string `json:"title"`
}

func getById(ctx context.Context, req GetReq) (Post, error) {
	return Post{ID: req.ID, Title: "Post " + req.ID}, nil
}

func GET(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(getById)(w, r)
}

// #endregion

// #region errors
type LockedData struct {
	LockedBy string `json:"lockedBy"`
}

var ErrLocked = bridge.DefineError[LockedData]("POST_LOCKED", http.StatusLocked)

type UpdateReq struct {
	ID   string `path:"id"`
	Body struct {
		Title string `json:"title" validate:"min=3,max=100"`
	}
}

func update(ctx context.Context, req UpdateReq) (Post, error) {
	if req.ID == "1" {
		return Post{}, ErrLocked.New(LockedData{LockedBy: "Ann"}, "The post is locked")
	}
	return Post{ID: req.ID, Title: req.Body.Title}, nil
}

func PATCH(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(update, bridge.WithErrors(ErrLocked))(w, r)
}

// #endregion

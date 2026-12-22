package route

import (
	"context"
	"net/http"
	"time"

	"example.com/demo/internal/posts"
	bridge "github.com/nrmadi02/next-bridge/go"
)

type GetReq struct {
	ID string `path:"id" validate:"uuid"`
}

func getById(ctx context.Context, req GetReq) (posts.Post, error) {
	return posts.Get(req.ID)
}

func GET(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(getById)(w, r)
}

type UpdateReq struct {
	ID   string `path:"id" validate:"uuid"`
	Body struct {
		Title   string  `json:"title" validate:"min=3,max=100"`
		Note    *string `json:"note" validate:"omitempty,max=500"`
		Version int32   `json:"version"`
	}
}

// update needs the version that the caller has seen, so nobody overwrites the edit of another user.
func update(ctx context.Context, req UpdateReq) (posts.Post, error) {
	post, err := posts.Get(req.ID)
	if err != nil {
		return posts.Post{}, err
	}
	if post.Locked {
		return posts.Post{}, posts.ErrLocked.New(bridge.Empty{}, "The post is locked")
	}
	if post.Version != req.Body.Version {
		return posts.Post{}, posts.ErrVersionConflict.New(posts.VersionData{Current: post.Version}, "The post has changed")
	}
	now := time.Now().UTC()
	post.Title, post.Note, post.EditedAt = req.Body.Title, req.Body.Note, &now
	post.Version++
	return post, posts.Save(post)
}

func PATCH(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(update, bridge.WithErrors(posts.ErrLocked, posts.ErrVersionConflict))(w, r)
}

func remove(ctx context.Context, req GetReq) (bridge.Empty, error) {
	return bridge.Empty{}, posts.Remove(req.ID)
}

func DELETE(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(remove)(w, r)
}

package route

import (
	"context"
	"net/http"

	bridge "github.com/nrmadi02/next-bridge/go"
)

type UploadReq struct {
	Cover       *bridge.Upload   `form:"cover"`
	Attachments []*bridge.Upload `form:"attachments" validate:"max=5"`
	Preview     *bridge.Upload   `form:"preview,omitempty"`
	Title       string           `form:"title" validate:"min=1"`
	Note        *string          `form:"note"`
}

type Document struct {
	ID    string `json:"id"`
	Files int32  `json:"files"`
}

func upload(ctx context.Context, req UploadReq) (Document, error) {
	return Document{ID: req.Title, Files: int32(1 + len(req.Attachments))}, nil
}

func POST(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(upload, bridge.MaxBodySize(20<<20))(w, r)
}

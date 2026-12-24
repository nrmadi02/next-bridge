package route

import (
	"context"
	"io"
	"net/http"

	"example.com/demo/internal/auth"
	"example.com/demo/internal/files"
	bridge "github.com/nrmadi02/next-bridge/go"
)

type SaveReq struct {
	Body struct {
		Text string `json:"text" validate:"min=1"`
	}
}

type SaveRes struct {
	User string `json:"user"`
	Text string `json:"text"`
}

func save(ctx context.Context, req SaveReq) (SaveRes, error) {
	user, err := auth.RequireUser(ctx)
	if err != nil {
		return SaveRes{}, err
	}
	if req.Body.Text == "conflict" {
		return SaveRes{}, bridge.Conflict("conflict")
	}
	return SaveRes{User: user.Name, Text: req.Body.Text}, nil
}

func POST(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(save, bridge.Before(auth.RequireUser))(w, r)
}

type PlayReq struct {
	Body struct {
		// Chunks is the number of chunks. With 0, the handler fails.
		Chunks int32 `json:"chunks" validate:"max=10"`
	}
}

type Chunk struct {
	User string `json:"user"`
}

func play(ctx context.Context, req PlayReq, emit bridge.Emitter[Chunk]) error {
	user, err := auth.RequireUser(ctx)
	if err != nil {
		return err
	}
	if req.Body.Chunks == 0 {
		return bridge.Conflict("conflict")
	}
	for range req.Body.Chunks {
		if err := emit(Chunk{User: user.Name}); err != nil {
			return err
		}
	}
	return nil
}

func PATCH(w http.ResponseWriter, r *http.Request) {
	bridge.Stream(play, bridge.Before(auth.RequireUser))(w, r)
}

type OpenReq struct {
	// Size is the size of the file. With 0, the handler fails.
	Size int32 `query:"size"`
}

func open(ctx context.Context, req OpenReq) (bridge.FileResult, error) {
	if _, err := auth.RequireUser(ctx); err != nil {
		return bridge.FileResult{}, err
	}
	if req.Size == 0 {
		return bridge.FileResult{}, bridge.Conflict("conflict")
	}
	return bridge.FileResult{Body: files.NewBody(ctx, "", req.Size, func() error { return io.EOF })}, nil
}

func GET(w http.ResponseWriter, r *http.Request) {
	bridge.File(open, bridge.Before(auth.RequireUser))(w, r)
}

type UploadReq struct {
	File *bridge.Upload `form:"file"`
}

type UploadRes struct {
	User string `json:"user"`
	Size int32  `json:"size"`
}

func upload(ctx context.Context, req UploadReq) (UploadRes, error) {
	user, err := auth.RequireUser(ctx)
	if err != nil {
		return UploadRes{}, err
	}
	return UploadRes{User: user.Name, Size: int32(req.File.Size)}, nil
}

func PUT(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(upload, bridge.Before(auth.RequireUser))(w, r)
}

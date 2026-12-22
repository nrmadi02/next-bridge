package route

import (
	"context"
	"net/http"

	"example.com/demo/internal/files"
	bridge "github.com/nrmadi02/next-bridge/go"
)

type SendReq struct {
	// Via is "proxied" if proxy.ts matches the request.
	Via  string         `path:"via"`
	File *bridge.Upload `form:"file"`
}

func send(ctx context.Context, req SendReq) (files.Info, error) {
	return files.Describe(req.File)
}

func POST(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(send, bridge.MaxBodySize(20<<20))(w, r)
}

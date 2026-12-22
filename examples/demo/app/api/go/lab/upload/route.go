package route

import (
	"context"
	"net/http"

	"example.com/demo/internal/files"
	bridge "github.com/nrmadi02/next-bridge/go"
)

type SendReq struct {
	Title  string           `form:"title" validate:"min=1,max=20"`
	Note   *string          `form:"note"`
	Count  int32            `form:"count,omitempty" validate:"omitempty,min=1"`
	Flag   *bool            `form:"flag"`
	Tags   []string         `form:"tags"`
	File   *bridge.Upload   `form:"file"`
	Extra  *bridge.Upload   `form:"extra,omitempty"`
	Photos []*bridge.Upload `form:"photos,omitempty"`
}

type SendRes struct {
	Title  string       `json:"title"`
	Note   *string      `json:"note"`
	Count  int32        `json:"count"`
	Flag   *bool        `json:"flag"`
	Tags   []string     `json:"tags"`
	File   files.Info   `json:"file"`
	Extra  *files.Info  `json:"extra"`
	Photos []files.Info `json:"photos"`
}

func send(ctx context.Context, req SendReq) (SendRes, error) {
	res := SendRes{Title: req.Title, Note: req.Note, Count: req.Count, Flag: req.Flag, Tags: req.Tags}
	var err error
	if res.File, err = files.Describe(req.File); err != nil {
		return SendRes{}, err
	}
	if req.Extra != nil {
		extra, err := files.Describe(req.Extra)
		if err != nil {
			return SendRes{}, err
		}
		res.Extra = &extra
	}
	for _, photo := range req.Photos {
		info, err := files.Describe(photo)
		if err != nil {
			return SendRes{}, err
		}
		res.Photos = append(res.Photos, info)
	}
	return res, nil
}

func POST(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(send)(w, r)
}

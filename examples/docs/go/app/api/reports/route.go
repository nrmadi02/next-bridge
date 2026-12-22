package route

import (
	"context"
	"net/http"

	bridge "github.com/nrmadi02/next-bridge/go"
)

type CreateReq struct {
	Body struct {
		Name string `json:"name"`
	}
}

type Report struct {
	Name string `json:"name"`
}

// #region error
var ErrBusy = bridge.DefineError[bridge.Empty]("REPORTS_BUSY", http.StatusServiceUnavailable)

func create(ctx context.Context, req CreateReq) (Report, error) {
	if req.Body.Name == "busy" {
		return Report{}, ErrBusy.New(bridge.Empty{}, "Try again later")
	}
	return Report{Name: req.Body.Name}, nil
}

// #endregion

// #region options
func POST(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(create,
		bridge.WithErrors(ErrBusy),
		bridge.MaxBodySize(64*1024),
		bridge.TrustedOrigins("https://admin.example.com"),
	)(w, r)
}

// #endregion

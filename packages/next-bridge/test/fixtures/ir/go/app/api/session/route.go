package route

import (
	"context"
	"net/http"

	bridge "github.com/nrmadi02/next-bridge/go"
)

func signOut(ctx context.Context, req bridge.Empty) (bridge.Empty, error) {
	return bridge.Empty{}, nil
}

func DELETE(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(signOut)(w, r)
}

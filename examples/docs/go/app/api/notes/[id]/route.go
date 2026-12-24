package route

import (
	"context"
	"net/http"

	"example.com/docs/internal/auth"
	"example.com/docs/internal/notes"
	bridge "github.com/nrmadi02/next-bridge/go"
)

// #region remove
type RemoveReq struct {
	ID string `path:"id" validate:"max=64"`
}

func remove(ctx context.Context, req RemoveReq) (bridge.Empty, error) {
	user, err := auth.RequireUser(ctx)
	if err != nil {
		return bridge.Empty{}, err
	}
	note, found := notes.Find(req.ID)
	if !found {
		return bridge.Empty{}, bridge.NotFound("There is no such note")
	}
	if note.Owner != user.Name && user.Role != "admin" {
		return bridge.Empty{}, bridge.Forbidden("This is not your note")
	}
	notes.Delete(note.ID)
	return bridge.Empty{}, nil
}

func DELETE(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(remove, bridge.Before(auth.RequireUser))(w, r)
}

// #endregion

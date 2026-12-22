package shop

import (
	"net/http"

	bridge "github.com/nrmadi02/next-bridge/go"
)

type StockErrData struct {
	Available int32 `json:"available"`
}

var ErrInsufficientStock = bridge.DefineError[StockErrData]("INSUFFICIENT_STOCK", http.StatusConflict)

var ErrLocked = bridge.DefineError[bridge.Empty]("LOCKED", http.StatusLocked)

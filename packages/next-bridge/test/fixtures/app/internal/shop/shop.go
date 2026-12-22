package shop

import (
	"net/http"

	bridge "github.com/nrmadi02/next-bridge/go"
)

// Post has the same name as blog.Post.
type Post struct {
	SKU string `json:"sku"`
}

type StockData struct {
	Available int32 `json:"available"`
}

type BackorderData struct {
	Days int32 `json:"days"`
}

var (
	ErrLocked    = bridge.DefineError[bridge.Empty]("LOCKED", http.StatusLocked)
	ErrStock     = bridge.DefineError[StockData]("NO_STOCK", http.StatusConflict)
	ErrBackorder = bridge.DefineError[BackorderData]("NO_STOCK", http.StatusConflict)
)

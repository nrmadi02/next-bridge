package route

import (
	"context"
	"net/http"

	"example.com/app/internal/shop"
	bridge "github.com/nrmadi02/next-bridge/go"
)

type ReserveReq struct {
	SKU  string `path:"sku"`
	Body struct {
		Quantity int32 `json:"quantity" validate:"min=1"`
	}
}

type Stock struct {
	SKU       string `json:"sku"`
	Available int32  `json:"available"`
}

func reserve(ctx context.Context, req ReserveReq) (Stock, error) {
	return Stock{}, shop.ErrInsufficientStock.New(shop.StockErrData{Available: 2}, "Not enough stock")
}

func PATCH(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(reserve, bridge.WithErrors(shop.ErrInsufficientStock, shop.ErrLocked))(w, r)
}

package route

import (
	"context"
	"net/http"
	"time"

	bridge "github.com/nrmadi02/next-bridge/go"
)

type Item struct {
	SKU      string `json:"sku" validate:"min=1"`
	Quantity int32  `json:"quantity" validate:"min=1,max=99"`
}

type Address struct {
	Line    string `json:"line" validate:"min=1"`
	Country string `json:"country" validate:"oneof=ID SG"`
	Geo     *struct {
		Lat float64 `json:"lat" validate:"min=-90,max=90"`
		Lng float64 `json:"lng" validate:"min=-180,max=180"`
	} `json:"geo"`
}

type CreateReq struct {
	Body struct {
		Items    []Item            `json:"items" validate:"min=1,dive"`
		Shipping Address           `json:"shipping"`
		Coupon   *string           `json:"coupon" validate:"omitempty,len=8"`
		Note     string            `json:"note,omitempty" validate:"omitempty,max=500"`
		Labels   map[string]string `json:"labels,omitempty"`
	}
}

type Order struct {
	ID        string     `json:"id"`
	Items     []Item     `json:"items"`
	Shipping  Address    `json:"shipping"`
	Note      string     `json:"note,omitempty"`
	ShippedAt *time.Time `json:"shippedAt"`
}

func create(ctx context.Context, req CreateReq) (Order, error) {
	return Order{Items: req.Body.Items}, nil
}

func POST(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(create)(w, r)
}

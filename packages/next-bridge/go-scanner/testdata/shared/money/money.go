// Package money is in a local module outside the app, as in a monorepo.
package money

type Price struct {
	Amount   int64  `json:"amount"` // want int64-precision
	Currency string `json:"currency"`
}

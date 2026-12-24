// Package money is in a local module outside the app, as in a monorepo.
package money

type Price struct {
	Amount int64 `json:"amount"` // want int64-precision
	// Currency is an ISO 4217 code.
	Currency string `json:"currency"`
}

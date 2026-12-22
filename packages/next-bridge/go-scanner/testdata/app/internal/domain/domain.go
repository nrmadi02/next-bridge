package domain

import (
	"net/http"

	"example.com/app/internal/codes"
	"example.com/shared/money"
	sdk "github.com/nrmadi02/next-bridge/go"
)

type Level string

const (
	LevelLow Level = "low"
	// Export data does not contain this constant.
	levelHidden Level = "hidden"
	LevelHigh   Level = "high"
	LevelAlias        = LevelHigh
)

type Product struct {
	Name  string      `json:"name"`
	Price money.Price `json:"price"`
	Level Level       `json:"level"` // want enum-without-oneof
}

type LimitData struct {
	Limit int32 `json:"limit"`
}

const prefix = "PRODUCT_"

var (
	ErrLimit = sdk.DefineError[LimitData](prefix+"LIMIT", http.StatusConflict)
	ErrGone  = (sdk.DefineError[sdk.Empty](codes.Gone, 400+10))
	ErrAlias = ErrLimit

	ErrDynamic = sdk.DefineError[sdk.Empty](codes.Dynamic(), 409)
	ErrLate    sdk.ErrorDef[sdk.Empty]
	ErrStatus  = sdk.DefineError[sdk.Empty]("STATUS", 200)
)

func init() { ErrLate = sdk.DefineError[sdk.Empty]("LATE", 409) }

var Common = sdk.WithErrors(ErrLimit, ErrGone)

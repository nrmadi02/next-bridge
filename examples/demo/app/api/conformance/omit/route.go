package route

import (
	"context"
	"net/http"
	"time"

	bridge "github.com/nrmadi02/next-bridge/go"
)

type Small struct {
	Text string  `json:"text" validate:"max=2"`
	Size float64 `json:"size" validate:"min=2"`
}

type Timed struct {
	At   time.Time `json:"at"`
	Text string    `json:"text" validate:"min=2"`
}

type Deep struct {
	Timed Timed  `json:"timed"`
	Text  string `json:"text" validate:"min=2"`
}

type Rounded struct {
	Size float32 `json:"size"`
	Text string  `json:"text" validate:"min=2"`
}

type Listed struct {
	List []string `json:"list"`
	Flag bool     `json:"flag"`
	Text string   `json:"text" validate:"min=2"`
}

// Req has "omitempty" on every kind of type.
type Req struct {
	Body struct {
		String   string           `json:"string" validate:"omitempty,min=2"`
		Int      int32            `json:"int" validate:"omitempty,min=2"`
		Uint     uint             `json:"uint" validate:"omitempty,min=2"`
		Float    float64          `json:"float" validate:"omitempty,min=2"`
		Bool     bool             `json:"bool" validate:"omitempty"`
		List     []string         `json:"list" validate:"omitempty,min=2"`
		Map      map[string]int32 `json:"map" validate:"omitempty,min=2"`
		StringP  *string          `json:"stringP" validate:"omitempty,min=2"`
		IntP     *int32           `json:"intP" validate:"omitempty,min=2"`
		FloatP   *float64         `json:"floatP" validate:"omitempty,min=2"`
		ListP    *[]string        `json:"listP" validate:"omitempty,min=2"`
		MapP     *map[string]bool `json:"mapP" validate:"omitempty,min=2"`
		Struct   Small            `json:"struct" validate:"omitempty"`
		StructP  *Small           `json:"structP" validate:"omitempty"`
		Listed   Listed           `json:"listed" validate:"omitempty"`
		Dive     []Small          `json:"dive" validate:"omitempty,dive,omitempty"`
		DiveP    []*Small         `json:"diveP" validate:"omitempty,dive,omitempty"`
		OrList   []string         `json:"orList" validate:"omitempty,len=0|min=2"`
		Optional string           `json:"optional,omitempty" validate:"omitempty,uuid"`
		// The browser cannot tell whether these are zero in Go, so only the server checks the rules behind.
		Array    [2]int32  `json:"array" validate:"omitempty,dive,min=2"`
		Timed    Timed     `json:"timed" validate:"omitempty"`
		Deep     Deep      `json:"deep" validate:"omitempty"`
		Rounded  Rounded   `json:"rounded" validate:"omitempty"`
		Time     time.Time `json:"time" validate:"omitempty,gt"`
		Bytes    []byte    `json:"bytes" validate:"omitempty,min=2"`
		Any      any       `json:"any" validate:"omitempty"`
		TimedP   *Timed    `json:"timedP" validate:"omitempty"`
		TimeList []Timed   `json:"timeList" validate:"omitempty,dive"`
	}
}

func check(context.Context, Req) (bridge.Empty, error) { return bridge.Empty{}, nil }

func POST(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(check)(w, r)
}

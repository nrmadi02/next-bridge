package route

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/netip"
	"strings"
	"time"

	bridge "github.com/nrmadi02/next-bridge/go"
)

type Level struct{ value int }

func (l *Level) UnmarshalText(text []byte) error {
	switch string(text) {
	case "low", "high":
		l.value = len(text)
		return nil
	}
	return errors.New("not a level")
}

type Inner struct {
	At   time.Time `json:"at"`
	Text string    `json:"text" validate:"min=2"`
}

type Req struct {
	Body struct {
		Time      time.Time        `json:"time"`
		TimeP     *time.Time       `json:"timeP" validate:"omitempty,lt"`
		Times     []time.Time      `json:"times" validate:"max=2"`
		Bytes     []byte           `json:"bytes" validate:"max=4"`
		BytesList [][]byte         `json:"bytesList" validate:"max=2,dive,min=1"`
		Level     Level            `json:"level"`
		Levels    map[string]Level `json:"levels" validate:"max=2"`
		Addr      netip.Addr       `json:"addr"`
		Number    json.Number      `json:"number" validate:"max=4"`
		Numbers   []json.Number    `json:"numbers" validate:"max=2"`
		Any       any              `json:"any"`
		AnyRule   any              `json:"anyRule" validate:"required"`
		AnyList   []any            `json:"anyList" validate:"max=2"`
		Raw       json.RawMessage  `json:"raw"`
		Empty     bridge.Empty     `json:"empty"`
		Inner     Inner            `json:"inner"`
		Text      string           `json:"text" validate:"max=8"`
	}
}

func (r Req) Validate() error {
	if strings.HasPrefix(r.Body.Text, "!") {
		return errors.New("the text must not start with an exclamation mark")
	}
	return nil
}

func check(context.Context, Req) (bridge.Empty, error) { return bridge.Empty{}, nil }

func POST(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(check)(w, r)
}

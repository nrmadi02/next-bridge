// Package route has one field for each case, and sends back what it gets.
package route

import (
	"context"
	"encoding/json"
	"net/http"
	"net/netip"
	"time"

	bridge "github.com/nrmadi02/next-bridge/go"
)

type Level string

const (
	LevelLow  Level = "low"
	LevelHigh Level = "high"
)

type Name struct {
	Name string `json:"name" validate:"min=3"`
}

// These have the same field, so that each of them can be used in one way only.
type (
	Dived    struct{ Name }
	Undived  struct{ Name }
	Skipped  struct{ Name }
	Required struct{ Name }
	Deep     struct{ Name }
	Nested   struct {
		Inner Undived `json:"inner"`
	}
	Tree struct {
		Name     string  `json:"name" validate:"max=3"`
		Children []Tree  `json:"children" validate:"dive"`
		Parent   *Tree   `json:"parent"`
		Next     []*Tree `json:"next,omitempty" validate:"omitempty,max=1,dive,required"`
	}
	Names  []string
	Age    int32
	People []Dived
	Extra  struct {
		Extra string `json:"extra" validate:"min=3"`
	}
	Tagged struct {
		Tagged string `json:"tagged" validate:"min=3"`
	}
)

type Types struct {
	// Kinds
	String   string            `json:"string"`
	Bool     bool              `json:"bool"`
	Int      int               `json:"int"`
	Int8     int8              `json:"int8"`
	Int16    int16             `json:"int16"`
	Int32    int32             `json:"int32"`
	Int64    int64             `json:"int64"`
	Uint     uint              `json:"uint"`
	Uint8    uint8             `json:"uint8"`
	Uint16   uint16            `json:"uint16"`
	Uint32   uint32            `json:"uint32"`
	Uint64   uint64            `json:"uint64"`
	Float32  float32           `json:"float32"`
	Float64  float64           `json:"float64"`
	Number   json.Number       `json:"number"`
	Time     time.Time         `json:"time"`
	Bytes    []byte            `json:"bytes"`
	Text     netip.Addr        `json:"text"`
	Any      any               `json:"any"`
	Raw      json.RawMessage   `json:"raw"`
	Level    Level             `json:"level"`
	Slice    []string          `json:"slice"`
	Array    [2]int8           `json:"array"`
	Map      map[string]int8   `json:"map"`
	Pointers []*string         `json:"pointers"`
	Nothing  bridge.Empty      `json:"nothing"`
	Anon     struct{ A []int } `json:"anon"`
	Tree     Tree              `json:"tree"`

	// Presence
	Pointer        *string    `json:"pointer"`
	PointerPointer **string   `json:"pointerPointer"`
	PointerEmpty   *string    `json:"pointerEmpty,omitempty"`
	PointerLevel   *Level     `json:"pointerLevel"`
	StringEmpty    string     `json:"stringEmpty,omitempty"`
	SliceEmpty     []string   `json:"sliceEmpty,omitempty"`
	TimeEmpty      time.Time  `json:"timeEmpty,omitempty"`
	TimeZero       time.Time  `json:"timeZero,omitzero"`
	PointerTime    *time.Time `json:"pointerTime"`

	// Quoted
	QuotedInt     int64   `json:"quotedInt,string" validate:"min=10,max=20"`
	QuotedMinus   int64   `json:"quotedMinus,string" validate:"min=-3"`
	QuotedString  string  `json:"quotedString,string" validate:"min=1"`
	QuotedPointer *bool   `json:"quotedPointer,string"`
	QuotedOneof   string  `json:"quotedOneof,string" validate:"oneof=a b"`
	QuotedFloat   float64 `json:"quotedFloat,omitempty,string"`

	// Rules of strings
	Min          string  `json:"min" validate:"min=3"`
	Max          string  `json:"max" validate:"max=3"`
	Len          string  `json:"len" validate:"len=3"`
	Gt           string  `json:"gt" validate:"gt=2"`
	Gte          string  `json:"gte" validate:"gte=2"`
	Lt           string  `json:"lt" validate:"lt=3"`
	Lte          string  `json:"lte" validate:"lte=3"`
	Tightest     string  `json:"tightest" validate:"required,min=1,min=2,max=9,max=3"`
	Oneof        string  `json:"oneof" validate:"oneof=a 'b c' abc"`
	UUID         string  `json:"uuid" validate:"uuid"`
	Email        string  `json:"email" validate:"email"`
	Alternatives string  `json:"alternatives" validate:"len=0|min=3"`
	Unknown      string  `json:"unknown" validate:"alpha,min=2"`
	Skip         string  `json:"skip" validate:"omitempty,min=3"`
	SkipOneof    string  `json:"skipOneof" validate:"omitempty,oneof=a b"`
	SkipPointer  *string `json:"skipPointer" validate:"omitempty,min=3"`
	SkipEnum     *string `json:"skipEnum" validate:"omitempty,oneof=a b"`
	SkipUUID     string  `json:"skipUuid" validate:"omitempty,uuid"`
	SkipZero     string  `json:"skipZero" validate:"omitzero,min=3"`
	NamedOneof   Level   `json:"namedOneof" validate:"oneof=low"`

	// Rules of numbers
	IntMin     int32       `json:"intMin" validate:"min=3"`
	IntLen     int         `json:"intLen" validate:"len=3"`
	IntBetween uint8       `json:"intBetween" validate:"gt=1,lt=5"`
	IntOneof   int         `json:"intOneof" validate:"oneof=1 2 03 -1"`
	IntLarge   int64       `json:"intLarge" validate:"min=9007199254740993"`
	IntSafe    int64       `json:"intSafe" validate:"max=9007199254740991"`
	IntSkip    int         `json:"intSkip" validate:"omitempty,min=3"`
	IntPointer *int32      `json:"intPointer" validate:"omitempty,min=3"`
	NamedAge   Age         `json:"namedAge" validate:"min=3"`
	FloatGt    float64     `json:"floatGt" validate:"gt=1.5,lt=5"`
	FloatLen   float64     `json:"floatLen" validate:"len=1.5"`
	Float32Max float32     `json:"float32Max" validate:"max=0.1"`
	NumberMin  json.Number `json:"numberMin" validate:"min=2"`

	// Rules of lists and maps
	List         []string          `json:"list" validate:"min=1,max=2"`
	ListDive     []string          `json:"listDive" validate:"max=2,dive,min=3"`
	ListNoDive   []Undived         `json:"listNoDive"`
	ListStructs  []Dived           `json:"listStructs" validate:"omitempty,min=1,dive"`
	ListPointers []*Dived          `json:"listPointers" validate:"dive,omitempty"`
	ListNested   [][]string        `json:"listNested" validate:"dive,min=1,dive,min=3"`
	ListSkip     []string          `json:"listSkip" validate:"dive,omitempty,min=3"`
	ListOneof    []string          `json:"listOneof" validate:"unique,dive,oneof=a b"`
	ListPointer  *[]string         `json:"listPointer" validate:"omitempty,min=1"`
	NamedList    Names             `json:"namedList" validate:"min=1,dive,min=3"`
	NamedPlain   Names             `json:"namedPlain"`
	NamedStructs People            `json:"namedStructs" validate:"dive"`
	Fixed        [2]string         `json:"fixed" validate:"dive,min=3"`
	FixedSkip    [2]string         `json:"fixedSkip" validate:"omitempty,dive,min=3"`
	MapRules     map[string]string `json:"mapRules" validate:"min=1,max=1,dive,min=3"`
	MapKeys      map[string]string `json:"mapKeys" validate:"dive,keys,min=2,endkeys,min=3"`
	MapStructs   map[string]Dived  `json:"mapStructs" validate:"dive,keys,min=1,endkeys"`
	MapDeep      map[string]**Deep `json:"mapDeep" validate:"dive,keys,min=1,endkeys"`

	// Rules inside structs
	Struct         Dived    `json:"struct"`
	StructPointer  *Dived   `json:"structPointer"`
	StructRequired Required `json:"structRequired" validate:"required"`
	StructSkip     Skipped  `json:"structSkip" validate:"omitempty"`
	StructOnly     Skipped  `json:"structOnly" validate:"structonly"`
	StructIgnored  Skipped  `json:"structIgnored" validate:"-"`
	StructNested   Nested   `json:"structNested" validate:"nostructlevel"`
	*Extra
	Tagged `validate:"omitempty"`
}

type CheckReq struct {
	Body Types
}

func echo(ctx context.Context, req CheckReq) (Types, error) { return req.Body, nil }

func POST(w http.ResponseWriter, r *http.Request) { bridge.Handle(echo)(w, r) }

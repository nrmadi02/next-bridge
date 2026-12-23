package route

import (
	"context"
	"encoding/json"
	"math/big"
	"net/http"
	"net/netip"
	"time"

	"example.com/app/internal/domain"
	b "github.com/nrmadi02/next-bridge/go"
)

type InnerPtr *Inner

type Inner struct {
	Value string `json:"value"`
}

type hidden struct {
	Promoted string `json:"promoted"`
	Shadowed string `json:"shadowed"`
}

type Extra struct {
	Hint     string `json:"hint"`
	Shadowed int32  `json:"shadowed"`
	*Deep
}

type Deep struct {
	Hint int32    `json:"hint"` // hidden by Extra.Hint
	Deep []string `json:"deep"`
}

type Named struct {
	X bool `json:"x"`
}

type Tree struct {
	Children []Tree           `json:"children"`
	Parent   *Tree            `json:"parent"`
	ByName   map[string]*Tree `json:"byName"`
}

type Pair[K ~string, V any] struct {
	Key   K   `json:"key"`
	Value V   `json:"value"`
	List  []V `json:"list"`
}

type List []List

type (
	UserID string
	Tags   []string
	Hash   []byte
	Octet  byte
	Text   struct{ s string }
	Alias  = Inner
	Color  string
)

const Red, Blue Color = "red", "dark blue"

func (Text) MarshalText() (text []byte, err error) { panic("stub") }

func (*Text) UnmarshalText(text []byte) error { panic("stub") }

type PointerJSON struct{}

func (*PointerJSON) UnmarshalJSON([]byte) error { panic("stub") }

// NotJSON has the name of a JSON method, but not its signature.
type NotJSON struct {
	A string `json:"a"`
}

func (NotJSON) MarshalJSON() string { panic("stub") }

type Table struct {
	hidden
	*Extra
	Named `json:"named"`

	Str     string  `json:"str"`
	Bool    bool    `json:"bool"`
	Int8    int8    `json:"int8"`
	Byte    byte    `json:"byte"`
	Uint32  uint32  `json:"uint32"`
	Rune    rune    `json:"rune"`
	Float32 float32 `json:"float32"`

	Int          int           `json:"int"`
	Uint         uint          `json:"uint"`
	Int64        int64         `json:"int64"`  // want int64-precision
	Uint64       *uint64       `json:"uint64"` // want int64-precision
	Int64s       []int64       `json:"int64s"` // want int64-precision
	Int64String  int64         `json:"int64String,string"`
	Uint64String *uint64       `json:"uint64String,string"`
	SliceIgnored []string      `json:"sliceIgnored,string"`
	Duration     time.Duration `json:"duration"` // want int64-precision

	Time   time.Time `json:"time"`
	Bytes  []byte    `json:"bytes"`
	Hash   Hash      `json:"hash"`
	Octets []Octet   `json:"octets"`
	Array  [4]byte   `json:"array"`

	Slice  []string          `json:"slice"`
	Matrix [][]int32         `json:"matrix"`
	Ptrs   []*Inner          `json:"ptrs"`
	Map    map[string]Inner  `json:"map"`
	MapKey map[UserID]*int32 `json:"mapKey"`
	UserID UserID            `json:"userId"`
	Tags   Tags              `json:"tags"`

	Ptr         *string           `json:"ptr"`
	PtrPtr      **string          `json:"ptrPtr"`
	PtrEmpty    *string           `json:"ptrEmpty,omitempty"`
	PtrZero     *Inner            `json:"ptrZero,omitzero"`
	StrEmpty    string            `json:"strEmpty,omitempty"`
	SliceEmpty  []string          `json:"sliceEmpty,omitempty"`
	MapEmpty    map[string]string `json:"mapEmpty,omitempty"`
	StructEmpty Inner             `json:"structEmpty,omitempty"`
	TimeEmpty   time.Time         `json:"timeEmpty,omitempty"`
	TextEmpty   netip.Addr        `json:"textEmpty,omitempty"`
	StructZero  Inner             `json:"structZero,omitzero"`
	TimeZero    time.Time         `json:"timeZero,omitzero"`
	StrZero     string            `json:"strZero,omitzero"`

	Any     any             `json:"any"`
	Raw     json.RawMessage `json:"raw"`
	Number  json.Number     `json:"number"`
	Text    Text            `json:"text"`
	Addrs   []netip.Addr    `json:"addrs"`
	Custom  PointerJSON     `json:"custom"` // want custom-json-marshaler
	Big     []*big.Int      `json:"big"`    // want custom-json-marshaler
	NotJSON NotJSON         `json:"notJson"`

	Oneof       string            `json:"oneof" validate:"oneof=a 'b c'"`
	OneofPtr    *string           `json:"oneofPtr" validate:"omitempty,oneof=a b"`
	OneofDive   [][]string        `json:"oneofDive" validate:"dive,max=3,dive,oneof=a b"`
	OneofMap    map[string]string `json:"oneofMap" validate:"dive,keys,oneof=k,endkeys,oneof=v"`
	OneofTags   Tags              `json:"oneofTags" validate:"dive,oneof=a b"`
	OneofInt    int32             `json:"oneofInt" validate:"oneof=1 2"`
	OneofOr     string            `json:"oneofOr" validate:"oneof=a b|len=0"`
	OneofNoDive []string          `json:"oneofNoDive" validate:"oneof=a b"`
	Color       Color             `json:"color"`  // want enum-without-oneof
	Colors      []*Color          `json:"colors"` // want enum-without-oneof
	ColorOneof  Color             `json:"colorOneof" validate:"oneof=red"`
	Level       domain.Level      `json:"level"` // want enum-without-oneof

	Tree      Tree                           `json:"tree"`
	List      List                           `json:"list"`
	Pair      Pair[UserID, []Inner]          `json:"pair"`
	PairAlias Pair[UserID, []Alias]          `json:"pairAlias"`
	PairColor Pair[Color, map[string]*Color] `json:"pairColor"`
	Product   domain.Product                 `json:"product"`
	Anonymous struct {
		A *struct {
			B string `json:"b"`
		} `json:"a"`
	} `json:"anonymous"`
	Nothing b.Empty `json:"nothing"`

	NoTag   string
	NoName  string `json:",omitempty"`
	BadName string `json:"bad'name"`
	Dash    string `json:"-,"`

	NamedPtr InnerPtr `json:"namedPtr"`

	Ignored func() `json:"-"`
	private func()
}

type EchoReq struct {
	Body Table
}

func echo(ctx context.Context, req EchoReq) (Table, error) { return req.Body, nil }

func POST(w http.ResponseWriter, r *http.Request) { b.Handle(echo)(w, r) }

func ptr(ctx context.Context, req b.Empty) (*Inner, error) { return nil, nil }

func GET(w http.ResponseWriter, r *http.Request) { b.Handle(ptr)(w, r) }

func scalar(ctx context.Context, req struct{ Body []Color }) (int64, error) { return 0, nil } // want enum-without-oneof int64-precision

func PUT(w http.ResponseWriter, r *http.Request) { b.Handle(scalar)(w, r) }

type Unsupported struct {
	Chan    chan int             `json:"chan"`    // want unsupported-type
	Func    []func()             `json:"func"`    // want unsupported-type
	Complex complex128           `json:"complex"` // want unsupported-type
	Uintptr uintptr              `json:"uintptr"` // want unsupported-type
	Keys    map[int]string       `json:"keys"`    // want unsupported-type
	Error   error                `json:"error"`   // want unsupported-type
	Items   map[string]chan bool `json:"items"`   // want unsupported-type
}

func unsupported(ctx context.Context, req b.Empty) (Unsupported, error) { return Unsupported{}, nil }

func DELETE(w http.ResponseWriter, r *http.Request) { b.Handle(unsupported)(w, r) }

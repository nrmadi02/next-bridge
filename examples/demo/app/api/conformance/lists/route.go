package route

import (
	"context"
	"net/http"

	bridge "github.com/nrmadi02/next-bridge/go"
)

type Item struct {
	Name string  `json:"name" validate:"min=2"`
	Size *uint8  `json:"size" validate:"omitempty,max=9"`
	Tags []int32 `json:"tags,omitempty" validate:"omitempty,min=1,dive,gt=0"`
}

type Names []string

type Req struct {
	Body struct {
		Grid     [][]int32                     `json:"grid" validate:"max=2,dive,min=1,dive,max=9"`
		Cube     [][][]string                  `json:"cube" validate:"dive,dive,max=2,dive,omitempty,len=2"`
		Maps     map[string]map[string]float64 `json:"maps" validate:"max=2,dive,max=2,dive,lt=0.5"`
		Mixed    []map[string][]*uint8         `json:"mixed" validate:"dive,dive,max=2,dive,omitempty,oneof=1 200"`
		Items    []Item                        `json:"items" validate:"max=3,dive"`
		Pointers []*Item                       `json:"pointers" validate:"dive"`
		ByName   map[string]Item               `json:"byName" validate:"dive"`
		ByPart   map[string][]Item             `json:"byPart" validate:"dive,max=2,dive"`
		Pairs    [][2]int32                    `json:"pairs" validate:"dive,dive,min=1"`
		Pair     [2]string                     `json:"pair" validate:"dive,min=1"`
		Names    Names                         `json:"names" validate:"omitempty,min=2,dive,len=1"`
		NilList  []string                      `json:"nilList,omitempty" validate:"max=2,omitnil,min=1"`
		NilMap   map[string]string             `json:"nilMap,omitempty" validate:"max=2,omitempty,min=1"`
		Optional []*string                     `json:"optional" validate:"dive,omitempty,min=2"`
		Pointer  *[]string                     `json:"pointer" validate:"omitempty,min=1,dive,min=1"`
		// The rules in the items do not run without "dive".
		NoDive  []Item          `json:"noDive" validate:"max=3"`
		NoRules map[string]Item `json:"noRules"`
		// Only the server checks these rules, or some of them.
		Keys     map[string]string `json:"keys" validate:"max=3,dive,keys,max=3,endkeys,min=1"`
		OnlyKeys map[string]string `json:"onlyKeys" validate:"dive,keys,min=2,endkeys"`
		// Without rules behind the keys, Go only follows one pointer to a struct.
		KeysOnePtr  map[string]*Item  `json:"keysOnePtr" validate:"dive,keys,max=3,endkeys"`
		KeysTwoPtrs map[string]**Item `json:"keysTwoPtrs" validate:"dive,keys,max=3,endkeys"`
		NilFails    []*string         `json:"nilFails" validate:"dive,min=2"`
		OmitArray   [2]int32          `json:"omitArray" validate:"omitempty,dive,min=1"`
		Omitzero    []string          `json:"omitzero" validate:"omitzero,min=2"`
		Unique      []string          `json:"unique" validate:"max=3,unique"`
		// The rule that the browser does not know is about the list, and the others about its items.
		UniqueDive []string `json:"uniqueDive" validate:"unique,dive,min=2"`
	}
}

func check(context.Context, Req) (bridge.Empty, error) { return bridge.Empty{}, nil }

func POST(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(check)(w, r)
}

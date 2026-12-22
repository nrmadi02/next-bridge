package billing

type Entry struct {
	Cents int32 `json:"cents"`
}

// Amount has custom JSON methods, so its wire format is unknown to codegen.
type Amount struct{ cents int32 }

func (a Amount) MarshalJSON() ([]byte, error) { panic("fixture") }

func (a *Amount) UnmarshalJSON(b []byte) error { panic("fixture") }

package route

// Range and Kind are used by route.go, which is in a folder that go list cannot name.
type Range struct {
	From string `query:"from"`
}

type Kind string

const KindA Kind = "a"

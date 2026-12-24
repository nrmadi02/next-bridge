package tokens

import (
	"os"
	"time"
)

// The tests in the browser cannot wait for 15 minutes.
func init() {
	for name, lifetime := range map[string]*time.Duration{"DOCS_ACCESS_SECONDS": &accessLifetime, "DOCS_GRACE_SECONDS": &gracePeriod} {
		if short, err := time.ParseDuration(os.Getenv(name) + "s"); err == nil {
			*lifetime = short
		}
	}
}

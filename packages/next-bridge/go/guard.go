package bridge

import (
	"fmt"
	"net/http"
	"strings"
)

var defaultOrigins = http.NewCrossOriginProtection()

const (
	defaultJSONSize = 1 << 20
	defaultFormSize = 10 << 20
)

// MaxBodySize sets the largest accepted body in bytes. The default is 1 MB (1 << 20) for JSON and
// 10 MB (10 << 20) for forms. The size of a form is that of all its fields and files together.
//
// If proxy.ts matches the route, Next.js cuts off larger bodies before they arrive here. That limit
// is the setting experimental.proxyClientMaxBodySize, which is 10 MB by default.
func MaxBodySize(bytes int64) Option {
	return optionFunc(func(c *config) {
		if bytes <= 0 {
			panic(fmt.Sprintf("bridge: MaxBodySize must be positive, not %d", bytes))
		}
		c.maxBodySize = bytes
	})
}

// TrustedOrigins allows POST, PUT, PATCH, and DELETE requests from other origins, such as
// "https://admin.example.com". It does not set CORS headers.
func TrustedOrigins(origins ...string) Option {
	return optionFunc(func(c *config) {
		if c.origins == defaultOrigins {
			c.origins = http.NewCrossOriginProtection()
		}
		for _, origin := range origins {
			if err := c.origins.AddTrustedOrigin(origin); err != nil {
				panic("bridge: TrustedOrigins: " + err.Error())
			}
		}
	})
}

func checkOrigin(c *config, r *http.Request) error {
	if c.origins.Check(r) != nil {
		return newError("CROSS_ORIGIN_REQUEST", http.StatusForbidden, "Requests from this origin are not allowed")
	}
	return nil
}

func checkContentType(r *http.Request, want string) error {
	mediaType, _, _ := strings.Cut(r.Header.Get("Content-Type"), ";")
	if !strings.EqualFold(strings.TrimSpace(mediaType), want) {
		return newError("UNSUPPORTED_MEDIA_TYPE", http.StatusUnsupportedMediaType, "The content type must be "+want)
	}
	return nil
}

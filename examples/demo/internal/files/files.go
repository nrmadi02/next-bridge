// Package files makes and describes files for the lab. Its twin is lib/files.ts.
package files

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io"
	"time"

	bridge "github.com/nrmadi02/next-bridge/go"
)

// Info describes an uploaded file.
type Info struct {
	Filename    string `json:"filename"`
	ContentType string `json:"contentType"`
	Size        int32  `json:"size"`
	SHA256      string `json:"sha256"`
}

// Describe reads the file twice, because an upload can be opened more than once.
func Describe(upload *bridge.Upload) (Info, error) {
	var sums [2]string
	for i := range sums {
		file, err := upload.Open()
		if err != nil {
			return Info{}, err
		}
		defer file.Close()
		hash := sha256.New()
		size, err := io.Copy(hash, file)
		if err != nil {
			return Info{}, err
		}
		if size != upload.Size {
			return Info{}, fmt.Errorf("read %d of %d bytes of %q", size, upload.Size, upload.Filename)
		}
		sums[i] = hex.EncodeToString(hash.Sum(nil))
	}
	if sums[0] != sums[1] {
		return Info{}, fmt.Errorf("the second read of %q differs from the first", upload.Filename)
	}
	return Info{upload.Filename, upload.ContentType, int32(upload.Size), sums[0]}, nil
}

// block is the content of every generated file, repeated.
var block = func() (b [1 << 16]byte) {
	for i := range b {
		b[i] = byte(i*31 + i>>8)
	}
	return b
}()

// Body generates a file while it is sent. The log shows when it is closed, and why.
type Body struct {
	ctx        context.Context
	id         string
	size, sent int
	end        func() error
}

// NewBody returns size bytes, and then what end returns. An empty id writes no log.
func NewBody(ctx context.Context, id string, size int32, end func() error) *Body {
	b := &Body{ctx: ctx, id: id, size: int(size), end: end}
	b.log("started", "")
	return b
}

func (b *Body) Read(p []byte) (int, error) {
	if b.sent == b.size {
		return 0, b.end()
	}
	n := copy(p[:min(len(p), b.size-b.sent)], block[b.sent%len(block):])
	b.sent += n
	return n, nil
}

func (b *Body) Close() error {
	reason := "end of the file"
	if err := b.ctx.Err(); err != nil {
		reason = err.Error()
	}
	b.log("stopped", " because: "+reason)
	return nil
}

func (b *Body) log(event, reason string) {
	if b.id != "" {
		fmt.Printf("[files] go %s %s at %d%s\n", b.id, event, time.Now().UnixMilli(), reason)
	}
}

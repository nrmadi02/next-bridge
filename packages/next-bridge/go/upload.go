package bridge

import (
	"bufio"
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log/slog"
	"mime"
	"mime/multipart"
	"net/http"
	"os"
	"reflect"
	"strings"
	"sync/atomic"
)

const (
	// maxFileMemory is how much of all files of a form is kept in memory. The rest is on disk.
	maxFileMemory = 1 << 20
	// maxTextMemory limits everything else, which is always in memory. MaxBodySize may be much
	// larger, because it is meant for files.
	maxTextMemory = 10 << 20
	// maxFormParts limits the overhead of many small parts, like mime/multipart does.
	maxFormParts = 1000
)

// Upload is a file of a form. The request type has it as a pointer:
//
//	type AvatarReq struct {
//		Avatar *bridge.Upload   `form:"avatar"`
//		Photos []*bridge.Upload `form:"photos"`
//	}
//
// Unlike other pointers, an *Upload is required unless its tag has `omitempty`.
//
// An upload can be read until the handler returns, or in a [File] until the Body is sent. Then the
// temporary files are removed.
type Upload struct {
	// Filename is chosen by the client, so it must not be trusted. It never contains a slash, but
	// it can be empty, "..", or contain backslashes.
	Filename string
	// ContentType is what the client claims. It can be empty.
	ContentType string
	// Size is the number of bytes.
	Size int64

	content io.ReaderAt
	files   *uploads
}

var uploadType = reflect.TypeFor[Upload]()

// Open returns the content. It can be called more than once, and each result starts at the beginning.
func (u *Upload) Open() (multipart.File, error) {
	if u.files == nil || u.files.removed.Load() {
		return nil, errors.New("bridge: an upload can only be opened until the handler returns")
	}
	return openUpload{io.NewSectionReader(u.content, 0, u.Size)}, nil
}

type openUpload struct{ *io.SectionReader }

func (openUpload) Close() error { return nil } // uploads.remove closes the file

// uploads stores the files of one request.
type uploads struct {
	memory  int64    // bytes of files in memory
	file    *os.File // has all other files, one after the other; nil if there are none
	size    int64    // of file
	removed atomic.Bool
}

func (u *uploads) store(content io.Reader) (io.ReaderAt, int64, error) {
	data, err := io.ReadAll(io.LimitReader(content, maxFileMemory-u.memory+1))
	if err != nil {
		return nil, 0, err
	}
	if size := int64(len(data)); u.memory+size <= maxFileMemory {
		u.memory += size
		return bytes.NewReader(data), size, nil
	}
	if u.file == nil {
		if u.file, err = os.CreateTemp("", "next-bridge-"); err != nil {
			return nil, 0, err
		}
	}
	start := u.size
	size, err := io.Copy(u.file, io.MultiReader(bytes.NewReader(data), content))
	u.size += size
	return io.NewSectionReader(u.file, start, size), size, err
}

// remove uses ctx only for the log.
func (u *uploads) remove(ctx context.Context) {
	u.removed.Store(true)
	if u.file == nil {
		return
	}
	_ = u.file.Close() // Windows only removes closed files
	if err := os.Remove(u.file.Name()); err != nil {
		slog.ErrorContext(ctx, "next-bridge: a temporary file could not be removed", "error", err)
	}
}

// formValue is a text or a file.
type formValue struct {
	text string
	file *Upload // nil for a text
}

func setFormValue(v reflect.Value, f formValue) string {
	if v.Type() == reflect.PointerTo(uploadType) {
		if f.file == nil {
			return "expected a file"
		}
		v.Set(reflect.ValueOf(f.file))
		return ""
	}
	if v.Type() == uploadType {
		unsupported(uploadType)
	}
	if f.file != nil {
		return "expected a text, not a file"
	}
	return setText(v, f.text)
}

// readForm reads the fields with the given names. Like readJSON, it checks the size, the content
// type, and the syntax, in that order, and accepts a request without a body.
func readForm(r *http.Request, limit int64, names map[string]bool, files *uploads) (map[string][]formValue, error) {
	limited, err := limitBody(r, limit)
	if limited == nil || err != nil {
		return nil, err
	}
	body := bufio.NewReader(limited)
	if _, err := body.Peek(1); err == io.EOF {
		return nil, nil
	}
	values, err := parseForm(r, body, names, files)
	// What is left counts as well, and a body that is too large is reported before other mistakes.
	if _, rest := io.Copy(io.Discard, body); isTooLarge(rest) {
		return nil, tooLarge(limit)
	}
	return values, err
}

func parseForm(r *http.Request, body io.Reader, names map[string]bool, files *uploads) (map[string][]formValue, error) {
	if err := checkContentType(r, "multipart/form-data"); err != nil {
		return nil, err
	}
	_, params, _ := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if params["boundary"] == "" {
		return nil, BadRequest("The content type multipart/form-data has no valid boundary")
	}
	// mime/multipart takes a body that ends within the headers of a part for a complete form. With
	// this ending, only the last boundary can end the form.
	parts := multipart.NewReader(io.MultiReader(body, strings.NewReader("\r\n"), cutOff{}), params["boundary"])
	values := map[string][]formValue{}
	memory := int64(maxTextMemory)
	for count := 0; ; count++ {
		part, err := parts.NextRawPart()
		if err == io.EOF {
			return values, nil
		}
		if errors.Is(err, multipart.ErrMessageTooLarge) || err == nil && count == maxFormParts {
			return nil, newError("PAYLOAD_TOO_LARGE", http.StatusRequestEntityTooLarge, "The form has too many fields or headers")
		}
		if err != nil {
			return nil, invalidForm(err)
		}
		disposition := part.Header.Get("Content-Disposition")
		name, filename, isFile, ok := parseDisposition(disposition)
		if !ok {
			return nil, invalidForm(errors.New("a part has no valid Content-Disposition"))
		}
		if !names[name] {
			continue
		}
		var value formValue
		contentType := part.Header.Get("Content-Type")
		memory -= int64(len(disposition) + len(contentType))
		if isFile {
			upload := &Upload{Filename: filename, ContentType: contentType, files: files}
			upload.content, upload.Size, err = files.store(part)
			value.file = upload
		} else {
			var data []byte
			data, err = io.ReadAll(io.LimitReader(part, max(memory, 0)+1))
			memory -= int64(len(data))
			value.text = strings.ToValidUTF8(string(data), "\uFFFD")
		}
		if err != nil {
			if errors.As(err, new(*fs.PathError)) {
				return nil, fmt.Errorf("storing an upload: %w", err)
			}
			return nil, invalidForm(err)
		}
		if memory < 0 {
			return nil, newError("PAYLOAD_TOO_LARGE", http.StatusRequestEntityTooLarge,
				fmt.Sprintf("The form has more than %d bytes besides its files", maxTextMemory))
		}
		// This is what browsers send for a file input without a file.
		if isFile && filename == "" && value.file.Size == 0 {
			continue
		}
		values[name] = append(values[name], value)
	}
}

type cutOff struct{}

func (cutOff) Read([]byte) (int, error) { return 0, io.ErrUnexpectedEOF }

func invalidForm(err error) error {
	return BadRequest("The form is incomplete or not valid: " + shortMessage(err) + ". If proxy.ts matches this route, " +
		"Next.js cuts off bodies that are larger than experimental.proxyClientMaxBodySize, which is 10 MB by default")
}

// Browsers encode only these characters in names, and nothing else, not even "%".
var decodeFormName = strings.NewReplacer("%22", `"`, "%0D", "\r", "%0d", "\r", "%0A", "\n", "%0a", "\n")

// parseDisposition reads names like browsers write them. In mime.ParseMediaType, a backslash can
// escape the next character, but browsers send it as it is.
func parseDisposition(header string) (name, filename string, isFile, ok bool) {
	kind, rest, more := strings.Cut(header, ";")
	if !strings.EqualFold(strings.TrimSpace(kind), "form-data") {
		return "", "", false, false
	}
	for more {
		key, value, found := strings.Cut(rest, "=")
		if !found {
			return "", "", false, false
		}
		if quoted, isQuoted := strings.CutPrefix(value, `"`); isQuoted {
			var after string
			value, after, found = strings.Cut(quoted, `"`)
			after, rest, more = strings.Cut(after, ";")
			if !found || strings.TrimSpace(after) != "" {
				return "", "", false, false
			}
		} else {
			value, rest, more = strings.Cut(value, ";")
			value = strings.TrimSpace(value)
		}
		value = strings.ToValidUTF8(value, "\uFFFD")
		switch strings.ToLower(strings.TrimSpace(key)) {
		case "name":
			name, ok = decodeFormName.Replace(value), true
		case "filename":
			filename = decodeFormName.Replace(value[strings.LastIndexByte(value, '/')+1:])
			isFile = true
		case "filename*":
			// RFC 7578 forbids it, and browsers do not send it.
			return "", "", false, false
		}
	}
	return name, filename, isFile, ok
}

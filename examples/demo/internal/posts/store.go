package posts

import (
	"cmp"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"slices"

	bridge "github.com/nrmadi02/next-bridge/go"
)

// The posts are files, one for each post. A variable would not do: `next dev` compiles every
// route.go into a process of its own, so two routes do not share memory.

func folder() string {
	return filepath.Join(cmp.Or(os.Getenv("DEMO_DATA_DIR"), ".data"), "go")
}

// open returns the folder with the posts. The first call fills it from data/posts.json.
func open() (string, error) {
	dir := folder()
	if _, err := os.Stat(dir); err == nil {
		return dir, nil
	}
	data, err := os.ReadFile("data/posts.json")
	if err != nil {
		return "", err
	}
	var seed []Post
	if err := json.Unmarshal(data, &seed); err != nil {
		return "", err
	}
	if err := os.MkdirAll(filepath.Dir(dir), 0o755); err != nil {
		return "", err
	}
	temporary, err := os.MkdirTemp(filepath.Dir(dir), "seed-")
	if err != nil {
		return "", err
	}
	defer os.RemoveAll(temporary)
	for _, post := range seed {
		if err := write(temporary, post); err != nil {
			return "", err
		}
	}
	// Fails if another request was faster, which is fine.
	if err := os.Rename(temporary, dir); err != nil {
		if _, missing := os.Stat(dir); missing != nil {
			return "", err
		}
	}
	return dir, nil
}

func write(dir string, post Post) error {
	data, err := json.Marshal(post)
	if err != nil {
		return err
	}
	file := filepath.Join(dir, post.ID+".json")
	temporary := file + "." + rand.Text()
	if err := os.WriteFile(temporary, data, 0o644); err != nil {
		return err
	}
	return os.Rename(temporary, file)
}

// List returns all posts, oldest first.
func List() ([]Post, error) {
	dir, err := open()
	if err != nil {
		return nil, err
	}
	files, err := filepath.Glob(filepath.Join(dir, "*.json"))
	if err != nil {
		return nil, err
	}
	var all []Post
	for _, file := range files {
		var post Post
		data, err := os.ReadFile(file)
		if errors.Is(err, fs.ErrNotExist) {
			continue // deleted in the meantime
		}
		if err != nil {
			return nil, err
		}
		if err := json.Unmarshal(data, &post); err != nil {
			return nil, err
		}
		all = append(all, post)
	}
	slices.SortFunc(all, func(a, b Post) int { return a.CreatedAt.Compare(b.CreatedAt) })
	return all, nil
}

// Get returns NOT_FOUND if there is no such post. The ID must be validated.
func Get(id string) (Post, error) {
	dir, err := open()
	if err != nil {
		return Post{}, err
	}
	data, err := os.ReadFile(filepath.Join(dir, id+".json"))
	if errors.Is(err, fs.ErrNotExist) {
		return Post{}, bridge.NotFound("There is no post " + id)
	}
	if err != nil {
		return Post{}, err
	}
	var post Post
	return post, json.Unmarshal(data, &post)
}

func Save(post Post) error {
	dir, err := open()
	if err != nil {
		return err
	}
	return write(dir, post)
}

func Remove(id string) error {
	if _, err := Get(id); err != nil {
		return err
	}
	return os.Remove(filepath.Join(folder(), id+".json"))
}

func NewID() string {
	var b [16]byte
	_, _ = rand.Read(b[:]) // never fails
	b[6] = b[6]&0x0f | 0x40
	b[8] = b[8]&0x3f | 0x80
	return fmt.Sprintf("%x-%x-%x-%x-%x", b[:4], b[4:6], b[6:8], b[8:10], b[10:])
}

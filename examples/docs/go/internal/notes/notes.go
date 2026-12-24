// Package notes stores notes in memory. A real app uses a database.
package notes

import (
	"crypto/rand"
	"slices"
	"strings"
	"sync"
)

type Note struct {
	ID    string `json:"id"`
	Text  string `json:"text"`
	Owner string `json:"owner"`
}

var (
	mu    sync.Mutex
	notes []Note
)

func List(owner, search string) []Note {
	mu.Lock()
	defer mu.Unlock()
	var found []Note
	for _, note := range notes {
		if note.Owner == owner && strings.Contains(note.Text, search) {
			found = append(found, note)
		}
	}
	return found
}

// All returns the notes of all users.
func All() []Note {
	mu.Lock()
	defer mu.Unlock()
	return slices.Clone(notes)
}

func Add(owner, text string) Note {
	mu.Lock()
	defer mu.Unlock()
	note := Note{ID: rand.Text(), Text: text, Owner: owner}
	notes = append(notes, note)
	return note
}

func Find(id string) (Note, bool) {
	mu.Lock()
	defer mu.Unlock()
	index := slices.IndexFunc(notes, func(note Note) bool { return note.ID == id })
	if index < 0 {
		return Note{}, false
	}
	return notes[index], true
}

func Delete(id string) {
	mu.Lock()
	defer mu.Unlock()
	notes = slices.DeleteFunc(notes, func(note Note) bool { return note.ID == id })
}

package bridge

import (
	"errors"
	"net/http"
	"reflect"
	"slices"
	"strings"
	"sync"

	"github.com/go-playground/validator/v10"
)

// maxIssues limits the issues in one response. Otherwise a small body with many mistakes could
// cause a response that is many times larger.
const maxIssues = 1000

type issue struct {
	Path    string `json:"path"`
	Message string `json:"message"`
}

type issueList struct{ list []issue }

func (l *issueList) add(path, message string) {
	l.list = append(l.list, issue{Path: path, Message: message})
}

func (l *issueList) err() error {
	if len(l.list) == 0 {
		return nil
	}
	e := newError("VALIDATION_ERROR", http.StatusBadRequest, "The input is not valid")
	e.data = struct {
		Issues []issue `json:"issues"`
	}{l.list[:min(len(l.list), maxIssues)]}
	e.hasData = true
	return e
}

var validate = sync.OnceValue(func() *validator.Validate {
	v := validator.New(validator.WithRequiredStructEnabled())
	v.RegisterTagNameFunc(markedName)
	return v
})

// validateRequest checks the `validate` tags and then calls the method Validate.
func validateRequest[Req any](req *Req) error {
	if _, ok := any(*req).(Empty); ok {
		return nil
	}
	if err := validate().Struct(req); err != nil {
		var failed validator.ValidationErrors
		if !errors.As(err, &failed) {
			return err
		}
		source := map[string]string{}
		for _, in := range requestPlanOf(reflect.TypeFor[Req]()).inputs {
			source[in.name] = in.source
		}
		var fromPath, fromQuery, fromForm, fromBody issueList
		for _, f := range failed {
			rule := f.Tag()
			// The tag of alternatives such as "len=0|min=3" already has the parameters.
			if f.Param() != "" && !strings.Contains(rule, "|") {
				rule += "=" + f.Param()
			}
			parts := issuePath(f.Namespace())
			target := &fromBody
			// There is no path for a rule of an embedded struct, whose fields belong to the request.
			if len(parts) > 0 {
				switch source[parts[0]] {
				case "path":
					target = &fromPath
				case "query":
					target = &fromQuery
				case "form":
					target = &fromForm
				}
			}
			target.add(strings.Join(parts, "."), "must satisfy the rule "+rule)
		}
		// The same order as in bind.
		all := issueList{slices.Concat(fromPath.list, fromQuery.list, fromForm.list, fromBody.list)}
		return all.err()
	}
	if v, ok := any(*req).(interface{ Validate() error }); ok {
		err := v.Validate()
		if err == nil || errors.As(err, new(*bridgeError)) {
			return err
		}
		// The rule is about the input as a whole, so there is no field to point to.
		var issues issueList
		issues.add("", err.Error())
		return issues.err()
	}
	return nil
}

// The validator library reports a path like "Req.Body.items[0].name", built from one name per
// field. It does not say whether a field belongs to the request struct, where the name comes from
// the `path`, `query`, or `form` tag, or to a nested struct, where it comes from the `json` tag. So every
// field gets both names between markers, and issuePath picks the right one.
const (
	markStart    = "\x01"
	markMiddle   = "\x02"
	markEnd      = "\x03"
	markEmbedded = "\x04" // a struct whose fields are merged into its parent
)

func markedName(sf reflect.StructField) string {
	source, tag := inputTag(sf)
	name, _, _ := strings.Cut(sf.Tag.Get("json"), ",")
	if !validName(name) {
		name = ""
	}
	request := sf.Name
	switch {
	case source != "":
		request, _, _ = strings.Cut(tag, ",")
	case isEmbeddedStruct(sf):
		if name == "" {
			return markEmbedded
		}
		request = "" // always merged into the request struct
	case sf.Name == "Body":
		request = "body"
	}
	if name == "" {
		name = sf.Name
	}
	return markStart + request + markMiddle + name + markEnd
}

func issuePath(namespace string) []string {
	var parts []string
	// Before the first marker is the name of the request type.
	_, rest, found := strings.Cut(namespace, markStart)
	inRequest := true
	for found {
		var names, between string
		names, rest, _ = strings.Cut(rest, markEnd)
		request, nested, _ := strings.Cut(names, markMiddle)
		if !inRequest {
			parts = append(parts, nested)
		} else if request != "" {
			parts = append(parts, request)
			inRequest = false
		}
		// Between two fields are the indexes and map keys, such as "[0][key]", and a dot.
		between, rest, found = strings.Cut(rest, markStart)
		between = strings.Trim(strings.ReplaceAll(between, markEmbedded, ""), ".")
		if between != "" {
			between = strings.TrimSuffix(strings.TrimPrefix(between, "["), "]")
			parts = append(parts, strings.Split(between, "][")...)
		}
	}
	return parts
}

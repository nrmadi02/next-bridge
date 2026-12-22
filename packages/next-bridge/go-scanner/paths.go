package main

import (
	"path"
	"strings"
	"unicode"
)

// routePath derives the URL pattern, namespace, and params from a path such as
// "src/app/api/(shop)/post/[id]/route.go". It implements the same rules as mapRoutePath in
// src/codegen/validate.ts; both are tested against test/fixtures/ir/route-paths.json.
func routePath(file string) (pattern string, namespace []string, params []RouteParam) {
	namespace, params = []string{}, []RouteParam{}
	folder := strings.TrimPrefix(strings.TrimPrefix(path.Dir(file), "src/"), "app/")
	var segments []string
	for segment := range strings.SplitSeq(folder, "/") {
		// Groups and parallel route slots are not part of the URL.
		if _, isGroup := cutAround(segment, "(", ")"); isGroup || strings.HasPrefix(segment, "@") {
			continue
		}
		// A folder cannot start with "_" without being private, so Next accepts "%5F" for it.
		segments = append(segments, strings.ReplaceAll(segment, "%5F", "_"))
	}
	for i, segment := range segments {
		if param, ok := parseParam(segment); ok {
			params = append(params, param)
		} else if i > 0 { // the first segment is "api"
			namespace = append(namespace, camelCase(segment))
		}
	}
	return "/" + strings.Join(segments, "/"), namespace, params
}

func parseParam(segment string) (RouteParam, bool) {
	if name, ok := cutAround(segment, "[[...", "]]"); ok && name != "" {
		return RouteParam{name, "optional"}, true
	}
	if name, ok := cutAround(segment, "[...", "]"); ok && name != "" {
		return RouteParam{name, "required"}, true
	}
	if name, ok := cutAround(segment, "[", "]"); ok && name != "" {
		return RouteParam{name, false}, true
	}
	return RouteParam{}, false
}

func cutAround(s, prefix, suffix string) (string, bool) {
	s, hasPrefix := strings.CutPrefix(s, prefix)
	s, hasSuffix := strings.CutSuffix(s, suffix)
	return s, hasPrefix && hasSuffix
}

func camelCase(segment string) string {
	var b strings.Builder
	upper := false
	for _, r := range segment {
		if r != '_' && r != '$' && !unicode.IsLetter(r) && !unicode.IsDigit(r) {
			upper = true
			continue
		}
		if upper {
			r = unicode.ToUpper(r)
			upper = false
		}
		b.WriteRune(r)
	}
	return b.String()
}

package main

import (
	"go/ast"
	"go/parser"
	"go/token"
	"go/types"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
)

// fieldKey identifies a struct field in a file. There is no column, because export data has none.
type fieldKey struct {
	line int
	name string
}

// directive matches what CommentGroup.Text keeps: a directive without a colon, and the foldable regions of editors.
var directive = regexp.MustCompile(`^//\s*(nolint|#(end)?region)\b`)

// commentText returns a doc comment without its markers and directives.
func commentText(doc *ast.CommentGroup) string {
	if doc == nil {
		return ""
	}
	list := slices.DeleteFunc(slices.Clone(doc.List), func(c *ast.Comment) bool { return directive.MatchString(c.Text) })
	return strings.TrimSpace((&ast.CommentGroup{List: list}).Text())
}

// fieldComments returns the doc comments of all struct fields in a file.
func fieldComments(fset *token.FileSet, file *ast.File) map[fieldKey]string {
	comments := map[fieldKey]string{}
	ast.Inspect(file, func(n ast.Node) bool {
		s, ok := n.(*ast.StructType)
		if !ok {
			return true
		}
		for _, field := range s.Fields.List {
			text := commentText(field.Doc)
			if text == "" {
				continue
			}
			names := field.Names
			if names == nil {
				names = []*ast.Ident{embeddedName(field.Type)}
			}
			for _, name := range names {
				if name != nil {
					comments[fieldKey{fset.PositionFor(name.Pos(), false).Line, name.Name}] = text
				}
			}
		}
		return true
	})
	return comments
}

func embeddedName(expr ast.Expr) *ast.Ident {
	switch expr := expr.(type) {
	case *ast.Ident:
		return expr
	case *ast.StarExpr:
		return embeddedName(expr.X)
	case *ast.SelectorExpr:
		return expr.Sel
	case *ast.IndexExpr:
		return embeddedName(expr.X)
	case *ast.IndexListExpr:
		return embeddedName(expr.X)
	}
	return nil
}

// description returns the doc comment of a field, or "" if it has none or is declared in a downloaded
// module. Export data has the position of a field but no comments, so they are read from its file.
func (c *converter) description(v *types.Var) string {
	if v.Pkg() == nil {
		return ""
	}
	if v.Pkg().Path() != c.route.path {
		if meta := c.metas[v.Pkg().Path()]; meta == nil || !isLocal(meta) {
			return ""
		}
	}
	pos := c.position(v.Pos())
	if !filepath.IsAbs(pos.Filename) {
		return ""
	}
	comments, ok := c.comments[pos.Filename]
	if !ok {
		// Without the errors, because a comment is not worth one. The types are already checked.
		fset := token.NewFileSet()
		if file, _ := parser.ParseFile(fset, pos.Filename, nil, parser.ParseComments|parser.SkipObjectResolution); file != nil {
			comments = fieldComments(fset, file)
		}
		c.comments[pos.Filename] = comments
	}
	return comments[fieldKey{pos.Line, v.Name()}]
}

// Calls the demo with a client that oapi-codegen made. See clients.mjs.
package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"fmt"
	"io"
	"log"
	"mime/multipart"
	"net/http"
	"os"

	"example.com/openapi-client/api"
	"github.com/google/uuid"
)

// The generator makes different types for the two languages, so there is one function for each.
func main() {
	log.SetFlags(0)
	for _, url := range os.Args[1:] {
		client, err := api.NewClientWithResponses(url)
		check(err == nil, "client", err)
		checkGo(client)
		fmt.Printf("oapi-codegen: %s, go: passed\n", url)
		checkTS(client)
		fmt.Printf("oapi-codegen: %s, ts: passed\n", url)
	}
}

func checkGo(client *api.ClientWithResponses) {
	ctx := context.Background()
	tag, other := "client-"+rand.Text(), "a&b=c"
	created, err := client.GoPostsCreateWithResponse(ctx, api.GoPostsCreateJSONRequestBody{Title: "Generated ✓", Status: "draft", Tags: []string{tag, other}})
	check(err == nil && created.StatusCode() == http.StatusCreated && created.JSON2XX != nil, "create", err, created)
	post := created.JSON2XX
	// The rule of the path is `uuid`. A route in TypeScript has no rules in the document, so its ID is a string.
	id := uuid.MustParse(post.Id)

	change := api.GoPostsUpdateJSONRequestBody{Title: "Changed", Version: post.Version}
	updated, err := client.GoPostsUpdateWithResponse(ctx, id, change)
	check(err == nil && updated.JSON2XX != nil && updated.JSON2XX.Title == "Changed", "update", err, updated)

	// Both tags have to match, so the server got both.
	status, limit := api.GoPostsListParamsStatus("draft"), int32(5)
	list, err := client.GoPostsListWithResponse(ctx, &api.GoPostsListParams{Tags: &[]string{tag, other}, Status: &status, Limit: &limit})
	check(err == nil && list.JSON2XX != nil && len(list.JSON2XX.Items) == 1 && list.JSON2XX.Items[0].Id == post.Id, "list", err, list)
	list, err = client.GoPostsListWithResponse(ctx, &api.GoPostsListParams{Tags: &[]string{tag, "other"}})
	check(err == nil && list.JSON2XX != nil && list.JSON2XX.Total == 0, "list without a match", err, list)

	conflict, err := client.GoPostsUpdateWithResponse(ctx, id, change)
	check(err == nil && conflict.StatusCode() == http.StatusConflict && conflict.JSONDefault != nil, "conflict", err, conflict)
	data, err := conflict.JSONDefault.AsGoPostsUpdatedefaultJSONResponseBody3()
	check(err == nil && data.Code == "VERSION_CONFLICT" && data.Data.Current == 2, "data of the conflict", err, data)

	form, contentType := upload()
	uploaded, err := client.GoLabUploadSendWithBodyWithResponse(ctx, contentType, form)
	check(err == nil && uploaded.JSON2XX != nil, "upload", err, uploaded)
	result := uploaded.JSON2XX
	check(result.Title == "Upload" && fmt.Sprint(result.Tags) == "[b a]" && result.File.Filename == "a.txt" && result.File.Size == 7, "upload", result)

	removed, err := client.GoPostsRemoveWithResponse(ctx, id)
	check(err == nil && removed.StatusCode() == http.StatusNoContent, "remove", err, removed)
}

func checkTS(client *api.ClientWithResponses) {
	ctx := context.Background()
	tag, other := "client-"+rand.Text(), "a&b=c"
	created, err := client.TsPostsCreateWithResponse(ctx, api.TsPostsCreateJSONRequestBody{Title: "Generated ✓", Status: "draft", Tags: []string{tag, other}})
	check(err == nil && created.StatusCode() == http.StatusCreated && created.JSON2XX != nil, "create", err, created)
	post := created.JSON2XX

	change := api.TsPostsUpdateJSONRequestBody{Title: "Changed", Version: post.Version}
	updated, err := client.TsPostsUpdateWithResponse(ctx, post.Id, change)
	check(err == nil && updated.JSON2XX != nil && updated.JSON2XX.Title == "Changed", "update", err, updated)

	status, limit := api.TsPostsListParamsStatus("draft"), float32(5)
	list, err := client.TsPostsListWithResponse(ctx, &api.TsPostsListParams{Tags: &[]string{tag, other}, Status: &status, Limit: &limit})
	check(err == nil && list.JSON2XX != nil && len(list.JSON2XX.Items) == 1 && list.JSON2XX.Items[0].Id == post.Id, "list", err, list)
	list, err = client.TsPostsListWithResponse(ctx, &api.TsPostsListParams{Tags: &[]string{tag, "other"}})
	check(err == nil && list.JSON2XX != nil && list.JSON2XX.Total == 0, "list without a match", err, list)

	conflict, err := client.TsPostsUpdateWithResponse(ctx, post.Id, change)
	check(err == nil && conflict.StatusCode() == http.StatusConflict && conflict.JSONDefault != nil, "conflict", err, conflict)
	data, err := conflict.JSONDefault.AsTsPostsUpdatedefaultJSONResponseBody3()
	check(err == nil && data.Code == "VERSION_CONFLICT" && data.Data.Current == 2, "data of the conflict", err, data)

	form, contentType := upload()
	uploaded, err := client.TsLabUploadSendWithBodyWithResponse(ctx, contentType, form)
	check(err == nil && uploaded.JSON2XX != nil, "upload", err, uploaded)
	result := uploaded.JSON2XX
	check(result.Title == "Upload" && fmt.Sprint(result.Tags) == "[b a]" && result.File.Filename == "a.txt" && result.File.Size == 7, "upload", result)

	removed, err := client.TsPostsRemoveWithResponse(ctx, post.Id)
	check(err == nil && removed.StatusCode() == http.StatusNoContent, "remove", err, removed)
}

// The generated client only takes a form that is already encoded.
func upload() (io.Reader, string) {
	var body bytes.Buffer
	form := multipart.NewWriter(&body)
	for _, field := range [][2]string{{"title", "Upload"}, {"tags", "b"}, {"tags", "a"}} {
		check(form.WriteField(field[0], field[1]) == nil, "form")
	}
	file, err := form.CreateFormFile("file", "a.txt")
	check(err == nil, "form", err)
	_, err = file.Write([]byte("content"))
	check(err == nil && form.Close() == nil, "form", err)
	return &body, form.FormDataContentType()
}

func check(ok bool, what string, details ...any) {
	if ok {
		return
	}
	log.Printf("%s failed", what)
	for _, detail := range details {
		if response, isResponse := detail.(interface{ GetBody() []byte }); isResponse {
			detail = string(response.GetBody())
		}
		log.Printf("  %+v", detail)
	}
	os.Exit(1)
}

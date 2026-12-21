package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"
)

func TestLibrary(t *testing.T) {
	url := os.Getenv("TEST_DATABASE_URL")
	if url == "" {
		t.Skip("set TEST_DATABASE_URL for PostgreSQL integration")
	}
	ctx := context.Background()
	cfg, err := pgxpool.ParseConfig(url)
	if err != nil {
		t.Fatal(err)
	}
	namespace := "test_" + randomID()[:16]
	cfg.ConnConfig.RuntimeParams["search_path"] = namespace
	db, err := pgxpool.NewWithConfig(ctx, cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if _, err = db.Exec(ctx, "CREATE SCHEMA "+namespace); err != nil {
		t.Fatal(err)
	}
	defer func() {
		if _, err := db.Exec(ctx, "DROP SCHEMA "+namespace+" CASCADE"); err != nil {
			t.Error(err)
		}
	}()
	s := server{db, t.TempDir(), make(chan struct{}, 2)}
	if err = s.init(ctx, "test-password"); err != nil {
		t.Fatal(err)
	}
	if err = s.init(ctx, ""); err != nil {
		t.Fatal(err)
	}
	h := s.routes()
	var session *http.Cookie
	call := func(method, path, body string, status int) string {
		t.Helper()
		r := httptest.NewRequest(method, "/api/"+path, strings.NewReader(body))
		if session != nil {
			r.AddCookie(session)
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if w.Code != status {
			t.Fatalf("%s %s: got %d %s, want %d", method, path, w.Code, w.Body, status)
		}
		if cookies := w.Result().Cookies(); len(cookies) > 0 {
			session = cookies[0]
		}
		return w.Body.String()
	}
	call("GET", "library", "", 401)
	call("GET", "marks", "", 401)
	call("POST", "session", `{"name":"admin","password":"test-password"}`, 200)
	admin := session
	call("POST", "users", `{"name":"guest","password":"guest-password"}`, 200)
	text := "第一章 开始\n\n这是一本书，接下来会有更多故事。"
	var created struct{ ID string }
	if err = json.Unmarshal([]byte(call("POST", "books?name=test.txt", text, 200)), &created); err != nil {
		t.Fatal(err)
	}
	book := "books/" + created.ID
	call("POST", "books?name=another.txt", text, 409)
	call("POST", "books?name=test.epub", text, 400)
	if got := call("GET", book+"/file", "", 200); got != text {
		t.Fatal("download mismatch")
	}
	call("PUT", book, `{"title":"新书名","tags":["随笔"],"rating":5}`, 200)
	update := `{"base":"","revision":"first","progress":{"locator":"a","fraction":0.3},"seconds":42,"day":"2026-06-01"}`
	call("PUT", book+"/progress", update, 200)
	call("PUT", book+"/progress", update, 200)
	call("PUT", book+"/progress", strings.Replace(update, "first", "stale", 1), 409)
	library := call("GET", "library", "", 200)
	var snapshot struct {
		Books []struct {
			Title   string
			Seconds int
		}
		Days map[string]int
	}
	if err = json.Unmarshal([]byte(library), &snapshot); err != nil || len(snapshot.Books) != 1 || snapshot.Books[0].Title != "新书名" || snapshot.Books[0].Seconds != 42 || snapshot.Days["2026-06-01"] != 42 {
		t.Fatal(library)
	}
	mark := `{"locator":"a","fraction":0.3,"color":"#eecc22","quote":"故事","note":"笔记"}`
	call("PUT", book+"/marks/one", mark, 200)
	call("PUT", book+"/marks/one", `{"locator":"a","color":"#cc4433","style":"wrong"}`, 400)
	call("PUT", book+"/marks/one", `{"locator":"a","color":"#cc4433","style":"wave","tags":["回顾"]}`, 200)
	call("PUT", book+"/marks/one", mark, 200)
	if notes := call("GET", "marks", "", 200); !strings.Contains(notes, "回顾") || !strings.Contains(notes, "wave") {
		t.Fatal(notes)
	}
	if !strings.Contains(call("GET", book+"/marks", "", 200), "笔记") {
		t.Fatal("note missing")
	}
	call("POST", "session", `{"name":"guest","password":"guest-password"}`, 200)
	if strings.Contains(call("GET", "library", "", 200), created.ID) {
		t.Fatal("library not private")
	}
	call("POST", "users", `{}`, 403)
	call("GET", book+"/file", "", 404)
	call("GET", book+"/marks", "", 404)
	if strings.TrimSpace(call("GET", "marks", "", 200)) != "[]" {
		t.Fatal("cross-user notes")
	}
	call("GET", book+"/rendition", "", 404)
	call("PUT", book+"/marks/one", mark, 404)
	call("DELETE", book, "", 404)
	call("DELETE", "session", "", 200)
	call("GET", "session", "", 401)
	session = admin
	call("DELETE", book+"/marks/one", "", 200)
	call("DELETE", book, "", 200)
	if files, err := os.ReadDir(s.dir); err != nil || len(files) > 0 {
		t.Fatalf("file cleanup: %v %v", files, err)
	}
}

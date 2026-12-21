package main

import (
	"context"
	_ "embed"
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

//go:embed schema.sql
var schema string

type server struct {
	db     *pgxpool.Pool
	dir    string
	logins chan struct{}
}

type endpoint func(http.ResponseWriter, *http.Request, user) error

type requestError struct {
	status  int
	message string
}

func (e requestError) Error() string { return e.message }

func invalid(message string) error { return requestError{400, message} }

func reply(w http.ResponseWriter, value any) error {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	return json.NewEncoder(w).Encode(value)
}

func decode(w http.ResponseWriter, r *http.Request, target any) error {
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 256<<10)).Decode(target); err != nil {
		return invalid("请求内容无效或过长")
	}
	return nil
}

func (s *server) serve(fn endpoint, private bool) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var u user
		var err error
		if private {
			u, err = s.authenticate(r)
		}
		if err == nil {
			err = fn(w, r, u)
		}
		if err == nil {
			return
		}
		var failure requestError
		if errors.Is(err, pgx.ErrNoRows) {
			failure = requestError{404, "未找到该记录"}
		} else if !errors.As(err, &failure) {
			log.Printf("%s %s: %v", r.Method, r.Pattern, err)
			failure = requestError{500, "服务暂时不可用"}
		}
		http.Error(w, failure.message, failure.status)
	}
}

func (s *server) routes() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, r *http.Request) {
		if err := s.db.Ping(r.Context()); err != nil {
			http.Error(w, "database unavailable", http.StatusServiceUnavailable)
			return
		}
		w.WriteHeader(http.StatusOK)
	})
	mux.HandleFunc("POST /api/session", s.serve(s.login, false))
	for pattern, handler := range map[string]endpoint{
		"GET /api/session":                    func(w http.ResponseWriter, r *http.Request, u user) error { return reply(w, u) },
		"DELETE /api/session":                 s.logout,
		"POST /api/users":                     s.addUser,
		"PUT /api/password":                   s.password,
		"PUT /api/preferences":                s.preferences,
		"GET /api/library":                    s.library,
		"GET /api/marks":                      s.allMarks,
		"GET /api/books/{id}/rendition":       s.rendition,
		"POST /api/books":                     s.upload,
		"PUT /api/books/{id}":                 s.editBook,
		"DELETE /api/books/{id}":              s.removeBook,
		"GET /api/books/{id}/file":            s.download,
		"GET /api/books/{id}/cover":           s.cover,
		"PUT /api/books/{id}/cover":           s.changeCover,
		"PUT /api/books/{id}/progress":        s.progress,
		"GET /api/books/{id}/marks":           s.marks,
		"PUT /api/books/{id}/marks/{mark}":    s.saveMark,
		"DELETE /api/books/{id}/marks/{mark}": s.deleteMark,
	} {
		mux.HandleFunc(pattern, s.serve(handler, true))
	}
	mux.HandleFunc("GET /api/", http.NotFound)
	mux.Handle("GET /", http.FileServer(http.Dir("web/dist")))
	protected := http.NewCrossOriginProtection().Handler(mux)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h := w.Header()
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("Referrer-Policy", "no-referrer")
		h.Set("Content-Security-Policy", "default-src 'self'; base-uri 'none'; form-action 'self'; object-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline' blob:; frame-src 'self' blob:; worker-src 'self' blob:; img-src 'self' blob: data:; font-src 'self' blob: data:; media-src 'self' blob: data:; connect-src 'self' blob: data:; frame-ancestors 'none'")
		if strings.HasPrefix(r.URL.Path, "/api/") {
			h.Set("Cache-Control", "private, no-store")
		}
		protected.ServeHTTP(w, r)
	})
}

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	db, err := pgxpool.New(ctx, os.Getenv("DATABASE_URL"))
	if err != nil {
		log.Fatal(err)
	}
	defer db.Close()
	dir := os.Getenv("BOOK_DIR")
	if dir == "" {
		dir = "data"
	}
	if err = os.MkdirAll(dir, 0700); err != nil {
		log.Fatal(err)
	}
	s := &server{db, dir, make(chan struct{}, 4)}
	if err = s.init(ctx, os.Getenv("ADMIN_PASSWORD")); err != nil {
		log.Fatal(err)
	}
	h := &http.Server{Addr: ":8080", Handler: s.routes(), ReadHeaderTimeout: 10 * time.Second, ReadTimeout: 30 * time.Minute, IdleTimeout: 90 * time.Second}
	go func() {
		log.Print("书库已启动 :8080")
		if err := h.ListenAndServe(); !errors.Is(err, http.ErrServerClosed) {
			log.Fatal(err)
		}
	}()
	<-ctx.Done()
	deadline, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	if err := h.Shutdown(deadline); err != nil {
		log.Print(err)
	}
}

package main

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"strings"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"golang.org/x/crypto/bcrypt"
)

type user struct {
	ID          string          `json:"id"`
	Name        string          `json:"name"`
	Admin       bool            `json:"admin"`
	Preferences json.RawMessage `json:"preferences"`
}

type credentials struct{ Name, Password string }

func randomID() string {
	var b [32]byte
	rand.Read(b[:])
	return hex.EncodeToString(b[:])
}

func hashPassword(password string) ([]byte, error) {
	if utf8.RuneCountInString(password) < 10 || len(password) > 72 {
		return nil, invalid("密码至少 10 个字符，最多 72 字节")
	}
	return bcrypt.GenerateFromPassword([]byte(password), bcrypt.DefaultCost)
}

func (s *server) init(ctx context.Context, password string) error {
	return pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, "SELECT pg_advisory_xact_lock(823577)"); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, schema); err != nil {
			return err
		}
		var exists bool
		if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT FROM users WHERE admin)`).Scan(&exists); err != nil || exists {
			return err
		}
		hash, err := hashPassword(password)
		if err != nil {
			return errors.New("首次启动需要 ADMIN_PASSWORD，至少 10 个字符，最多 72 字节")
		}
		_, err = tx.Exec(ctx, `INSERT INTO users(name,password,admin) VALUES('admin',$1,true)`, hash)
		return err
	})
}

func tokenHash(r *http.Request) []byte {
	cookie, err := r.Cookie("library")
	if err != nil {
		return nil
	}
	digest := sha256.Sum256([]byte(cookie.Value))
	return digest[:]
}

func (s *server) authenticate(r *http.Request) (user, error) {
	var u user
	err := s.db.QueryRow(r.Context(), `SELECT id,name,admin,preferences FROM sessions JOIN users ON users.id=sessions.user_id WHERE token=$1 AND expires>now()`, tokenHash(r)).Scan(&u.ID, &u.Name, &u.Admin, &u.Preferences)
	if errors.Is(err, pgx.ErrNoRows) {
		err = requestError{401, "请重新登录"}
	}
	return u, err
}

func sessionCookie(w http.ResponseWriter, r *http.Request, value string, maxAge int) {
	http.SetCookie(w, &http.Cookie{Name: "library", Value: value, Path: "/", HttpOnly: true, Secure: r.TLS != nil || os.Getenv("COOKIE_SECURE") == "true", SameSite: http.SameSiteStrictMode, MaxAge: maxAge})
}

func (s *server) login(w http.ResponseWriter, r *http.Request, _ user) error {
	var input credentials
	if err := decode(w, r, &input); err != nil {
		return err
	}
	select {
	case s.logins <- struct{}{}:
		defer func() { <-s.logins }()
	default:
		return requestError{429, "登录请求过多，请稍后再试"}
	}
	var u user
	var hash []byte
	ctx := r.Context()
	err := s.db.QueryRow(ctx, `SELECT id,name,password,admin,preferences FROM users WHERE name=$1`, strings.TrimSpace(input.Name)).Scan(&u.ID, &u.Name, &hash, &u.Admin, &u.Preferences)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return err
	}
	if err != nil || bcrypt.CompareHashAndPassword(hash, []byte(input.Password)) != nil {
		return requestError{401, "用户名或密码不正确"}
	}
	token := randomID()
	digest := sha256.Sum256([]byte(token))
	if _, err = s.db.Exec(ctx, `WITH expired AS (DELETE FROM sessions WHERE expires<=now()) INSERT INTO sessions(token,user_id) VALUES($1,$2)`, digest[:], u.ID); err != nil {
		return err
	}
	sessionCookie(w, r, token, 30*86400)
	return reply(w, u)
}

func (s *server) logout(w http.ResponseWriter, r *http.Request, _ user) error {
	if _, err := s.db.Exec(r.Context(), `DELETE FROM sessions WHERE token=$1`, tokenHash(r)); err != nil {
		return err
	}
	sessionCookie(w, r, "", -1)
	return nil
}

func (s *server) addUser(w http.ResponseWriter, r *http.Request, u user) error {
	if !u.Admin {
		return requestError{403, "仅管理员可以添加用户"}
	}
	var input credentials
	if err := decode(w, r, &input); err != nil {
		return err
	}
	name := strings.TrimSpace(input.Name)
	if name == "" || len(name) > 90 {
		return invalid("用户名无效")
	}
	hash, err := hashPassword(input.Password)
	if err != nil {
		return err
	}
	tag, err := s.db.Exec(r.Context(), `INSERT INTO users(name,password) VALUES($1,$2) ON CONFLICT DO NOTHING`, name, hash)
	if err == nil && tag.RowsAffected() == 0 {
		return requestError{409, "用户名已存在"}
	}
	return err
}

func (s *server) password(w http.ResponseWriter, r *http.Request, u user) error {
	var input struct{ Current, Password string }
	if err := decode(w, r, &input); err != nil {
		return err
	}
	ctx := r.Context()
	return pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		var old []byte
		if err := tx.QueryRow(ctx, `SELECT password FROM users WHERE id=$1 FOR UPDATE`, u.ID).Scan(&old); err != nil {
			return err
		}
		if bcrypt.CompareHashAndPassword(old, []byte(input.Current)) != nil {
			return invalid("原密码不正确")
		}
		hash, err := hashPassword(input.Password)
		if err != nil {
			return err
		}
		if _, err = tx.Exec(ctx, `UPDATE users SET password=$1 WHERE id=$2`, hash, u.ID); err != nil {
			return err
		}
		_, err = tx.Exec(ctx, `DELETE FROM sessions WHERE user_id=$1 AND token!=$2`, u.ID, tokenHash(r))
		return err
	})
}

func (s *server) preferences(w http.ResponseWriter, r *http.Request, u user) error {
	var prefs map[string]any
	if err := decode(w, r, &prefs); err != nil {
		return err
	}
	if prefs == nil {
		return invalid("阅读设置无效")
	}
	_, err := s.db.Exec(r.Context(), `UPDATE users SET preferences=$1 WHERE id=$2`, prefs, u.ID)
	return err
}

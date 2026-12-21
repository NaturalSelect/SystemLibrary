package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"io"
	"log"
	"mime"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	"SystemLibrary/internal/importer"
)

const maxBook = 512 << 20
const maxCover = 8 << 20

func (s *server) library(w http.ResponseWriter, r *http.Request, u user) error {
	var books, days json.RawMessage
	err := s.db.QueryRow(r.Context(), `SELECT
		coalesce((SELECT json_agg(b ORDER BY created DESC) FROM (
			SELECT id, filename, format, size, title, author, description, language, publisher, isbn,
			tags, shelves, favorite, finished, rating, cover_version, created, last_read, progress, revision, seconds
			FROM books WHERE owner=$1) b),'[]'),
		coalesce((SELECT json_object_agg(day,seconds) FROM reading_days WHERE user_id=$1),'{}')`, u.ID).Scan(&books, &days)
	if err != nil {
		return err
	}
	return reply(w, map[string]json.RawMessage{"books": books, "days": days})
}

func isCover(image []byte) bool {
	if len(image) > maxCover {
		return false
	}
	switch http.DetectContentType(image) {
	case "image/jpeg", "image/png", "image/webp":
		return true
	}
	return false
}

// NOTE: Each concurrent conversion may retain a decompressor dictionary.
var conversionSlots = make(chan struct{}, 2)

func prepareBook(ctx context.Context, source, path, format string) (importer.Metadata, error) {
	if importer.RenditionFormat(format) == "" {
		return importer.Inspect(source, format)
	}
	select {
	case conversionSlots <- struct{}{}:
		defer func() { <-conversionSlots }()
	case <-ctx.Done():
		return importer.Metadata{}, ctx.Err()
	}
	out, err := os.OpenFile(path+".rendition", os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		return importer.Metadata{}, err
	}
	meta, err := importer.Import(source, format, out)
	if closeErr := out.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		removeFile(out.Name())
	}
	return meta, err
}

func (s *server) upload(w http.ResponseWriter, r *http.Request, u user) error {
	name := filepath.Base(strings.TrimSpace(r.URL.Query().Get("name")))
	ext := filepath.Ext(name)
	format := strings.ToLower(strings.TrimPrefix(ext, "."))
	if len(name) > 512 || strings.ContainsAny(name, "\\\r\n\x00") || !importer.Supported(format) {
		return invalid("文件名无效或格式不支持")
	}
	if format == "txt" || format == "md" {
		if r.ContentLength > 64<<20 {
			return invalid("纯文本文件不能超过 64 MB")
		}
		r.Body = http.MaxBytesReader(w, r.Body, 64<<20)
	}
	f, err := os.CreateTemp(s.dir, "upload-")
	if err != nil {
		return err
	}
	defer removeFile(f.Name())
	digest := sha256.New()
	size, err := io.Copy(io.MultiWriter(f, digest), http.MaxBytesReader(w, r.Body, maxBook))
	closeErr := f.Close()
	var tooBig *http.MaxBytesError
	if errors.As(err, &tooBig) {
		return requestError{413, "文件过大，文本最多 64 MB，其他格式最多 512 MB"}
	}
	if err != nil {
		return err
	}
	if closeErr != nil {
		return closeErr
	}
	if size == 0 {
		return invalid("文件为空")
	}
	id := randomID()
	path := filepath.Join(s.dir, id)
	meta, err := prepareBook(r.Context(), f.Name(), path, format)
	if err != nil {
		var fileErr *os.PathError
		if errors.As(err, &fileErr) {
			return err
		}
		return invalid(err.Error())
	}
	var saved bool
	defer func() {
		if !saved && importer.RenditionFormat(format) != "" {
			removeFile(path + ".rendition")
		}
	}()
	if strings.TrimSpace(meta.Title) == "" {
		meta.Title = strings.TrimSuffix(name, ext)
	}
	if meta.Title == "" {
		meta.Title = name
	}
	version := 0
	if isCover(meta.Cover) {
		version = 1
	} else {
		meta.Cover = nil
	}
	if err = os.Rename(f.Name(), path); err != nil {
		return err
	}
	tag, err := s.db.Exec(r.Context(), `INSERT INTO books(id,owner,digest,filename,format,size,title,author,description,language,publisher,isbn,cover,cover_version)
		VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) ON CONFLICT(owner,digest) DO NOTHING`,
		id, u.ID, digest.Sum(nil), name, format, size, meta.Title, meta.Author, meta.Description, meta.Language, meta.Publisher, meta.ISBN, meta.Cover, version)
	if err != nil || tag.RowsAffected() == 0 {
		removeFile(path)
		if err != nil {
			return err
		}
		return requestError{409, "这本书已在书库中"}
	}
	saved = true
	return reply(w, map[string]string{"id": id})
}

func (s *server) download(w http.ResponseWriter, r *http.Request, u user) error {
	var id, name string
	if err := s.db.QueryRow(r.Context(), `SELECT id,filename FROM books WHERE id=$1 AND owner=$2`, r.PathValue("id"), u.ID).Scan(&id, &name); err != nil {
		return err
	}
	f, err := os.Open(filepath.Join(s.dir, id))
	if err != nil {
		return err
	}
	defer func() { _ = f.Close() }()
	w.Header().Set("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{"filename": name}))
	w.Header().Set("Content-Type", "application/octet-stream")
	http.ServeContent(w, r, name, time.Time{}, f)
	return nil
}

func (s *server) rendition(w http.ResponseWriter, r *http.Request, u user) error {
	var id, format string
	if err := s.db.QueryRow(r.Context(), `SELECT id,format FROM books WHERE id=$1 AND owner=$2`, r.PathValue("id"), u.ID).Scan(&id, &format); err != nil {
		return err
	}
	ext := importer.RenditionFormat(format)
	if ext == "" {
		return requestError{404, "此书没有阅读副本"}
	}
	f, err := os.Open(filepath.Join(s.dir, id) + ".rendition")
	if os.IsNotExist(err) {
		return requestError{404, "阅读副本不存在"}
	}
	if err != nil {
		return err
	}
	defer func() { _ = f.Close() }()
	w.Header().Set("Content-Type", "application/vnd.comicbook+zip")
	if ext == "html" {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Header().Set("Content-Security-Policy", "sandbox; default-src 'none'; img-src data:; base-uri 'none'; frame-ancestors 'none'")
	}
	http.ServeContent(w, r, "book."+ext, time.Time{}, f)
	return nil
}

func (s *server) cover(w http.ResponseWriter, r *http.Request, u user) error {
	var image []byte
	if err := s.db.QueryRow(r.Context(), `SELECT cover FROM books WHERE id=$1 AND owner=$2 AND cover IS NOT NULL`, r.PathValue("id"), u.ID).Scan(&image); err != nil {
		return err
	}
	w.Header().Set("Content-Type", http.DetectContentType(image))
	http.ServeContent(w, r, "cover", time.Time{}, bytes.NewReader(image))
	return nil
}

func (s *server) changeCover(w http.ResponseWriter, r *http.Request, u user) error {
	image, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxCover))
	if err != nil || !isCover(image) {
		return invalid("请使用不超过 8 MB 的 JPEG、PNG 或 WebP 图片")
	}
	var version int
	return s.db.QueryRow(r.Context(), `UPDATE books SET cover=$1,cover_version=cover_version+1 WHERE id=$2 AND owner=$3 RETURNING cover_version`, image, r.PathValue("id"), u.ID).Scan(&version)
}

func (s *server) editBook(w http.ResponseWriter, r *http.Request, u user) error {
	var input struct {
		Title, Author, Description, Language, Publisher, ISBN string
		Tags, Shelves                                         []string
		Favorite, Finished                                    bool
		Rating                                                int
	}
	if err := decode(w, r, &input); err != nil {
		return err
	}
	input.Title = strings.TrimSpace(input.Title)
	if input.Title == "" || input.Rating < 0 || input.Rating > 5 {
		return invalid("请填写书名和正确的评分")
	}
	var id string
	return s.db.QueryRow(r.Context(), `UPDATE books SET title=$1,author=$2,description=$3,language=$4,publisher=$5,isbn=$6,
		tags=coalesce($7,'{}'::text[]),shelves=coalesce($8,'{}'::text[]),favorite=$9,finished=$10,rating=$11 WHERE id=$12 AND owner=$13 RETURNING id`,
		input.Title, input.Author, input.Description, input.Language, input.Publisher, input.ISBN, input.Tags, input.Shelves, input.Favorite, input.Finished, input.Rating, r.PathValue("id"), u.ID).Scan(&id)
}

func (s *server) removeBook(w http.ResponseWriter, r *http.Request, u user) error {
	var id string
	if err := s.db.QueryRow(r.Context(), `DELETE FROM books WHERE id=$1 AND owner=$2 RETURNING id`, r.PathValue("id"), u.ID).Scan(&id); err != nil {
		return err
	}
	path := filepath.Join(s.dir, id)
	removeFile(path)
	removeFile(path + ".rendition")
	return nil
}

func removeFile(path string) {
	if err := os.Remove(path); err != nil && !os.IsNotExist(err) {
		log.Printf("清理原文件失败: %v", err)
	}
}

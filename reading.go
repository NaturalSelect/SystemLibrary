package main

import (
	"encoding/json"
	"net/http"
	"regexp"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

type position struct {
	Locator  string  `json:"locator"`
	Fraction float64 `json:"fraction"`
	Chapter  string  `json:"chapter"`
	Label    string  `json:"label"`
}

func (p position) valid() bool { return p.Locator != "" && p.Fraction >= 0 && p.Fraction <= 1 }

func (s *server) progress(w http.ResponseWriter, r *http.Request, u user) error {
	var update struct {
		Progress            position
		Base, Revision, Day string
		Seconds             int
	}
	if err := decode(w, r, &update); err != nil {
		return err
	}
	if !update.Progress.valid() || update.Revision == "" || len(update.Revision) > 100 || update.Seconds < 0 || update.Seconds > 86400 {
		return invalid("无效的阅读进度")
	}
	day, err := time.Parse(time.DateOnly, update.Day)
	if err != nil {
		return invalid("阅读日期无效")
	}
	id := r.PathValue("id")
	ctx := r.Context()
	return pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		var revision string
		if err := tx.QueryRow(ctx, `SELECT revision FROM books WHERE id=$1 AND owner=$2 FOR UPDATE`, id, u.ID).Scan(&revision); err != nil {
			return err
		}
		if revision == update.Revision {
			return nil
		}
		if revision != update.Base {
			return requestError{409, "其他设备已更新阅读进度"}
		}
		if _, err := tx.Exec(ctx, `UPDATE books SET progress=$1, revision=$2,last_read=now(),seconds=seconds+$3 WHERE id=$4`, update.Progress, update.Revision, update.Seconds, id); err != nil {
			return err
		}
		if update.Seconds == 0 {
			return nil
		}
		_, err := tx.Exec(ctx, `INSERT INTO reading_days(user_id,day,seconds) VALUES($1,$2,$3) ON CONFLICT(user_id,day) DO UPDATE SET seconds=reading_days.seconds+excluded.seconds`, u.ID, day, update.Seconds)
		return err
	})
}

func (s *server) marks(w http.ResponseWriter, r *http.Request, u user) error {
	var marks json.RawMessage
	err := s.db.QueryRow(r.Context(), `SELECT coalesce((SELECT json_agg(m ORDER BY created DESC) FROM marks m WHERE book=books.id),'[]') FROM books WHERE id=$1 AND owner=$2`, r.PathValue("id"), u.ID).Scan(&marks)
	if err != nil {
		return err
	}
	return reply(w, marks)
}

func (s *server) allMarks(w http.ResponseWriter, r *http.Request, u user) error {
	var result json.RawMessage
	err := s.db.QueryRow(r.Context(), `SELECT coalesce(json_agg(m ORDER BY m.created DESC),'[]') FROM marks m JOIN books b ON b.id=m.book WHERE b.owner=$1`, u.ID).Scan(&result)
	if err != nil {
		return err
	}
	return reply(w, result)
}

var colorPattern = regexp.MustCompile(`^#[0-9a-fA-F]{6}$`)
var markID = regexp.MustCompile(`^[a-zA-Z0-9_-]{1,100}$`)
var inkPage = regexp.MustCompile(`^page:[1-9][0-9]{0,6}$`)
var inkPoint = regexp.MustCompile(`^([0-9]{1,4}|10000),([0-9]{1,4}|10000)$`)

func validMark(id, locator, color, style string, tags []string) bool {
	if !markID.MatchString(id) || !colorPattern.MatchString(color) || len(tags) > 32 {
		return false
	}
	for _, tag := range tags {
		if len(tag) > 128 || strings.TrimSpace(tag) == "" {
			return false
		}
	}
	switch style {
	case "highlight", "underline", "strike", "wave":
		return true
	case "ink":
		page, path, ok := strings.Cut(locator, "#ink:")
		if !ok || !inkPage.MatchString(page) || len(path) > 50000 {
			return false
		}
		count := 0
		for point := range strings.SplitSeq(path, " ") {
			if !inkPoint.MatchString(point) {
				return false
			}
			count++
		}
		return count >= 2 && count <= 4000
	}
	return false
}

func (s *server) saveMark(w http.ResponseWriter, r *http.Request, u user) error {
	var mark struct {
		position
		Quote, Color, Note, Style string
		Tags                      []string
	}
	if err := decode(w, r, &mark); err != nil {
		return err
	}
	style := mark.Style
	if style == "" {
		style = "highlight"
	}
	if !mark.valid() || !validMark(r.PathValue("mark"), mark.Locator, mark.Color, style, mark.Tags) {
		return invalid("无效的标注、样式或标签")
	}
	var id string
	return s.db.QueryRow(r.Context(), `INSERT INTO marks(id,book,locator,fraction,chapter,quote,color,note,style,tags)
 SELECT $1,id,$2,$3,$4,$5,$6,$7,coalesce(nullif($10,''),'highlight'),coalesce($11::text[],'{}') FROM books WHERE id=$8 AND owner=$9
 ON CONFLICT(id) DO UPDATE SET color=excluded.color,note=excluded.note,style=coalesce(nullif($10,''),marks.style),tags=coalesce($11,marks.tags) WHERE marks.book=excluded.book RETURNING id`,
		r.PathValue("mark"), mark.Locator, mark.Fraction, mark.Chapter, mark.Quote, mark.Color, mark.Note, r.PathValue("id"), u.ID, mark.Style, mark.Tags).Scan(&id)
}

func (s *server) deleteMark(w http.ResponseWriter, r *http.Request, u user) error {
	_, err := s.db.Exec(r.Context(), `DELETE FROM marks USING books WHERE marks.id=$1 AND book=books.id AND books.id=$2 AND owner=$3`, r.PathValue("mark"), r.PathValue("id"), u.ID)
	return err
}

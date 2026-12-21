package importer

import (
	"bytes"
	"encoding/xml"
	"errors"
	"path"
	"strings"
)

func inspectCBZ(files archive) (Metadata, error) {
	if files["META-INF/container.xml"] != nil || files["mimetype"] != nil {
		return Metadata{}, errInvalid
	}
	var first, info string
	for name := range files {
		if strings.HasPrefix(name, ".") || strings.Contains(name, "/.") || strings.HasPrefix(name, "__MACOSX/") {
			continue
		}
		if strings.EqualFold(path.Base(name), "ComicInfo.xml") && (info == "" || name < info) {
			info = name
		}
		if imageName(name) && (first == "" || naturalLess(name, first)) {
			first = name
		}
	}
	if first == "" {
		return Metadata{}, errors.New("漫画压缩包中没有可识别的图片")
	}
	page, err := readEntry(files[first], maxCover)
	if err != nil {
		return Metadata{}, err
	}
	cover := coverImage(page)
	if cover == nil {
		return Metadata{}, errors.New("漫画首页不是有效的 JPEG、PNG 或 WebP 图片")
	}
	var m Metadata
	if info != "" {
		if b, err := readEntry(files[info], 512<<10); err == nil {
			m = comicInfo(b)
		}
	}
	m.Cover = cover
	return m, nil
}

func comicInfo(b []byte) Metadata {
	var m Metadata
	var text fieldText
	err := walkXML(bytes.NewReader(b), "ComicInfo", func(stack []xml.StartElement, tok xml.Token) {
		if len(stack) < 2 {
			return
		}
		text.collect(tok)
		if _, end := tok.(xml.EndElement); !end || len(stack) != 2 {
			return
		}
		v := text.take()
		switch stack[1].Name.Local {
		case "Title":
			m.Title = v
		case "Series":
			if m.Title == "" {
				m.Title = v
			}
		case "Writer":
			m.Author = v
		case "Summary":
			m.Description = description(v)
		case "LanguageISO":
			m.Language = v
		case "Publisher":
			m.Publisher = v
		case "ISBN", "GTIN":
			m.ISBN = isbn(v, stack[1].Name.Local == "ISBN")
		}
	})
	if err != nil {
		return Metadata{}
	}
	return m
}

// NOTE: Comparing significant lengths avoids integer overflow on long page numbers.
func naturalLess(a, b string) bool {
	x, y := strings.ToLower(a), strings.ToLower(b)
	for len(x) > 0 && len(y) > 0 {
		nx, ny := digitRun(x), digitRun(y)
		if nx > 0 && ny > 0 {
			s, t := strings.TrimLeft(x[:nx], "0"), strings.TrimLeft(y[:ny], "0")
			if len(s) != len(t) {
				return len(s) < len(t)
			}
			if s != t {
				return s < t
			}
			x, y = x[nx:], y[ny:]
		} else {
			if x[0] != y[0] {
				return x[0] < y[0]
			}
			x, y = x[1:], y[1:]
		}
	}
	if len(x) == len(y) {
		return a < b
	}
	return len(x) < len(y)
}

func digitRun(s string) int {
	i := 0
	for i < len(s) && s[i] >= '0' && s[i] <= '9' {
		i++
	}
	return i
}

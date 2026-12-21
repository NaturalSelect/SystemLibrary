package importer

import (
	"bytes"
	"encoding/xml"
	"errors"
	"io/fs"
	"net/url"
	"path"
	"strings"

	"golang.org/x/net/html"
)

func inspectEPUB(files archive) (Metadata, error) {
	if f := files["mimetype"]; f != nil {
		data, err := readEntry(f, 128)
		if err != nil || string(bytes.TrimSpace(data)) != "application/epub+zip" {
			return Metadata{}, errInvalid
		}
	}
	container, err := readEntry(files["META-INF/container.xml"], 256<<10)
	if err != nil {
		return Metadata{}, errors.New("EPUB 缺少有效的容器信息")
	}
	var opf string
	err = walkXML(bytes.NewReader(container), "container", func(stack []xml.StartElement, tok xml.Token) {
		e, start := tok.(xml.StartElement)
		if !start || opf != "" || len(stack) != 3 || stack[1].Name.Local != "rootfiles" || e.Name.Local != "rootfile" {
			return
		}
		if mime := attr(e, "media-type"); mime != "" && mime != "application/oebps-package+xml" {
			return
		}
		name := attr(e, "full-path")
		if files[name] == nil {
			name = resolve("", name)
		}
		if files[name] != nil {
			opf = name
		}
	})
	if err != nil || opf == "" {
		return Metadata{}, errors.New("EPUB 容器信息错误或找不到 OPF 文件")
	}
	data, err := readEntry(files[opf], 4<<20)
	if err != nil {
		return Metadata{}, err
	}
	m, covers, err := parseOPF(data)
	if err != nil {
		return Metadata{}, err
	}
	for _, ref := range covers {
		if name := resolve(opf, ref); files[name] != nil {
			m.Cover = epubCover(files, name)
			break
		}
	}
	return m, nil
}

func parseOPF(data []byte) (Metadata, []string, error) {
	var m Metadata
	var text fieldText
	var hasMetadata bool
	var coverID, cover, guide, fallback string
	items := make(map[string]string)
	err := walkXML(bytes.NewReader(data), "package", func(stack []xml.StartElement, tok xml.Token) {
		if len(stack) == 2 && stack[1].Name.Local == "metadata" {
			hasMetadata = true
		}
		if len(stack) < 3 {
			return
		}
		e := stack[2]
		switch stack[1].Name.Local {
		case "metadata":
			text.collect(tok)
			if _, end := tok.(xml.EndElement); !end || len(stack) != 3 {
				return
			}
			v := text.take()
			switch e.Name.Local {
			case "title":
				if m.Title == "" {
					m.Title = v
				}
			case "creator":
				addAuthor(&m, v)
			case "description":
				if m.Description == "" {
					m.Description = description(v)
				}
			case "language":
				if m.Language == "" {
					m.Language = v
				}
			case "publisher":
				if m.Publisher == "" {
					m.Publisher = v
				}
			case "identifier":
				explicit := strings.EqualFold(attr(e, "scheme"), "ISBN") || strings.HasPrefix(strings.ToLower(v), "urn:isbn:")
				if explicit || m.ISBN == "" {
					m.ISBN = isbn(v, explicit)
				}
			case "meta":
				if strings.EqualFold(attr(e, "name"), "cover") {
					coverID = attr(e, "content")
				}
			}
		case "manifest":
			if _, start := tok.(xml.StartElement); !start || len(stack) != 3 || e.Name.Local != "item" {
				return
			}
			id, href := attr(e, "id"), attr(e, "href")
			if id != "" {
				items[id] = href
			}
			for prop := range strings.FieldsSeq(attr(e, "properties")) {
				if prop == "cover-image" && cover == "" {
					cover = href
				}
			}
			if fallback == "" && imageName(href) {
				base := strings.TrimSuffix(path.Base(href), path.Ext(href))
				if strings.EqualFold(base, "cover") || strings.EqualFold(id, "cover") || strings.EqualFold(id, "cover-image") {
					fallback = href
				}
			}
		case "guide":
			if _, start := tok.(xml.StartElement); start && len(stack) == 3 && e.Name.Local == "reference" && strings.EqualFold(attr(e, "type"), "cover") {
				guide = attr(e, "href")
			}
		}
	})
	if err != nil || !hasMetadata {
		return Metadata{}, nil, errors.New("EPUB 的 OPF 元数据无效")
	}
	return m, []string{cover, items[coverID], guide, fallback}, nil
}

// NOTE: References may cross sibling directories but must stay inside the archive.
func resolve(base, ref string) string {
	u, err := url.Parse(ref)
	if err != nil || u.IsAbs() || u.Host != "" || u.Path == "" || path.IsAbs(u.Path) || strings.ContainsAny(u.Path, "\\:\x00") {
		return ""
	}
	name := path.Join(path.Dir(base), u.Path)
	if !fs.ValidPath(name) {
		return ""
	}
	return name
}

func epubCover(files archive, name string) []byte {
	// NOTE: An EPUB 2 guide may reference a wrapper page instead of the bitmap.
	switch strings.ToLower(path.Ext(name)) {
	case ".html", ".htm", ".xhtml", ".svg":
		page, err := readEntry(files[name], 1<<20)
		if err != nil {
			return nil
		}
		name = resolve(name, firstImage(page))
	}
	data, err := readEntry(files[name], maxCover)
	if err != nil {
		return nil
	}
	return coverImage(data)
}

func firstImage(page []byte) string {
	z := html.NewTokenizer(bytes.NewReader(page))
	for {
		switch z.Next() {
		case html.ErrorToken:
			return ""
		case html.StartTagToken, html.SelfClosingTagToken:
			tag, more := z.TagName()
			if string(tag) != "img" && string(tag) != "image" {
				continue
			}
			for more {
				key, value, next := z.TagAttr()
				switch string(key) {
				case "src", "href", "xlink:href":
					return string(value)
				}
				more = next
			}
		}
	}
}

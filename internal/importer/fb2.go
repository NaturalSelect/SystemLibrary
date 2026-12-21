package importer

import (
	"encoding/base64"
	"encoding/xml"
	"io"
	"strings"
)

func inspectFB2(src io.Reader) (Metadata, error) {
	var m Metadata
	var text fieldText
	var first, middle, last, nickname string
	var coverID string
	var encoded []byte
	var wantCover, hasTitleInfo bool
	err := walkXML(src, "FictionBook", func(stack []xml.StartElement, tok xml.Token) {
		if len(stack) == 2 && stack[1].Name.Local == "binary" {
			// NOTE: FictionBook places binaries after the description and body.
			switch t := tok.(type) {
			case xml.StartElement:
				wantCover = m.Cover == nil && coverID != "" && attr(t, "id") == coverID
			case xml.CharData:
				if wantCover {
					for _, c := range t {
						if c == ' ' || c == '\t' || c == '\r' || c == '\n' {
							continue
						}
						if len(encoded) >= base64.StdEncoding.EncodedLen(maxCover) {
							wantCover = false
							break
						}
						encoded = append(encoded, c)
					}
				}
			case xml.EndElement:
				if wantCover {
					data, err := base64.StdEncoding.AppendDecode(nil, encoded)
					if err == nil {
						m.Cover = coverImage(data)
					}
				}
				encoded = nil
			}
			return
		}
		if len(stack) < 3 || stack[1].Name.Local != "description" {
			return
		}
		section := stack[2].Name.Local
		if section == "title-info" {
			hasTitleInfo = true
		}
		if len(stack) < 4 {
			return
		}
		field := stack[3].Name.Local
		if section == "title-info" && field == "coverpage" && coverID == "" {
			if e, start := tok.(xml.StartElement); start && len(stack) == 5 && e.Name.Local == "image" {
				coverID = strings.TrimPrefix(attr(e, "href"), "#")
			}
		}
		text.collect(tok)
		if _, end := tok.(xml.EndElement); !end {
			return
		}
		if section == "title-info" && field == "author" && len(stack) == 5 {
			v := text.take()
			switch stack[4].Name.Local {
			case "first-name":
				first = v
			case "middle-name":
				middle = v
			case "last-name":
				last = v
			case "nickname":
				nickname = v
			}
		}
		if len(stack) != 4 {
			return
		}
		v := text.take()
		switch section {
		case "title-info":
			switch field {
			case "book-title":
				m.Title = v
			case "lang":
				m.Language = v
			case "annotation":
				m.Description = description(v)
			case "author":
				name := clean(first + " " + middle + " " + last)
				if name == "" {
					name = nickname
				}
				addAuthor(&m, name)
				first, middle, last, nickname = "", "", "", ""
			}
		case "publish-info":
			switch field {
			case "publisher":
				m.Publisher = v
			case "isbn":
				m.ISBN = isbn(v, true)
			}
		}
	})
	if err != nil || !hasTitleInfo {
		return Metadata{}, errInvalid
	}
	return m, nil
}

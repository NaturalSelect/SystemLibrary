package importer

import (
	"bufio"
	"bytes"
	"encoding/base64"
	"html"
	"io"
	"net/http"
	"os"
	"strings"
	"unicode/utf8"

	xhtml "golang.org/x/net/html"
	"golang.org/x/net/html/charset"
	"golang.org/x/text/encoding/simplifiedchinese"
)

const maxDocument = 64 << 20

// NOTE: Source markup, URLs and CSS must never reach the reading copy.
type document struct {
	Metadata
	out     *bufio.Writer
	err     error
	bytes   int
	tags    int
	visible bool
}

func renderDocument(f *os.File, size int64, format string, dst io.Writer) (Metadata, error) {
	d := &document{out: bufio.NewWriter(dst)}
	d.write(`<!doctype html><html><head><meta charset="utf-8"></head><body>`)
	var err error
	switch format {
	case "docx", "pptx":
		var files archive
		files, err = openArchive(f, size)
		if err == nil {
			err = d.office(files, format)
		}
	default:
		if size > 32<<20 {
			return Metadata{}, errSize
		}
		data := make([]byte, size)
		if _, err = io.ReadFull(f, data); err != nil {
			return Metadata{}, errRead
		}
		if format == "rtf" {
			err = d.rtf(data)
		} else {
			err = d.html(data)
		}
	}
	if err != nil {
		return Metadata{}, err
	}
	d.write("</body></html>")
	if d.err != nil {
		return Metadata{}, d.err
	}
	if !d.visible {
		return Metadata{}, errInvalid
	}
	if d.out.Flush() != nil {
		return Metadata{}, errRead
	}
	return d.Metadata, nil
}

func (d *document) write(s string) {
	if d.err != nil {
		return
	}
	d.bytes += len(s)
	if strings.HasPrefix(s, "<") {
		d.tags++
	}
	if d.bytes > maxDocument || d.tags > 300_000 {
		d.err = errSize
		return
	}
	if _, err := d.out.WriteString(s); err != nil {
		d.err = errRead
	}
}

func (d *document) text(s string) {
	if strings.TrimSpace(s) != "" {
		d.visible = true
	}
	// NOTE: Chunked escaping bounds memory even for long runs of ampersands.
	for len(s) > 0 && d.err == nil {
		n := min(32<<10, len(s))
		d.write(html.EscapeString(s[:n]))
		s = s[n:]
	}
}

func (d *document) image(data []byte) bool {
	if d.err != nil || coverImage(data) == nil {
		return false
	}
	if d.Cover == nil {
		d.Cover = data
	}
	d.visible = true
	d.write(`<img src="data:` + http.DetectContentType(data) + `;base64,`)
	d.bytes += base64.StdEncoding.EncodedLen(len(data))
	if d.bytes > maxDocument {
		d.err = errSize
		return false
	}
	enc := base64.NewEncoder(base64.StdEncoding, d.out)
	if _, err := enc.Write(data); err != nil || enc.Close() != nil {
		d.err = errRead
	}
	d.write(`" alt="">`)
	return true
}

// NOTE: A token large enough for an image could otherwise allocate millions of tiny attributes.
type htmlInput struct {
	io.Reader
	separators int
}

func (r *htmlInput) Read(p []byte) (int, error) {
	n, err := r.Reader.Read(p[:min(len(p), 4096)])
	for _, b := range p[:n] {
		switch b {
		case ' ', '\n', '\r', '\t', '\f', '/', '=':
			r.separators++
		}
	}
	if r.separators > 512<<10 {
		return 0, errSize
	}
	return n, err
}

func (d *document) html(data []byte) error {
	enc, name, certain := charset.DetermineEncoding(data, "")
	var src io.Reader = bytes.NewReader(data)
	if !certain && name == "windows-1252" && !bytes.Contains(bytes.ToLower(data[:min(len(data), 1024)]), []byte("charset")) {
		if !utf8.Valid(data) {
			src = simplifiedchinese.GB18030.NewDecoder().Reader(src)
		}
	} else {
		src = enc.NewDecoder().Reader(src)
	}
	input := &htmlInput{Reader: src}
	z := xhtml.NewTokenizer(input)
	z.SetMaxBuf(18 << 20)
	var skip string
	var title, heading, markup bool
	var firstHeading string
	var stack []string
	for n := 0; n < 500_000 && d.err == nil; n++ {
		input.separators = 0
		typ := z.Next()
		if typ == xhtml.ErrorToken {
			if z.Err() != io.EOF || !markup {
				return errInvalid
			}
			if d.Title == "" {
				d.Title = firstHeading
			}
			return nil
		}
		if typ == xhtml.TextToken && skip == "" {
			s := strings.TrimPrefix(string(z.Text()), "\ufeff")
			if title {
				d.Title = clean(s)
			} else {
				if heading && firstHeading == "" {
					firstHeading = clean(s)
				}
				d.text(s)
			}
			continue
		}
		if typ != xhtml.StartTagToken && typ != xhtml.EndTagToken && typ != xhtml.SelfClosingTagToken {
			continue
		}
		tag, more := z.TagName()
		t := string(tag)
		end := typ == xhtml.EndTagToken
		if skip != "" {
			if end && skip == t {
				skip = ""
			}
			continue
		}
		switch t {
		case "script", "style", "iframe", "object", "svg", "math", "template", "noscript", "textarea":
			if typ == xhtml.StartTagToken {
				skip = t
			}
		case "title":
			title = typ == xhtml.StartTagToken
		case "html", "meta", "img":
			if end {
				continue
			}
			var name, content, src, alt string
			for more {
				key, val, next := z.TagAttr()
				more = next
				switch string(key) {
				case "name":
					name = strings.ToLower(clean(string(val)))
				case "content":
					content = clean(string(val))
				case "src":
					src = strings.TrimSpace(string(val))
				case "alt":
					alt = clean(string(val))
				case "lang", "xml:lang":
					d.Language = clean(string(val))
				}
			}
			switch t {
			case "meta":
				switch name {
				case "author", "dc.creator":
					addAuthor(&d.Metadata, content)
				case "description", "dc.description":
					d.Description = description(content)
				}
			case "img":
				prefix, b64, _ := strings.Cut(src, ",")
				if len(prefix) < 64 && strings.HasPrefix(strings.ToLower(prefix), "data:image/") &&
					strings.HasSuffix(strings.ToLower(prefix), ";base64") && len(b64) <= 16<<20 {
					if b, err := base64.StdEncoding.DecodeString(b64); err == nil && d.image(b) {
						markup = true
						continue
					}
				}
				d.text(alt)
			case "html":
				markup = true
			}
		case "body":
			markup = true
		case "br", "hr":
			if !end {
				d.write("<" + t + ">")
			}
		case "article", "section", "div", "p", "h1", "h2", "h3", "h4", "h5", "h6",
			"strong", "b", "em", "i", "u", "s", "del", "sub", "sup", "small", "mark", "span",
			"blockquote", "pre", "code", "ol", "ul", "li", "dl", "dt", "dd", "ruby", "rt", "rp",
			"table", "thead", "tbody", "tfoot", "tr", "th", "td", "caption", "figure", "figcaption":
			markup = true
			if t == "h1" {
				heading = !end
			}
			if end {
				for i := len(stack) - 1; i >= 0; i-- {
					if stack[i] == t {
						stack = stack[:i]
						d.write("</" + t + ">")
						break
					}
				}
			} else if typ != xhtml.SelfClosingTagToken {
				// NOTE: HTML permits omitting some end tags (notably <p> and <li>).
				if n := len(stack); n > 0 && stack[n-1] == t && (t == "p" || t == "li" || t == "td" || t == "tr") {
					stack = stack[:n-1]
					d.write("</" + t + ">")
				}
				if len(stack) >= 128 {
					return errSize
				}
				stack = append(stack, t)
				d.write("<" + t + ">")
			}
		}
	}
	return errSize
}

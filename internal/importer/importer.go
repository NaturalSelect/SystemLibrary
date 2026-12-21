package importer

import (
	"errors"
	"io"
	"os"
	"regexp"
	"strings"
	"unicode"
	"unicode/utf8"

	"golang.org/x/net/html"
)

type Metadata struct {
	Title, Author, Description, Language, Publisher, ISBN string
	Cover                                                 []byte
}

const (
	maxBook  = 512 << 20
	maxCover = 12 << 20
	maxField = 32 << 10
)

var (
	errRead      = errors.New("无法读取电子书文件")
	errSize      = errors.New("电子书文件过大，无法安全处理")
	errEncrypted = errors.New("不支持加密或带有 DRM 保护的电子书")
	errInvalid   = errors.New("电子书格式不符或文件已损坏")
)

func Supported(format string) bool {
	switch format {
	case "epub", "txt", "md", "mobi", "azw", "azw3", "fb2", "pdf", "cbz", "djvu", "djv":
		return true
	default:
		return RenditionFormat(format) != ""
	}
}

func RenditionFormat(format string) string {
	switch format {
	case "html", "htm", "xhtml", "docx", "pptx", "rtf":
		return "html"
	case "cbr", "cb7", "cbt":
		return "cbz"
	}
	return ""
}

func Inspect(filename string, format string) (Metadata, error) {
	return Import(filename, format, io.Discard)
}

// NOTE: Reading copies may contain partial output on error.
func Import(filename, format string, rendition io.Writer) (Metadata, error) {
	f, err := os.Open(filename)
	if err != nil {
		return Metadata{}, errRead
	}
	defer func() { _ = f.Close() }()
	info, err := f.Stat()
	if err != nil || !info.Mode().IsRegular() {
		return Metadata{}, errRead
	}
	size := info.Size()
	if size == 0 {
		return Metadata{}, errors.New("电子书文件为空")
	}
	if size > maxBook {
		return Metadata{}, errSize
	}

	switch RenditionFormat(format) {
	case "html":
		return renderDocument(f, size, format, rendition)
	case "cbz":
		return renderComic(f, size, format, rendition)
	}

	switch format {
	case "epub", "cbz":
		files, err := openArchive(f, size)
		if err != nil {
			return Metadata{}, err
		}
		if format == "epub" {
			return inspectEPUB(files)
		}
		return inspectCBZ(files)
	case "mobi", "azw", "azw3":
		return inspectMOBI(f, size)
	case "fb2":
		if size > 32<<20 {
			return Metadata{}, errSize
		}
		return inspectFB2(io.LimitReader(f, size))
	case "pdf":
		return Metadata{}, checkPDF(f, size)
	case "djvu", "djv":
		return inspectDjvu(f, size)
	case "txt", "md":
		return inspectText(f, size, format)
	default:
		return Metadata{}, errors.New("不支持的电子书格式")
	}
}

func clean(s string) string {
	if len(s) > maxField {
		s = s[:maxField]
	}
	return strings.Join(strings.FieldsFunc(s, func(r rune) bool {
		return unicode.IsSpace(r) || unicode.IsControl(r) || r == utf8.RuneError
	}), " ")
}

func addAuthor(m *Metadata, author string) {
	const maxAuthors = 4096
	if author == "" || len(m.Author)+len(author) > maxAuthors {
		return
	}
	if m.Author == "" {
		m.Author = author
	} else {
		m.Author += ", " + author
	}
}

// NOTE: Descriptions often contain escaped HTML or CDATA.
func description(s string) string {
	if !strings.ContainsAny(s, "<&") {
		return clean(s)
	}
	z := html.NewTokenizer(strings.NewReader(s))
	var text strings.Builder
	for {
		switch z.Next() {
		case html.ErrorToken:
			return clean(text.String())
		case html.TextToken:
			text.Write(z.Text())
		case html.StartTagToken, html.EndTagToken, html.SelfClosingTagToken:
			name, _ := z.TagName()
			switch string(name) {
			case "br", "p", "div":
				text.WriteByte(' ')
			}
		}
	}
}

var isbnPattern = regexp.MustCompile(`^([0-9]{9}[0-9Xx]|97[89][0-9]{10})$`)

func isbn(value string, explicit bool) string {
	s := strings.TrimSpace(value)
	for _, prefix := range []string{"urn:isbn:", "isbn:", "isbn "} {
		if len(s) >= len(prefix) && strings.EqualFold(s[:len(prefix)], prefix) {
			s = strings.TrimSpace(s[len(prefix):])
			explicit = true
			break
		}
	}
	if explicit {
		return s
	}
	// NOTE: Unlabelled identifiers may be UUIDs or ASINs.
	digits := strings.ReplaceAll(strings.ReplaceAll(s, "-", ""), " ", "")
	if isbnPattern.MatchString(digits) {
		return s
	}
	return ""
}

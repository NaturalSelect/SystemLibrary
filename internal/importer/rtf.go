package importer

import (
	"bytes"
	"strconv"
	"strings"
	"unicode/utf16"
	"unicode/utf8"

	"golang.org/x/net/html/charset"
)

type rtfGroup struct {
	style textStyle
	dest  string
	uc    int
	page  int
	level int
}

func hexDigit(b byte) int {
	switch {
	case b >= '0' && b <= '9':
		return int(b - '0')
	case b >= 'A' && b <= 'F':
		return 10 + int(b-'A')
	case b >= 'a' && b <= 'f':
		return 10 + int(b-'a')
	}
	return -1
}

func rtfText(b []byte, page int) string {
	if page == 65001 || (page == 0 && utf8.Valid(b)) {
		return strings.ToValidUTF8(string(b), "�")
	}
	label := "windows-" + strconv.Itoa(page)
	switch page {
	case 936, 54936:
		label = "gb18030"
	case 950:
		label = "big5"
	case 932:
		label = "shift_jis"
	case 949:
		label = "euc-kr"
	}
	enc, _ := charset.Lookup(label)
	if enc == nil {
		enc, _ = charset.Lookup("windows-1252")
	}
	s, _ := enc.NewDecoder().String(string(b))
	return s
}

// NOTE: Multibyte code pages require decoding whole runs, not single escapes.
func (d *document) rtf(data []byte) error {
	data = bytes.TrimSpace(bytes.TrimPrefix(data, []byte("\xef\xbb\xbf")))
	if !bytes.HasPrefix(data, []byte(`{\rtf1`)) {
		return errInvalid
	}
	g := rtfGroup{uc: 1}
	var groups []rtfGroup
	var run, picture []byte
	var field strings.Builder
	var skip, pictDepth int
	var high rune
	nibble := -1
	var paragraph string
	begin := func() {
		if paragraph == "" {
			paragraph = "p"
			if g.level != 0 {
				paragraph = "h" + strconv.Itoa(g.level)
			}
			d.write("<" + paragraph + ">")
		}
	}
	end := func() {
		if paragraph != "" {
			d.write("</" + paragraph + ">")
			paragraph = ""
		}
	}
	text := func(s string) {
		switch g.dest {
		case "":
			begin()
			d.styled(s, g.style)
		case "title", "author", "comment":
			if field.Len() < maxField {
				field.WriteString(s)
			}
		}
	}
	flush := func() {
		if len(run) > 0 {
			text(rtfText(run, g.page))
			run = run[:0]
		}
	}
	literal := func(c byte) {
		if skip > 0 {
			skip--
			return
		}
		switch g.dest {
		case "skip", "info":
		case "pict":
			if digit := hexDigit(c); digit >= 0 {
				if nibble == -1 {
					nibble = digit
				} else {
					picture = append(picture, byte(nibble*16+digit))
					nibble = -1
				}
			}
		default:
			run = append(run, c)
		}
	}
	for i := 0; i < len(data); {
		if d.err != nil {
			return d.err
		}
		if len(picture) > maxCover {
			return errSize
		}
		c := data[i]
		i++
		switch c {
		case '\r', '\n':
			continue
		case '{':
			flush()
			skip = 0
			if len(groups) >= 128 {
				return errSize
			}
			groups = append(groups, g)
		case '}':
			flush()
			skip = 0
			n := len(groups)
			if n == 0 || n == 1 && i != len(data) {
				return errInvalid
			}
			if n == pictDepth {
				begin()
				d.image(picture)
				picture, pictDepth, nibble = nil, 0, -1
			}
			if g.dest != groups[n-1].dest {
				switch g.dest {
				case "title":
					d.Title = clean(field.String())
				case "author":
					d.Author = clean(field.String())
				case "comment":
					d.Description = clean(field.String())
				}
			}
			g, groups = groups[n-1], groups[:n-1]
		case '\\':
			if i == len(data) {
				return errInvalid
			}
			start := i
			for i < len(data) && ((data[i] >= 'a' && data[i] <= 'z') || (data[i] >= 'A' && data[i] <= 'Z')) {
				i++
			}
			if i == start {
				sym := data[i]
				i++
				switch sym {
				case '\\', '{', '}':
					literal(sym)
				case '\'':
					if i+2 > len(data) || hexDigit(data[i]) < 0 || hexDigit(data[i+1]) < 0 {
						return errInvalid
					}
					literal(byte(hexDigit(data[i])*16 + hexDigit(data[i+1])))
					i += 2
				case '*':
					flush()
					// NOTE: Word often puts the high-resolution image in this optional group.
					if !bytes.HasPrefix(data[i:], []byte(`\shppict`)) {
						g.dest = "skip"
					}
				case '~':
					literal(' ')
				case '_':
					literal('-')
				}
				continue
			}
			flush()
			word := string(data[start:i])
			start = i
			if i < len(data) && data[i] == '-' {
				i++
			}
			for i < len(data) && data[i] >= '0' && data[i] <= '9' {
				i++
			}
			n := 1
			if i != start {
				v, err := strconv.ParseInt(string(data[start:i]), 10, 32)
				if err != nil {
					return errInvalid
				}
				n = int(v)
			}
			if len(word) > 64 {
				return errInvalid
			}
			if i < len(data) && data[i] == ' ' {
				i++
			}
			if word == "bin" {
				if n < 0 || n > len(data)-i || n > maxCover {
					return errInvalid
				}
				if g.dest == "pict" {
					picture = append(picture, data[i:i+n]...)
				}
				i += n
				continue
			}
			if g.dest == "skip" || g.dest == "pict" {
				continue
			}
			switch word {
			case "fonttbl", "colortbl", "stylesheet", "filetbl", "listtable", "listoverridetable", "object", "fldinst", "header", "footer", "datastore", "nonshppict", "xmlnstbl", "generator":
				g.dest = "skip"
			case "info":
				g.dest = "info"
			case "title", "author", "comment":
				if g.dest == "info" {
					g.dest = word
					field.Reset()
				}
			case "pict":
				if g.dest == "" {
					g.dest, pictDepth = "pict", len(groups)
				}
			case "ansicpg":
				g.page = n
			case "uc":
				if n < 0 || n > 255 {
					return errInvalid
				}
				g.uc = n
			case "u":
				r := rune(uint16(n))
				skip = g.uc
				if r >= 0xd800 && r <= 0xdbff {
					high = r
					continue
				}
				if high != 0 && utf16.IsSurrogate(r) {
					r = utf16.DecodeRune(high, r)
				}
				high = 0
				text(string(r))
			case "pard":
				g.level = 0
			case "outlinelevel":
				g.level = 0
				if n >= 0 && n < 6 {
					g.level = n + 1
				}
			case "plain":
				g.style = textStyle{}
			case "b":
				g.style.bold = n != 0
			case "i":
				g.style.italic = n != 0
			case "ul", "ulnone":
				g.style.underline = word == "ul" && n != 0
			case "par", "page", "sect", "row":
				if g.dest == "" {
					end()
				}
			case "line":
				if g.dest == "" {
					begin()
					d.write("<br>")
				}
			case "cell", "tab":
				text("\u2003")
			case "emdash", "endash", "bullet", "lquote", "rquote", "ldblquote", "rdblquote":
				text(map[string]string{"emdash": "—", "endash": "–", "bullet": "•", "lquote": "‘", "rquote": "’", "ldblquote": "“", "rdblquote": "”"}[word])
			}
		default:
			literal(c)
		}
	}
	if len(groups) != 0 {
		return errInvalid
	}
	end()
	return nil
}

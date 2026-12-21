package importer

import (
	"bufio"
	"bytes"
	"encoding/xml"
	"io"
	"strings"

	"golang.org/x/net/html/charset"
	"golang.org/x/text/encoding/unicode"
)

// NOTE: encoding/xml buffers every attribute before returning a token.
type xmlInput struct {
	io.Reader
	bytesLeft, equalsLeft int
}

func (r *xmlInput) Read(p []byte) (int, error) {
	n, err := r.Reader.Read(p)
	r.bytesLeft -= n
	r.equalsLeft -= bytes.Count(p[:n], []byte{'='})
	if r.bytesLeft < 0 || r.equalsLeft < 0 {
		return 0, errInvalid
	}
	return n, err
}

func walkXML(src io.Reader, root string, visit func([]xml.StartElement, xml.Token)) error {
	br := bufio.NewReader(src)
	bom, _ := br.Peek(3)
	utf16 := bytes.HasPrefix(bom, []byte{0xff, 0xfe}) || bytes.HasPrefix(bom, []byte{0xfe, 0xff})
	src = br
	if utf16 {
		src = unicode.UTF16(unicode.LittleEndian, unicode.ExpectBOM).NewDecoder().Reader(br)
	} else if bytes.Equal(bom, []byte{0xef, 0xbb, 0xbf}) {
		_, _ = br.Discard(3)
	}
	input := &xmlInput{Reader: src}
	d := xml.NewDecoder(input)
	d.Entity = xml.HTMLEntity
	d.CharsetReader = func(label string, r io.Reader) (io.Reader, error) {
		if utf16 && strings.HasPrefix(strings.ToLower(label), "utf-16") {
			return r, nil
		}
		return charset.NewReaderLabel(label, r)
	}
	var stack []xml.StartElement
	var seen, declaration bool
	for i := 0; i < 2_000_000; i++ {
		input.bytesLeft, input.equalsLeft = 2<<20, 8192
		if root == "FictionBook" && len(stack) == 2 && stack[1].Name.Local == "binary" {
			input.bytesLeft = 20 << 20 // NOTE: Allow for Base64 expansion and line breaks.
		}
		tok, err := d.Token()
		if err == io.EOF && seen && len(stack) == 0 {
			return nil
		}
		if err != nil {
			return errInvalid
		}
		switch t := tok.(type) {
		case xml.ProcInst:
			if t.Target == "xml" {
				if seen || declaration {
					return errInvalid
				}
				declaration = true
			}
		case xml.StartElement:
			if len(stack) == 0 {
				if seen || t.Name.Local != root {
					return errInvalid
				}
				seen = true
			}
			if len(stack) >= 128 || len(t.Attr) > 256 {
				return errInvalid
			}
			stack = append(stack, t)
			visit(stack, t)
		case xml.EndElement:
			visit(stack, t)
			stack = stack[:len(stack)-1]
		case xml.CharData:
			if len(stack) != 0 {
				visit(stack, t)
			} else if len(bytes.TrimSpace(t)) != 0 {
				return errInvalid
			}
		}
	}
	return errInvalid
}

func attr(e xml.StartElement, name string) string {
	for _, a := range e.Attr {
		if a.Name.Local == name {
			return strings.TrimSpace(a.Value)
		}
	}
	return ""
}

type fieldText struct{ strings.Builder }

func (s *fieldText) collect(tok xml.Token) {
	if s.Len() >= maxField {
		return
	}
	switch t := tok.(type) {
	case xml.CharData:
		s.Write(t[:min(len(t), maxField-s.Len())])
	case xml.EndElement:
		switch t.Name.Local {
		case "p", "br", "div", "empty-line":
			s.WriteByte(' ')
		}
	}
}

func (s *fieldText) take() string {
	v := clean(s.String())
	s.Reset()
	return v
}

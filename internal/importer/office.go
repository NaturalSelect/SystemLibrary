package importer

import (
	"bytes"
	"encoding/xml"
	"path"
	"slices"
	"strconv"
	"strings"
)

// NOTE: Repeated relationships to the same part still count against the read budget.
type officePackage struct {
	files archive
	left  uint64
}

func (p *officePackage) read(name string, limit int) ([]byte, error) {
	f := p.files[name]
	if f == nil || f.UncompressedSize64 > p.left {
		return nil, errArchive
	}
	p.left -= f.UncompressedSize64
	return readEntry(f, limit)
}

func (p *officePackage) relationships(part string) (map[string]string, error) {
	name := path.Join(path.Dir(part), "_rels", path.Base(part)+".rels")
	if p.files[name] == nil {
		return nil, nil
	}
	data, err := p.read(name, 2<<20)
	if err != nil {
		return nil, err
	}
	rels := make(map[string]string)
	err = walkXML(bytes.NewReader(data), "Relationships", func(_ []xml.StartElement, tok xml.Token) {
		e, ok := tok.(xml.StartElement)
		if !ok || e.Name.Local != "Relationship" || strings.EqualFold(attr(e, "TargetMode"), "External") {
			return
		}
		id, target := attr(e, "Id"), attr(e, "Target")
		base := part
		if strings.HasPrefix(target, "/") {
			base, target = "", target[1:]
		}
		if name := resolve(base, target); id != "" && p.files[name] != nil {
			rels[id] = name
		}
	})
	return rels, err
}

func (p *officePackage) slides() ([]string, error) {
	const part = "ppt/presentation.xml"
	var slides []string
	if p.files[part] != nil {
		rels, err := p.relationships(part)
		if err != nil {
			return nil, err
		}
		data, err := p.read(part, 4<<20)
		if err != nil {
			return nil, err
		}
		err = walkXML(bytes.NewReader(data), "presentation", func(_ []xml.StartElement, tok xml.Token) {
			e, ok := tok.(xml.StartElement)
			if !ok || e.Name.Local != "sldId" {
				return
			}
			// NOTE: Both the numeric slide id and the relationship id are named "id".
			for _, a := range e.Attr {
				if name := rels[a.Value]; a.Name.Local == "id" && a.Name.Space != "" && name != "" {
					slides = append(slides, name)
				}
			}
		})
		if err != nil {
			return nil, err
		}
	}
	if len(slides) == 0 {
		for name := range p.files {
			if path.Dir(name) == "ppt/slides" && strings.HasPrefix(path.Base(name), "slide") && path.Ext(name) == ".xml" {
				slides = append(slides, name)
			}
		}
		slices.SortFunc(slides, func(a, b string) int {
			if a == b {
				return 0
			}
			if naturalLess(a, b) {
				return -1
			}
			return 1
		})
	}
	if len(slides) == 0 || len(slides) > 4096 {
		return nil, errInvalid
	}
	return slides, nil
}

func (d *document) office(files archive, format string) error {
	p := &officePackage{files: files, left: 128 << 20}
	if files["docProps/core.xml"] != nil {
		b, err := p.read("docProps/core.xml", 1<<20)
		if err != nil {
			return err
		}
		var field fieldText
		err = walkXML(bytes.NewReader(b), "coreProperties", func(stack []xml.StartElement, tok xml.Token) {
			if len(stack) != 2 {
				return
			}
			field.collect(tok)
			if e, ok := tok.(xml.EndElement); ok {
				v := field.take()
				switch e.Name.Local {
				case "title":
					d.Title = v
				case "creator":
					d.Author = v
				case "description":
					d.Description = description(v)
				case "language":
					d.Language = v
				}
			}
		})
		if err != nil {
			return err
		}
	}
	if format == "docx" {
		return d.officePart(p, "word/document.xml", "document")
	}
	slides, err := p.slides()
	if err != nil {
		return err
	}
	for i, name := range slides {
		d.write("<h1>第 " + strconv.Itoa(i+1) + " 页</h1>")
		if err := d.officePart(p, name, "sld"); err != nil {
			return err
		}
	}
	return nil
}

type textStyle struct{ bold, italic, underline bool }

func (d *document) styled(s string, style textStyle) {
	if style.bold {
		d.write("<strong>")
	}
	if style.italic {
		d.write("<em>")
	}
	if style.underline {
		d.write("<u>")
	}
	d.text(s)
	if style.underline {
		d.write("</u>")
	}
	if style.italic {
		d.write("</em>")
	}
	if style.bold {
		d.write("</strong>")
	}
}

func enabled(v string) bool { return v != "false" && v != "0" && v != "none" && v != "off" }

func (d *document) officePart(p *officePackage, part, root string) error {
	rels, err := p.relationships(part)
	if err != nil {
		return err
	}
	data, err := p.read(part, 32<<20)
	if err != nil {
		return err
	}
	var style textStyle
	var paragraph string
	var open, bullet bool
	start := func() {
		if paragraph != "" && !open {
			d.write("<" + paragraph + ">")
			open = true
			if bullet {
				d.write("• ")
			}
		}
	}
	err = walkXML(bytes.NewReader(data), root, func(stack []xml.StartElement, tok xml.Token) {
		if d.err != nil {
			return
		}
		switch e := tok.(type) {
		case xml.StartElement:
			v := attr(e, "val")
			switch e.Name.Local {
			case "p":
				paragraph, open, bullet = "p", false, false
			case "numPr", "buChar", "buAutoNum":
				bullet = true
			case "pStyle":
				name := strings.ReplaceAll(strings.ToLower(v), " ", "")
				switch {
				case name == "title" || name == "标题":
					paragraph = "h1"
				case strings.HasPrefix(name, "heading") || strings.HasPrefix(name, "标题"):
					if n := name[len(name)-1]; n >= '1' && n <= '6' {
						paragraph = "h" + string(n)
					}
				}
			case "outlineLvl":
				if n, err := strconv.Atoi(v); err == nil && n >= 0 && n < 6 {
					paragraph = "h" + strconv.Itoa(n+1)
				}
			case "r":
				style = textStyle{}
			case "rPr":
				if root == "sld" {
					b, i, u := attr(e, "b"), attr(e, "i"), attr(e, "u")
					style = textStyle{b != "" && enabled(b), i != "" && enabled(i), u != "" && enabled(u)}
				}
			case "b":
				style.bold = enabled(v)
			case "i":
				style.italic = enabled(v)
			case "u":
				style.underline = enabled(v)
			case "br", "cr":
				start()
				d.write("<br>")
			case "tab":
				start()
				d.write("&emsp;")
			case "tbl":
				d.write("<table>")
			case "tr":
				d.write("<tr>")
			case "tc":
				d.write("<td>")
			case "blip", "imagedata":
				id := attr(e, "embed")
				if e.Name.Local == "imagedata" {
					id = attr(e, "id")
				}
				name := rels[id]
				if f := p.files[name]; f != nil && imageName(name) && f.UncompressedSize64 <= maxCover {
					b, err := p.read(name, maxCover)
					if err != nil {
						d.err = err
						return
					}
					start()
					d.image(b)
				}
			}
		case xml.CharData:
			if stack[len(stack)-1].Name.Local == "t" {
				start()
				d.styled(string(e), style)
			}
		case xml.EndElement:
			switch e.Name.Local {
			case "p":
				if open {
					d.write("</" + paragraph + ">")
				}
				paragraph, open = "", false
			case "tbl":
				d.write("</table>")
			case "tr":
				d.write("</tr>")
			case "tc":
				d.write("</td>")
			}
		}
	})
	if err != nil {
		return err
	}
	return d.err
}

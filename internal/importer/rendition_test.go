package importer

import (
	"archive/tar"
	"archive/zip"
	"bytes"
	"encoding/base64"
	"encoding/binary"
	"encoding/hex"
	"hash/crc32"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"golang.org/x/text/encoding/simplifiedchinese"
)

func importBytes(t *testing.T, data []byte, format string) (Metadata, []byte) {
	t.Helper()
	name := filepath.Join(t.TempDir(), "original")
	if err := os.WriteFile(name, data, 0600); err != nil {
		t.Fatal(err)
	}
	var out bytes.Buffer
	m, err := Import(name, format, &out)
	if err != nil {
		t.Fatalf("%s: %v", format, err)
	}
	original, err := os.ReadFile(name)
	if err != nil || !bytes.Equal(original, data) {
		t.Fatal("original changed")
	}
	return m, out.Bytes()
}

func checkHTML(t *testing.T, b []byte, want ...string) {
	t.Helper()
	s := string(b)
	for _, v := range append(want, "<!doctype html>", "</body></html>") {
		if !strings.Contains(s, v) {
			t.Errorf("missing %q in %s", v, s)
		}
	}
	for _, v := range []string{"<script", "<style", "<iframe", "<svg", "<base", "srcset", "onerror", "onclick", "javascript:", "outside.invalid", "SHOULD_NOT_RENDER"} {
		if strings.Contains(strings.ToLower(s), strings.ToLower(v)) {
			t.Errorf("unexpected %q in %s", v, s)
		}
	}
}

func TestHTMLRendition(t *testing.T) {
	img := testPNG(t)
	uri := "data:image/png;base64," + base64.StdEncoding.EncodeToString(img)
	s := `<!doctype html><html lang="zh"><head><title>甲 &amp; 乙</title>
	<meta name="author" content="张三"><base href="https://outside.invalid/">
	<style>SHOULD_NOT_RENDER</style></head><body><section>
	<h1 onclick="bad()">第一章</h1><p style="color:green">正文 <b>强调</b></p>
	<a href="javascript:bad()">链接文字</a><script>SHOULD_NOT_RENDER</script>
	<svg><title>SHOULD_NOT_RENDER</title></svg><iframe src="https://outside.invalid/"></iframe>
	<img src="https://outside.invalid/img.png" alt="外部图片">
	<img src="` + uri + `" srcset="other" onerror="bad()" />
	<p>&lt;script&gt; &amp; x</p></section></body></html>`
	for _, format := range []string{"html", "htm", "xhtml"} {
		if RenditionFormat(format) != "html" {
			t.Fatalf("unexpected rendition for %s", format)
		}
		m, b := importBytes(t, []byte(s), format)
		if m.Title != "甲 & 乙" || m.Author != "张三" || m.Language != "zh" || !bytes.Equal(m.Cover, img) {
			t.Fatalf("%s: metadata %+v", format, m)
		}
		checkHTML(t, b, "<h1>第一章</h1>", "<b>强调</b>", "链接文字", "外部图片", uri, "&lt;script&gt; &amp; x")
	}
	gb, err := simplifiedchinese.GB18030.NewEncoder().Bytes([]byte(`<meta charset="gb18030"><p>古诗词</p>`))
	if err != nil {
		t.Fatal(err)
	}
	_, b := importBytes(t, gb, "htm")
	checkHTML(t, b, "古诗词")
	rejectBook(t, []byte(`<html><script>nothing</script></html>`), "html")
	rejectBook(t, []byte(strings.Repeat("<div>", 200)+"deep"), "html")
}

func TestDOCXRendition(t *testing.T) {
	img := testJPEG(t)
	book := bookZIP(t,
		entry{"docProps/core.xml", `<cp:coreProperties><dc:title>课本</dc:title><dc:creator>Ada</dc:creator></cp:coreProperties>`},
		entry{"word/document.xml", `<w:document><w:body>
		<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>章节</w:t></w:r></w:p>
		<w:p><w:r><w:rPr><w:b/><w:i/></w:rPr><w:t>&lt;script&gt;中文</w:t><w:br/><w:t>第二行</w:t></w:r>
		<w:drawing><a:blip r:embed="rId1"/><a:blip r:embed="rId2"/></w:drawing></w:p>
		<w:tbl><w:tr><w:tc><w:p><w:r><w:t>单元格</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body></w:document>`},
		entry{"word/_rels/document.xml.rels", `<Relationships><Relationship Id="rId1" Target="media/1.jpg"/>
		<Relationship Id="rId2" TargetMode="External" Target="https://outside.invalid/image.jpg"/></Relationships>`},
		entry{"word/media/1.jpg", string(img)})
	m, b := importBytes(t, book, "docx")
	if m.Title != "课本" || m.Author != "Ada" || !bytes.Equal(m.Cover, img) {
		t.Fatalf("metadata %+v", m)
	}
	checkHTML(t, b, "<h1>章节</h1>", "<strong><em>&lt;script&gt;中文</em></strong>", "<br>", "第二行", "data:image/jpeg;base64,", "<table><tr><td><p>单元格</p>")
	rejectBook(t, book, "pptx")
	rejectBook(t, bookZIP(t, entry{"word/document.xml", `<document><p><t>bad</t>`}), "docx")
	rejectBook(t, bookZIP(t, entry{"word/document.xml", `<document><p><t>ok</t></p></document>`}, entry{"../bad", "x"}), "docx")
}

func TestPPTXRendition(t *testing.T) {
	book := bookZIP(t,
		entry{"ppt/presentation.xml", `<p:presentation><p:sldIdLst><p:sldId id="8" r:id="r1"/><p:sldId id="3" r:id="r2"/></p:sldIdLst></p:presentation>`},
		entry{"ppt/_rels/presentation.xml.rels", `<Relationships><Relationship Id="r2" Target="slides/slide2.xml"/><Relationship Id="r1" Target="/ppt/slides/slide10.xml"/></Relationships>`},
		entry{"ppt/slides/slide2.xml", `<p:sld><a:p><a:r><a:t>第二张</a:t></a:r></a:p></p:sld>`},
		entry{"ppt/slides/slide10.xml", `<p:sld><a:p><a:r><a:rPr b="1"/><a:t>第一张</a:t></a:r></a:p><p:pic><a:blip r:embed="r3"/></p:pic></p:sld>`},
		entry{"ppt/slides/_rels/slide10.xml.rels", `<Relationships><Relationship Id="r3" Target="../media/photo.png"/></Relationships>`},
		entry{"ppt/media/photo.png", string(testPNG(t))})
	_, b := importBytes(t, book, "pptx")
	checkHTML(t, b, "<h1>第 1 页</h1>", "<strong>第一张</strong>", "data:image/png;base64,", "<h1>第 2 页</h1>", "第二张")
	if strings.Index(string(b), "第一张") > strings.Index(string(b), "第二张") {
		t.Fatal("wrong slide order")
	}
}

func TestRTFRendition(t *testing.T) {
	img := testPNG(t)
	book := `{\rtf1\ansi\ansicpg936{\fonttbl{\f0 SHOULD_NOT_RENDER;}}{\info{\title Book}{\author Ada}}
	{\*\unknown SHOULD_NOT_RENDER}{\object SHOULD_NOT_RENDER}\pard {\b Bold}{\i Italic}\par
	\'d6\'d0\'ce\'c4\uc1\u20320?\u22909?\line \{test\} <script> {\pict\pngblip ` + hex.EncodeToString(img) + `}}`
	m, b := importBytes(t, []byte(book), "rtf")
	if m.Title != "Book" || m.Author != "Ada" || !bytes.Equal(m.Cover, img) {
		t.Fatalf("metadata %+v", m)
	}
	checkHTML(t, b, "<strong>Bold</strong><em>Italic</em>", "中文你好<br>", "{test} &lt;script&gt;", "data:image/png;base64,")
	_, b = importBytes(t, []byte(`{\rtf1\outlinelevel0 Intro\par\pard body{\*\shppict{\pict\pngblip `+hex.EncodeToString(img)+`}}}`), "rtf")
	checkHTML(t, b, "<h1>Intro</h1>", "<p>body", "data:image/png;base64,")
	for _, s := range []string{`{\rtf1 body`, `{\rtf1{\fonttbl bad}}`, `{\rtf1 body\bin55555 xx}`, `{\rtf1 \'zz}`} {
		rejectBook(t, []byte(s), "rtf")
	}
}

func testTar(t *testing.T, files ...entry) []byte {
	t.Helper()
	var out bytes.Buffer
	tw := tar.NewWriter(&out)
	for _, item := range files {
		h := &tar.Header{Name: item.name, Size: int64(len(item.data)), Mode: 0600}
		if item.name == "link" {
			h.Typeflag, h.Linkname = tar.TypeSymlink, "1.png"
		}
		if err := tw.WriteHeader(h); err != nil {
			t.Fatal(err)
		}
		if _, err := io.WriteString(tw, item.data); err != nil {
			t.Fatal(err)
		}
	}
	if err := tw.Close(); err != nil {
		t.Fatal(err)
	}
	return out.Bytes()
}

func TestComicRenditions(t *testing.T) {
	// NOTE: RAR 4 (Store) and a py7zr solid LZMA2+BCJ archive with compressed header.
	decode := func(s string) []byte {
		t.Helper()
		b, err := base64.StdEncoding.DecodeString(s)
		if err != nil {
			t.Fatal(err)
		}
		return b
	}
	page := decode("UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==")
	rar := decode("UmFyIRoHAM+QcwAADQAAAAAAAAD8onQAgCoAIgAAACIAAAACy4f13gAAAAAUMAoAIAAAAFZvbC8yLndlYnBSSUZGGgAAAFdFQlBWUDhMDQAAAC8AAAAQBxAREYiI/gcABLB7AAAHAA==")
	seven := decode("N3q8ryccAAQLYP7EoAAAAAAAAAAVAAAAAAAAAEkT61DgAEMAJl0AKRJE6sRQoeuI+eOs+GNojuP4hrfLMwSwj3HNgeLfUwddKwvqAAAA4ACGAGpdAACBMweuD9Dij7yfORCcbOpWGo7hzkIb9+TVG5TuFV1VTaQebuQe/jlwcA4MeigwP/oR2tVoDL989WbMVBsStppW6ZpMPGOYdoRU2L4+fC2zGf5pSFdWKOCFibHEZiVnbHSsRU3ADlagAAAAFwYuAQlyAAcLAQABISEBGAyAhwAA")
	// NOTE: p7zip: non-solid streams with an LZMA-compressed directory.
	standard := decode("N3q8ryccAAQlUVvZqwAAAAAAAAAhAAAAAAAAAB1wLOkBACFSSUZGGgAAAFdFQlBWUDhMDQAAAC8AAAAQBxAREYiI/gcAAAEAIVJJRkYaAAAAV0VCUFZQOEwNAAAALwAAABAHEBERiIj+BwAAAACBMweuMZqr+eIQafIIBZGO5YHQPCUiZDnSl0g+0QlN43Ag2a/i5LNtWlB1SahP95piIyvvzRBXHfCeXNm33vVg00UkRbO11kHULJWiSiq3naIJtqnNxpP9yyiG3I8XBkwBCV8ABwsBAAEjAwEBBV0AEAAADICGCgEVMyWmAAA=")
	tarBook := testTar(t, entry{"./Vol/10.jpg", string(testJPEG(t))}, entry{"Vol/2.webp", string(page)}, entry{"ComicInfo.xml", "<ComicInfo><Title>Test</Title></ComicInfo>"}, entry{".thumb.png", "hidden"})
	for _, tc := range []struct {
		format string
		data   []byte
		count  int
	}{{"cbt", tarBook, 2}, {"cbr", rar, 1}, {"cb7", seven, 2}, {"cb7", standard, 2}} {
		t.Run(tc.format, func(t *testing.T) {
			if RenditionFormat(tc.format) != "cbz" {
				t.Fatal("wrong rendition")
			}
			m, b := importBytes(t, tc.data, tc.format)
			if !bytes.Equal(m.Cover, page) || tc.format == "cbt" && m.Title != "Test" {
				t.Fatalf("metadata %+v", m)
			}
			files, err := openArchive(bytes.NewReader(b), int64(len(b)))
			if err != nil || len(files) != tc.count {
				t.Fatalf("bad CBZ: %d pages, %v", len(files), err)
			}
			for _, f := range files {
				if f.Method != zip.Store || !imageName(f.Name) {
					t.Fatalf("bad entry %+v", f)
				}
			}
			if got, err := readEntry(files["Vol/2.webp"], maxCover); err != nil || !bytes.Equal(got, page) {
				t.Fatal("page changed")
			}
		})
	}
	for _, name := range []string{"../bad", "a/../bad", "/abs", `a\b`, "C:/file", "link", "1.png", "bad.jpg"} {
		rejectBook(t, testTar(t, entry{"1.png", string(testPNG(t))}, entry{name, ""}), "cbt")
	}
	// NOTE: Oversized LZMA2 dictionary in the encoded header, with correct CRCs.
	seven[len(seven)-6] = 40
	le := binary.LittleEndian
	le.PutUint32(seven[28:], crc32.ChecksumIEEE(seven[32+le.Uint64(seven[12:]):]))
	le.PutUint32(seven[8:], crc32.ChecksumIEEE(seven[12:32]))
	rejectBook(t, seven, "cb7")
}

func TestRejectInvalidRendition(t *testing.T) {
	for _, ext := range []string{"html", "htm", "xhtml", "docx", "pptx", "rtf", "cbr", "cb7", "cbt"} {
		rejectBook(t, []byte("not a book"), ext)
	}
	for _, ext := range []string{"pdf", "cbz", "epub", "txt", "md", "unknown"} {
		if RenditionFormat(ext) != "" {
			t.Fatalf("unexpected rendition for %s", ext)
		}
	}
}

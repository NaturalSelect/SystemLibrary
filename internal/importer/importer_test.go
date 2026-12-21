package importer

import (
	"bytes"
	"encoding/base64"
	"image"
	"image/jpeg"
	"image/png"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"unicode"

	"golang.org/x/text/encoding"
	"golang.org/x/text/encoding/simplifiedchinese"
	textunicode "golang.org/x/text/encoding/unicode"
)

func inspectBytes(t *testing.T, data []byte, format string) (Metadata, error) {
	t.Helper()
	name := filepath.Join(t.TempDir(), "upload")
	if err := os.WriteFile(name, data, 0600); err != nil {
		t.Fatal(err)
	}
	return Inspect(name, format)
}

func checkBook(t *testing.T, data []byte, format string, want Metadata) {
	t.Helper()
	got, err := inspectBytes(t, data, format)
	if err != nil {
		t.Fatalf("%s: %v", format, err)
	}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("%s: got %+v, want %+v", format, got, want)
	}
}

func rejectBook(t *testing.T, data []byte, format string) {
	t.Helper()
	m, err := inspectBytes(t, data, format)
	if err == nil || strings.IndexFunc(err.Error(), func(r rune) bool { return unicode.Is(unicode.Han, r) }) < 0 || !reflect.DeepEqual(m, Metadata{}) {
		t.Fatalf("%s: expected empty metadata and a Chinese error, got %+v, %v", format, m, err)
	}
}

func testPNG(t *testing.T) []byte {
	t.Helper()
	var b bytes.Buffer
	if err := png.Encode(&b, image.NewRGBA(image.Rect(0, 0, 3, 3))); err != nil {
		t.Fatal(err)
	}
	return b.Bytes()
}

func testJPEG(t *testing.T) []byte {
	t.Helper()
	var b bytes.Buffer
	if err := jpeg.Encode(&b, image.NewGray(image.Rect(0, 0, 2, 3)), nil); err != nil {
		t.Fatal(err)
	}
	return b.Bytes()
}

func TestFB2(t *testing.T) {
	cover := testPNG(t)
	b64 := base64.StdEncoding.EncodeToString(cover)
	book := `<?xml version="1.0" encoding="UTF-8"?>
	<FictionBook xmlns="http://www.gribuser.ru/xml/fictionbook/2.0" xmlns:l="http://www.w3.org/1999/xlink">
	<description><title-info>
	<author><first-name>Ada</first-name><last-name>Lovelace</last-name></author>
	<author><nickname>作者二</nickname></author>
	<book-title>诗集</book-title>
	<annotation><p>第一<emphasis>段</emphasis></p><p>第二段</p></annotation>
	<coverpage><image l:href="#front"/></coverpage><lang>zh</lang>
	</title-info><document-info><author><nickname>editor</nickname></author></document-info>
	<publish-info><publisher>出版社</publisher><isbn>978-1-234-56789-0</isbn></publish-info></description>
	<body><section><title>第一章</title></section></body>
	<binary id="wrong">xxx</binary><binary id="front" content-type="image/png">` + b64[:10] + "\r\n " + b64[10:] + `</binary></FictionBook>`
	checkBook(t, []byte("\ufeff"+book), "fb2", Metadata{Title: "诗集", Author: "Ada Lovelace, 作者二", Description: "第一段 第二段",
		Language: "zh", Publisher: "出版社", ISBN: "978-1-234-56789-0", Cover: cover})
	rejectBook(t, []byte(book), "txt")
	rejectBook(t, []byte(book+"<extra/>"), "fb2")
	rejectBook(t, []byte("<FictionBook><description><title-info/>"+strings.Repeat("<a>", 200)+strings.Repeat("</a>", 200)+"</description></FictionBook>"), "fb2")
}

func TestLegacyXML(t *testing.T) {
	book := `<?xml version="1.0" encoding="GB18030"?><FictionBook><description><title-info><book-title>书名</book-title></title-info></description></FictionBook>`
	data, err := simplifiedchinese.GB18030.NewEncoder().Bytes([]byte(book))
	if err != nil {
		t.Fatal(err)
	}
	checkBook(t, data, "fb2", Metadata{Title: "书名"})
}

func TestXMLLimits(t *testing.T) {
	const book = `<FictionBook><description><title-info><book-title>title</book-title></title-info></description></FictionBook>`
	rejectBook(t, []byte(`<?xml version="1.0"?><?xml version="1.0"?>`+book), "fb2")
	const entity = `<!DOCTYPE FictionBook [<!ENTITY ext SYSTEM "file:///unused">]>`
	rejectBook(t, []byte(entity+strings.Replace(book, ">title<", ">&ext;<", 1)), "fb2")
	attrs := strings.Repeat(` a="x"`, 12000)
	rejectBook(t, []byte(`<FictionBook`+attrs+`><description><title-info/></description></FictionBook>`), "fb2")
}

func TestText(t *testing.T) {
	checkBook(t, []byte("\ufeff# 标题\n\n正文\n"), "md", Metadata{Title: "标题"})
	checkBook(t, []byte(strings.Repeat("汉字", 20000)), "txt", Metadata{})
	checkBook(t, []byte("短文"), "txt", Metadata{})
	for _, enc := range []*encoding.Encoder{
		textunicode.UTF16(textunicode.BigEndian, textunicode.UseBOM).NewEncoder(), simplifiedchinese.GB18030.NewEncoder(),
	} {
		data, err := enc.Bytes([]byte("# 编码\n内容"))
		if err != nil {
			t.Fatal(err)
		}
		checkBook(t, data, "md", Metadata{Title: "编码"})
	}
	for _, data := range [][]byte{nil, []byte(" \n\t"), []byte("abc\x00def"), testJPEG(t), []byte("%PDF-1.7\n%%EOF")} {
		rejectBook(t, data, "txt")
	}
}

func TestPDF(t *testing.T) {
	checkBook(t, []byte("%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF\n"), "pdf", Metadata{})
	rejectBook(t, []byte("%PDF-1.7\ntruncated"), "pdf")
	for _, key := range []string{"/Encrypt", "/#45ncr#79pt"} {
		data := "%PDF-2.0" + strings.Repeat(" ", (64<<10)-11) + key + " 1 0 R\n" + strings.Repeat(" ", 8000) + "%%EOF"
		rejectBook(t, []byte(data), "pdf")
	}
}

func TestInvalidInputs(t *testing.T) {
	for _, format := range []string{"mobi", "azw", "azw3", "fb2", "pdf", "cbz", "epub", "unknown"} {
		rejectBook(t, []byte("not a book"), format)
	}
	if _, err := Inspect(filepath.Join(t.TempDir(), "missing"), "txt"); err == nil {
		t.Fatal("missing file accepted")
	}
}

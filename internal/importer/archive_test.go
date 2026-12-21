package importer

import (
	"archive/zip"
	"bytes"
	"encoding/base64"
	"encoding/binary"
	"io/fs"
	"strings"
	"testing"
)

type entry struct {
	name string
	data string
}

func bookZIP(t *testing.T, entries ...entry) []byte {
	t.Helper()
	var buf bytes.Buffer
	w := zip.NewWriter(&buf)
	for _, item := range entries {
		h := &zip.FileHeader{Name: item.name, Method: zip.Deflate}
		if item.name == "symlink" {
			h.SetMode(fs.ModeSymlink | 0777)
		}
		file, err := w.CreateHeader(h)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := file.Write([]byte(item.data)); err != nil {
			t.Fatal(err)
		}
	}
	if err := w.Close(); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

const containerXML = `<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
	<rootfiles><rootfile full-path="OPS/Meta/book.opf" media-type="application/oebps-package+xml"/></rootfiles>
</container>`

func epub(t *testing.T, opf string, extra ...entry) []byte {
	t.Helper()
	items := []entry{
		{"mimetype", "application/epub+zip"},
		{"META-INF/container.xml", containerXML},
		{"OPS/Meta/book.opf", opf},
	}
	return bookZIP(t, append(items, extra...)...)
}

func TestEPUBMetadata(t *testing.T) {
	const opf = `<?xml version="1.0" encoding="UTF-8"?>
	<package xmlns="http://www.idpf.org/2007/opf" xmlns:dc="http://purl.org/dc/elements/1.1/">
	<metadata>
		<dc:title> 星星 &amp; 月亮 </dc:title><dc:title>副标题</dc:title>
		<dc:creator>张三</dc:creator><dc:creator>李四</dc:creator>
		<dc:description><![CDATA[<p>上篇 <b>简介</b></p><p>下篇</p>]]></dc:description>
		<dc:language>zh-CN</dc:language><dc:publisher> 好书出版社 </dc:publisher>
		<dc:identifier>urn:uuid:abc</dc:identifier><dc:identifier>urn:isbn:978-1234567890</dc:identifier>
		<meta name="cover" content="other"/>
	</metadata>
	<manifest>
		<item id="other" href="cover.jpg"/>
		<item id="front" href="../Images/%E5%B0%81%20%E9%9D%A2.png?x=1#top" properties="other cover-image"/>
	</manifest></package>`
	cover := testPNG(t)
	book := epub(t, opf, entry{"OPS/Images/封 面.png", string(cover)}, entry{"OPS/Meta/cover.jpg", string(testJPEG(t))})
	checkBook(t, book, "epub", Metadata{
		Title: "星星 & 月亮", Author: "张三, 李四", Description: "上篇 简介 下篇", Language: "zh-CN",
		Publisher: "好书出版社", ISBN: "978-1234567890", Cover: cover,
	})
}

func TestEPUBCoverVariants(t *testing.T) {
	cover := testJPEG(t)
	for _, test := range []struct{ name, markup string }{
		{"epub2", `<metadata><meta name="cover" content="ci"/></metadata><manifest><item id="ci" href="../pic.jpg"/></manifest>`},
		{"guide", `<metadata/><guide><reference type="cover" href="text/front.xhtml#first"/></guide>`},
		{"fallback", `<metadata/><manifest><item id="cover" href="../pic.jpg"/></manifest>`},
	} {
		t.Run(test.name, func(t *testing.T) {
			book := epub(t, "<package>"+test.markup+"</package>",
				entry{"OPS/Meta/text/front.xhtml", `<svg><image xlink:href="../../pic.jpg"/></svg>`},
				entry{"OPS/pic.jpg", string(cover)})
			checkBook(t, book, "epub", Metadata{Cover: cover})
		})
	}
	for _, ref := range []string{"https://outside.invalid/cover.png", "../../../outside.png", "%2e%2e/%2e%2e/../outside.png", "file:///etc/hosts", "missing.png"} {
		opf := `<package><metadata/><manifest><item properties="cover-image" href="` + ref + `"/></manifest></package>`
		checkBook(t, epub(t, opf), "epub", Metadata{})
	}
}

func TestCBZNaturalCover(t *testing.T) {
	webp, err := base64.StdEncoding.DecodeString("UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==")
	if err != nil {
		t.Fatal(err)
	}
	book := bookZIP(t,
		entry{"volume10/0.jpeg", string(testJPEG(t))}, entry{"volume2/10.png", string(testPNG(t))},
		entry{"__MACOSX/0.png", "junk"}, entry{".hidden/000.png", "junk"},
		entry{"volume2/2.WEBP", string(webp)}, entry{"volume2/999999999999999999999999.png", "bad"},
		entry{"ComicInfo.xml", `<ComicInfo><Title>第一卷</Title><Writer>作者</Writer><Summary>内容</Summary>
		<LanguageISO>zh</LanguageISO><Publisher>出版者</Publisher><GTIN>9781234567890</GTIN></ComicInfo>`})
	checkBook(t, book, "cbz", Metadata{Title: "第一卷", Author: "作者", Description: "内容", Language: "zh",
		Publisher: "出版者", ISBN: "9781234567890", Cover: webp})
	rejectBook(t, book, "epub")
}

func TestUnsafeArchives(t *testing.T) {
	page := entry{"1.png", string(testPNG(t))}
	for _, name := range []string{"../bad", "a/../bad", "/abs", `a\b`, "C:/file", "symlink", "1.png", "META-INF/encryption.xml"} {
		t.Run(name, func(t *testing.T) {
			rejectBook(t, bookZIP(t, page, entry{name, "unused"}), "cbz")
		})
	}
	rejectBook(t, bookZIP(t, entry{"1.jpg", "not an image"}), "cbz")
	rejectBook(t, bookZIP(t, entry{"readme.txt", "not a comic"}), "cbz")
	rejectBook(t, bookZIP(t, page, entry{"large", strings.Repeat("a", 2<<20)}), "cbz")

	for _, part := range []string{"local", "central", "declared size", "directory count", "truncated"} {
		t.Run(part, func(t *testing.T) {
			b := bookZIP(t, page)
			cd := bytes.Index(b, []byte("PK\x01\x02"))
			switch part {
			case "local":
				b[6] |= 1
			case "central":
				b[cd+8] |= 1
			case "declared size":
				binary.LittleEndian.PutUint32(b[cd+24:], maxEntry+1)
			case "directory count":
				binary.LittleEndian.PutUint16(b[len(b)-12:], maxEntries+1)
			case "truncated":
				b = b[:len(b)-1]
			}
			rejectBook(t, b, "cbz")
		})
	}
}

func TestInvalidEPUB(t *testing.T) {
	const opf = `<package><metadata/></package>`
	rejectBook(t, epub(t, opf, entry{"META-INF/encryption.xml", "<encryption/>"}), "epub")
	rejectBook(t, epub(t, `<package><metadata>`), "epub")
	rejectBook(t, epub(t, `<package><metadata/></package><other/>`), "epub")
	rejectBook(t, epub(t, opf, entry{"cover.jpg", string(testJPEG(t))}), "cbz")
	rejectBook(t, bookZIP(t, entry{"mimetype", "image/png"}, entry{"META-INF/container.xml", containerXML}, entry{"OPS/Meta/book.opf", opf}), "epub")
}

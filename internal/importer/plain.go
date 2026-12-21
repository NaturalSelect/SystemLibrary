package importer

import (
	"bytes"
	"errors"
	"io"
	"regexp"
	"strings"
	"unicode"
	"unicode/utf8"

	"golang.org/x/text/encoding/simplifiedchinese"
	textunicode "golang.org/x/text/encoding/unicode"
)

// NOTE: PDF dictionary names permit #xx byte escapes, including in /Encrypt.
var pdfEncrypt = regexp.MustCompile(`/(E|#45)(n|#6[eE])(c|#63)(r|#72)(y|#79)(p|#70)(t|#74)[\x00\t\n\f\r ()<>\[\]{}/%]`)

func checkPDF(r io.ReaderAt, size int64) error {
	var header [8]byte
	if _, err := r.ReadAt(header[:], 0); err != nil ||
		string(header[:]) != "%PDF-2.0" && (string(header[:7]) != "%PDF-1." || header[7] < '0' || header[7] > '7') {
		return errInvalid
	}
	tail := make([]byte, min(size, 4096))
	if _, err := r.ReadAt(tail, size-int64(len(tail))); err != nil || !bytes.Contains(tail, []byte("%%EOF")) {
		return errInvalid
	}
	// NOTE: Overlap reads so dictionary keys split across buffers are still detected.
	buf := make([]byte, 64<<10)
	for off := int64(0); off < size; off += int64(len(buf)) - 22 {
		part := buf[:min(int64(len(buf)), size-off)]
		if _, err := r.ReadAt(part, off); err != nil {
			return errRead
		}
		if pdfEncrypt.Match(part) {
			return errEncrypted
		}
	}
	return nil
}

func inspectText(r io.ReaderAt, size int64, format string) (Metadata, error) {
	bad := errors.New("文件不是可识别的文本或文本编码不受支持")
	data := make([]byte, min(size, 64<<10))
	if _, err := r.ReadAt(data, 0); err != nil {
		return Metadata{}, errRead
	}
	partial := size > int64(len(data))
	switch {
	case bytes.HasPrefix(data, []byte{0xff, 0xfe}), bytes.HasPrefix(data, []byte{0xfe, 0xff}):
		data, _ = textunicode.UTF16(textunicode.LittleEndian, textunicode.ExpectBOM).NewDecoder().Bytes(data)
	case !utf8.Valid(data):
		// NOTE: A bounded prefix can end halfway through a character.
		if partial {
			for i := 1; i < utf8.UTFMax; i++ {
				if !utf8.FullRune(data[len(data)-i:]) && utf8.Valid(data[:len(data)-i]) {
					data = data[:len(data)-i]
					break
				}
			}
		}
		if !utf8.Valid(data) {
			data, _ = simplifiedchinese.GB18030.NewDecoder().Bytes(data)
		}
	}
	s := strings.TrimSpace(strings.TrimPrefix(string(data), "\ufeff"))
	if partial {
		s = strings.TrimSuffix(s, "\ufffd")
	}
	if s == "" || strings.HasPrefix(s, "%PDF-") || strings.HasPrefix(s, "<FictionBook") ||
		(strings.HasPrefix(s, "<?xml") && strings.Contains(s, "<FictionBook")) {
		return Metadata{}, bad
	}
	for _, c := range s {
		if c == utf8.RuneError || (unicode.IsControl(c) && !unicode.IsSpace(c)) {
			return Metadata{}, bad
		}
	}
	var m Metadata
	if format == "md" {
		for line := range strings.Lines(s) {
			if strings.HasPrefix(line, "# ") {
				m.Title = clean(strings.TrimRight(line[2:], " #\r\n"))
				break
			}
		}
	}
	return m, nil
}

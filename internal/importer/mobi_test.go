package importer

import (
	"encoding/binary"
	"testing"
)

func palmBook(records ...[]byte) []byte {
	be := binary.BigEndian
	b := make([]byte, 78+8*len(records)+2)
	copy(b[60:], "BOOKMOBI")
	be.PutUint16(b[76:], uint16(len(records)))
	for i, record := range records {
		be.PutUint32(b[78+i*8:], uint32(len(b)))
		b = append(b, record...)
	}
	return b
}

func mobiHeader(title string, exth []byte) []byte {
	be := binary.BigEndian
	const length = 232
	zero := make([]byte, 16+length)
	be.PutUint16(zero, 1)
	be.PutUint16(zero[8:], 1)
	h := zero[16:]
	copy(h, "MOBI")
	be.PutUint32(h[4:], length)
	be.PutUint32(h[12:], 65001)
	be.PutUint32(h[20:], 8)
	be.PutUint32(h[68:], uint32(len(zero)+len(exth)))
	be.PutUint32(h[72:], uint32(len(title)))
	be.PutUint32(h[76:], 0x409)
	be.PutUint32(h[92:], 2)
	if len(exth) != 0 {
		be.PutUint32(h[112:], 0x40)
		zero = append(zero, exth...)
	}
	return append(zero, title...)
}

func TestKindleEXTH(t *testing.T) {
	be := binary.BigEndian
	tags := []struct {
		kind uint32
		text string
	}{
		{503, "新版"}, {100, "作者一"}, {100, "作者二"}, {101, "出版社"}, {103, "<p>简介 &amp; 评论</p>"},
		{104, "9781234567890"}, {524, "zh-CN"}, {201, "\x00\x00\x00\x01"},
	}
	exth := make([]byte, 12)
	copy(exth, "EXTH")
	for _, tag := range tags {
		exth = be.AppendUint32(exth, tag.kind)
		exth = be.AppendUint32(exth, uint32(len(tag.text)+8))
		exth = append(exth, tag.text...)
	}
	be.PutUint32(exth[4:], uint32(len(exth)))
	be.PutUint32(exth[8:], uint32(len(tags)))
	cover := testJPEG(t)
	data := palmBook(mobiHeader("旧版", exth), []byte("body"), testPNG(t), cover)
	for _, format := range []string{"mobi", "azw", "azw3"} {
		checkBook(t, data, format, Metadata{Title: "新版", Author: "作者一, 作者二", Publisher: "出版社",
			Description: "简介 & 评论", ISBN: "9781234567890", Language: "zh-CN", Cover: cover})
	}
}

func TestKindleFallback(t *testing.T) {
	zero := mobiHeader("Caf\xe9", nil)
	binary.BigEndian.PutUint32(zero[28:], 1252)
	checkBook(t, palmBook(zero, []byte("body")), "mobi", Metadata{Title: "Café", Language: "en"})
}

func TestInvalidKindle(t *testing.T) {
	for _, tc := range []struct {
		offset int
		value  uint32
	}{
		{12, 2 << 16},    // PalmDOC encryption
		{172, 1},         // DRM record count
		{20, 0xffffffff}, // oversized MOBI header
		{128, 0x40},      // missing EXTH
	} {
		zero := mobiHeader("title", nil)
		binary.BigEndian.PutUint32(zero[tc.offset:], tc.value)
		rejectBook(t, palmBook(zero, []byte("body")), "azw3")
	}
	bad := []byte("EXTH\x00\x00\x00\x14\x00\x00\x00\x01\x00\x00\x00\x64\xff\xff\xff\xff")
	rejectBook(t, palmBook(mobiHeader("title", bad), []byte("body")), "mobi")
	data := palmBook(mobiHeader("title", nil), []byte("body"))
	binary.BigEndian.PutUint32(data[86:], 12)
	rejectBook(t, data, "azw")
}

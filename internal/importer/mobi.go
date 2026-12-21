package importer

import (
	"encoding/binary"
	"io"
	"math"
	"strings"
	"unicode/utf8"

	"golang.org/x/text/encoding/charmap"
	"golang.org/x/text/encoding/japanese"
	"golang.org/x/text/encoding/simplifiedchinese"
	"golang.org/x/text/encoding/traditionalchinese"
)

// NOTE: MOBI and AZW share a Palm container; record zero holds the metadata.
func inspectMOBI(r io.ReaderAt, size int64) (Metadata, error) {
	be := binary.BigEndian
	var header [78]byte
	if _, err := r.ReadAt(header[:], 0); err != nil || string(header[60:68]) != "BOOKMOBI" {
		return Metadata{}, errInvalid
	}
	count := int(be.Uint16(header[76:]))
	if count == 0 || int64(78+8*count) >= size {
		return Metadata{}, errInvalid
	}
	table := make([]byte, count*8)
	if _, err := r.ReadAt(table, 78); err != nil {
		return Metadata{}, errInvalid
	}
	offsets := make([]int64, count+1)
	prev := int64(78 + len(table))
	for i := range count {
		off := int64(be.Uint32(table[i*8:]))
		if off < prev || off > size {
			return Metadata{}, errInvalid
		}
		offsets[i], prev = off, off
	}
	offsets[count] = size
	readRecord := func(i, limit int) ([]byte, error) {
		n := offsets[i+1] - offsets[i]
		if n <= 0 || n > int64(limit) {
			return nil, errInvalid
		}
		data := make([]byte, n)
		if _, err := r.ReadAt(data, offsets[i]); err != nil {
			return nil, errRead
		}
		return data, nil
	}
	zero, err := readRecord(0, 4<<20)
	if err != nil || len(zero) < 40 || string(zero[16:20]) != "MOBI" {
		return Metadata{}, errInvalid
	}
	if be.Uint16(zero[12:]) != 0 {
		return Metadata{}, errEncrypted
	}
	hlen := be.Uint32(zero[20:])
	if hlen < 24 || hlen > uint32(len(zero)-16) || int(be.Uint16(zero[8:])) >= count {
		return Metadata{}, errInvalid
	}
	h := zero[16 : 16+hlen]
	// NOTE: The optional DRM block specifies the offset and number of DRM entries.
	if len(h) >= 160 && be.Uint32(h[152:]) != math.MaxUint32 && be.Uint32(h[156:]) != 0 {
		return Metadata{}, errEncrypted
	}
	encoding := be.Uint32(h[12:])
	var m Metadata
	cover, thumb := uint32(math.MaxUint32), uint32(math.MaxUint32)
	if len(h) >= 116 && be.Uint32(h[112:])&0x40 != 0 {
		err := walkEXTH(zero[16+hlen:], func(kind uint32, value []byte) {
			if kind == 201 || kind == 202 {
				if len(value) == 4 {
					if kind == 201 {
						cover = be.Uint32(value)
					} else {
						thumb = be.Uint32(value)
					}
				}
				return
			}
			text := mobiText(value, encoding)
			switch kind {
			case 100:
				addAuthor(&m, text)
			case 101:
				m.Publisher = text
			case 103:
				m.Description = description(text)
			case 104:
				m.ISBN = isbn(text, true)
			case 503:
				m.Title = text
			case 524:
				m.Language = text
			}
		})
		if err != nil {
			return Metadata{}, err
		}
	}
	if m.Title == "" && len(h) >= 76 {
		off, n := be.Uint32(h[68:]), be.Uint32(h[72:])
		if off >= 16+hlen && off <= uint32(len(zero)) && n <= uint32(len(zero))-off {
			m.Title = mobiText(zero[off:off+n], encoding)
		}
	}
	if m.Language == "" && len(h) >= 80 {
		m.Language = map[byte]string{1: "ar", 4: "zh", 7: "de", 9: "en", 10: "es", 12: "fr", 16: "it", 17: "ja", 18: "ko", 19: "nl", 21: "pl", 22: "pt", 25: "ru"}[h[79]]
	}
	if len(h) >= 96 {
		first := be.Uint32(h[92:])
		if cover == math.MaxUint32 {
			cover = thumb
		}
		if cover == math.MaxUint32 {
			cover = 0 // NOTE: Older files put the cover first without an EXTH tag.
		}
		index := uint64(first) + uint64(cover)
		if first > 0 && index < uint64(count) {
			if data, err := readRecord(int(index), maxCover); err == nil {
				m.Cover = coverImage(data)
			}
		}
	}
	return m, nil
}

func walkEXTH(data []byte, visit func(uint32, []byte)) error {
	be := binary.BigEndian
	if len(data) < 12 || string(data[:4]) != "EXTH" {
		return errInvalid
	}
	length, count := be.Uint32(data[4:]), be.Uint32(data[8:])
	if length < 12 || length > uint32(len(data)) || count > 4096 {
		return errInvalid
	}
	data = data[12:length]
	for range count {
		if len(data) < 8 {
			return errInvalid
		}
		n := be.Uint32(data[4:])
		if n < 8 || n > uint32(len(data)) {
			return errInvalid
		}
		visit(be.Uint32(data), data[8:n])
		data = data[n:]
	}
	return nil
}

func mobiText(value []byte, codePage uint32) string {
	value = value[:min(len(value), maxField)]
	s := string(value)
	switch codePage {
	case 936:
		s, _ = simplifiedchinese.GB18030.NewDecoder().String(s)
	case 950:
		s, _ = traditionalchinese.Big5.NewDecoder().String(s)
	case 932:
		s, _ = japanese.ShiftJIS.NewDecoder().String(s)
	case 1252:
		s, _ = charmap.Windows1252.NewDecoder().String(s)
	default:
		if !utf8.Valid(value) {
			s, _ = charmap.Windows1252.NewDecoder().String(s)
		}
	}
	return clean(strings.Trim(s, "\x00"))
}

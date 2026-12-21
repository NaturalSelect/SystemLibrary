package importer

import (
	"bufio"
	"bytes"
	"encoding/binary"
	"hash/crc32"
	"io"
	"math/bits"

	"github.com/ulikunitz/xz/lzma"
)

// NOTE: Preflight both headers before sevenzip allocates arrays and dictionaries from their counts.
const max7zHeader = 4 << 20

type sevenHeader struct {
	buf []byte
	bad bool
}

func (h *sevenHeader) take(n int) []byte {
	if h.bad || n < 0 || n > len(h.buf) {
		h.bad = true
		return nil
	}
	v := h.buf[:n]
	h.buf = h.buf[n:]
	return v
}

func (h *sevenHeader) next() byte {
	if b := h.take(1); len(b) == 1 {
		return b[0]
	}
	return 0
}

// NOTE: Leading ones count the low-order bytes of a 7z UINT64.
func (h *sevenHeader) number(limit int) int {
	b := h.next()
	n := bits.LeadingZeros8(^b)
	v := uint64(b&(0x7f>>n)) << (8 * n)
	for i, b := range h.take(n) {
		v |= uint64(b) << (8 * i)
	}
	if v > uint64(limit) {
		h.bad = true
		return 0
	}
	return int(v)
}

func sevenBitCount(mask []byte, n int) int {
	count := 0
	for i, b := range mask {
		if remaining := n - i*8; remaining < 8 {
			b >>= 8 - remaining
		}
		count += bits.OnesCount8(b)
	}
	return count
}

func (h *sevenHeader) skipCRC(n int) {
	if h.next() == 0 {
		n = sevenBitCount(h.take((n+7)/8), n)
	}
	h.take(4 * n)
}

type sevenStream struct {
	method string
	props  []byte
	packed int
	size   int
	bcj    bool
	files  int
}

func (s sevenStream) decodeHeader(src io.Reader) ([]byte, error) {
	src = bufio.NewReader(src)
	var err error
	switch s.method {
	case "\x00": // NOTE: Store
	case "\x03\x01\x01": // NOTE: LZMA
		prefix := binary.LittleEndian.AppendUint64(bytes.Clone(s.props), uint64(s.size))
		src, err = (lzma.ReaderConfig{DictCap: 64 << 20}).NewReader(io.MultiReader(bytes.NewReader(prefix), src))
	case "\x21": // NOTE: LZMA2
		p := s.props[0]
		dict := (2 | int(p&1)) << (11 + p/2)
		src, err = (lzma.Reader2Config{DictCap: dict}).NewReader2(src)
	default:
		return nil, errArchive
	}
	if err != nil {
		return nil, errArchive
	}
	out := make([]byte, s.size)
	if _, err := io.ReadFull(src, out); err != nil {
		return nil, errArchive
	}
	return out, nil
}

// NOTE: SubStreamsInfo is optional and follows PackInfo and UnpackInfo.
func (h *sevenHeader) streams(dataLen int, encoded bool) (int, []sevenStream) {
	if h.next() != 6 {
		return 0, nil
	}
	offset := h.number(dataLen)
	n := h.number(maxEntries)
	if n == 0 || encoded && n != 1 || h.next() != 9 {
		return 0, nil
	}
	streams := make([]sevenStream, n)
	left := dataLen - offset
	for i := range streams {
		streams[i].files = 1
		streams[i].packed = h.number(left)
		left -= streams[i].packed
	}
	id := h.next()
	if id == 10 {
		h.skipCRC(n)
		id = h.next()
	}
	if id != 0 || h.next() != 7 || h.next() != 11 || h.number(n) != n || h.next() != 0 {
		return 0, nil
	}
	var dictionaries int64
	for i := range streams {
		s := &streams[i]
		coders := h.number(2)
		if coders == 0 || encoded && coders != 1 {
			return 0, nil
		}
		flag := h.next()
		if flag&0xd0 != 0 {
			return 0, nil
		}
		s.method = string(h.take(int(flag & 15)))
		if flag&32 != 0 {
			s.props = h.take(h.number(8))
		}
		switch s.method {
		case "\x00", "\x04\x01\x08", "\x04\x02\x02": // NOTE: Store, Deflate, BZip2
		case "\x03\x01\x01":
			if len(s.props) != 5 || s.props[0]%9+s.props[0]/9%5 > 4 || binary.LittleEndian.Uint32(s.props[1:]) > 64<<20 {
				return 0, nil
			}
		case "\x21":
			if len(s.props) != 1 || s.props[0] > 28 {
				return 0, nil
			}
			p := s.props[0]
			dictionaries += int64(2|(p&1)) << (11 + p/2)
			if dictionaries > 2<<30 {
				return 0, nil
			}
		default:
			return 0, nil
		}
		s.bcj = coders == 2
		if s.bcj && string(h.take(7)) != "\x04\x03\x03\x01\x03\x01\x00" {
			return 0, nil
		}
	}
	if h.next() != 12 {
		return 0, nil
	}
	left = maxTotal
	for i := range streams {
		s := &streams[i]
		s.size = h.number(left)
		left -= s.size
		if s.bcj && h.number(s.size) != s.size || s.size >= 1<<20 && int64(s.size) > 200*int64(s.packed) ||
			encoded && (s.size > max7zHeader || s.packed > max7zHeader) {
			return 0, nil
		}
	}
	id = h.next()
	if id == 10 {
		h.skipCRC(n)
		id = h.next()
	}
	if id != 0 {
		return 0, nil
	}
	id = h.next()
	if id == 8 {
		id = h.next()
		files := n
		if id == 13 {
			files = 0
			for i := range streams {
				count := h.number(maxEntries - files)
				if count == 0 {
					return 0, nil
				}
				streams[i].files = count
				files += count
			}
			id = h.next()
		}
		if id == 9 {
			for _, s := range streams {
				left := s.size
				for range s.files - 1 {
					left -= h.number(min(left, maxEntry))
				}
				if left > maxEntry {
					return 0, nil
				}
			}
			id = h.next()
		} else if files != n {
			return 0, nil
		}
		if id == 10 {
			h.skipCRC(files)
			id = h.next()
		}
		if id != 0 {
			return 0, nil
		}
		id = h.next()
	}
	if h.bad || id != 0 {
		return 0, nil
	}
	return offset, streams
}

func checkSevenZip(r io.ReaderAt, size int64) error {
	var start [32]byte
	if _, err := r.ReadAt(start[:], 0); err != nil || string(start[:7]) != "7z\xbc\xaf\x27\x1c\x00" {
		return errArchive
	}
	le := binary.LittleEndian
	offset, length := le.Uint64(start[12:]), le.Uint64(start[20:])
	if offset > uint64(size) || length > max7zHeader || offset+length+32 != uint64(size) || le.Uint32(start[8:]) != crc32.ChecksumIEEE(start[12:]) {
		return errArchive
	}
	h := sevenHeader{buf: make([]byte, length)}
	if _, err := r.ReadAt(h.buf, 32+int64(offset)); err != nil || le.Uint32(start[28:]) != crc32.ChecksumIEEE(h.buf) {
		return errArchive
	}
	id := h.next()
	if id == 23 { // NOTE: EncodedHeader
		pos, streams := h.streams(int(offset), true)
		if len(streams) != 1 || len(h.buf) != 0 {
			return errArchive
		}
		s := streams[0]
		b, err := s.decodeHeader(io.NewSectionReader(r, int64(32+pos), int64(s.packed)))
		if err != nil {
			return err
		}
		h.buf, offset = b, uint64(pos)
		id = h.next()
	}
	if id != 1 || h.next() != 4 {
		return errArchive
	}
	_, streams := h.streams(int(offset), false)
	if len(streams) == 0 || h.next() != 5 {
		return errArchive
	}
	files := h.number(maxEntries)
	members := 0
	for _, s := range streams {
		members += s.files
	}
	// NOTE: Empty streams have no entries in the size or digest arrays.
	empty := 0
	for range 32 {
		property := h.next()
		if property == 0 {
			if h.next() == 0 && !h.bad && len(h.buf) == 0 && files-empty == members {
				return nil
			}
			break
		}
		value := h.take(h.number(len(h.buf)))
		if property == 14 {
			if len(value) != (files+7)/8 || empty != 0 {
				return errArchive
			}
			empty = sevenBitCount(value, files)
		}
	}
	return errArchive
}

package importer

import (
	"archive/zip"
	"bytes"
	"encoding/binary"
	"errors"
	"io"
	"io/fs"
	"slices"
	"strings"
)

const (
	maxEntries   = 10_000
	maxEntry     = 128 << 20
	maxTotal     = 1 << 30
	zipEncrypted = 1 | 1<<6 | 1<<13 // NOTE: Encryption, strong encryption or masked header.
)

var errArchive = errors.New("压缩包损坏、包含不安全的条目或超出安全限制")

type archive map[string]*zip.File

// NOTE: Bound the directory before archive/zip allocates a File per header.
func directory(r io.ReaderAt, size int64) ([]byte, int64, error) {
	const endLen = 22
	tail := make([]byte, min(size, endLen+65535))
	if len(tail) < endLen {
		return nil, 0, errArchive
	}
	if _, err := r.ReadAt(tail, size-int64(len(tail))); err != nil {
		return nil, 0, errArchive
	}
	i := bytes.LastIndex(tail[:len(tail)-endLen+4], []byte("PK\x05\x06"))
	if i < 0 {
		return nil, 0, errArchive
	}
	end := tail[i:]
	le := binary.LittleEndian
	count := le.Uint16(end[10:])
	n := le.Uint32(end[12:])
	offset := int64(le.Uint32(end[16:]))
	if le.Uint32(end[4:]) != 0 || le.Uint16(end[8:]) != count || count == 0 || count > maxEntries ||
		n > 4<<20 || offset+int64(n) != size-int64(len(end)) || endLen+int(le.Uint16(end[20:])) != len(end) {
		return nil, 0, errArchive
	}
	data := make([]byte, n)
	if _, err := r.ReadAt(data, offset); err != nil {
		return nil, 0, errArchive
	}
	return data, offset, nil
}

func openArchive(r io.ReaderAt, size int64) (archive, error) {
	dir, offset, err := directory(r, size)
	if err != nil {
		return nil, err
	}
	zr, err := zip.NewReader(r, size)
	if err != nil || len(zr.File) > maxEntries {
		return nil, errArchive
	}
	files := make(archive, len(zr.File))
	var total uint64
	type span struct{ start, end int64 }
	spans := make([]span, 0, len(zr.File))
	for _, f := range zr.File {
		name := strings.TrimSuffix(f.Name, "/")
		if name == "." || !fs.ValidPath(name) || strings.ContainsAny(name, "\\:\x00") || len(name) > 1024 ||
			(!f.Mode().IsRegular() && f.Mode().Type() != fs.ModeDir) || files[name] != nil {
			return nil, errArchive
		}
		if f.Flags&zipEncrypted != 0 || strings.EqualFold(name, "META-INF/encryption.xml") {
			return nil, errEncrypted
		}
		c, u := f.CompressedSize64, f.UncompressedSize64
		if c > uint64(size) || u > maxEntry || (c == 0 && u != 0) || (u >= 1<<20 && u > 200*c) ||
			(f.Method != zip.Store && f.Method != zip.Deflate) || (f.Method == zip.Store && c != u) {
			return nil, errArchive
		}
		total += u
		if total > maxTotal || (total >= 1<<20 && total > 200*uint64(size)) || len(dir) < 46 {
			return nil, errArchive
		}

		// NOTE: archive/zip trusts the directory flags and name, not the local header.
		le := binary.LittleEndian
		start := int64(le.Uint32(dir[42:]))
		n := 46 + len(f.Name) + len(f.Extra) + len(f.Comment)
		if len(dir) < n {
			return nil, errArchive
		}
		dir = dir[n:]
		local := make([]byte, 30+len(f.Name))
		if _, err := r.ReadAt(local, start); err != nil || string(local[:4]) != "PK\x03\x04" ||
			int(le.Uint16(local[26:])) != len(f.Name) || string(local[30:]) != f.Name || le.Uint16(local[8:]) != f.Method {
			return nil, errArchive
		}
		if le.Uint16(local[6:])&zipEncrypted != 0 {
			return nil, errEncrypted
		}
		end := start + int64(len(local)) + int64(le.Uint16(local[28:])) + int64(c)
		if end > offset {
			return nil, errArchive
		}
		spans = append(spans, span{start, end})
		if !f.Mode().IsDir() {
			files[name] = f
		}
	}
	slices.SortFunc(spans, func(a, b span) int { return int(a.start - b.start) })
	if len(dir) != 0 || len(spans) == 0 || spans[0].start != 0 {
		return nil, errArchive
	}
	for i := 1; i < len(spans); i++ {
		if spans[i].start < spans[i-1].end {
			return nil, errArchive
		}
	}
	return files, nil
}

// NOTE: Read through EOF for CRC verification without trusting the declared size.
func readEntry(f *zip.File, limit int) ([]byte, error) {
	if f == nil || f.UncompressedSize64 > uint64(limit) || f.CompressedSize64 > uint64(limit)+(1<<20) {
		return nil, errArchive
	}
	r, err := f.Open()
	if err != nil {
		return nil, errArchive
	}
	defer func() { _ = r.Close() }()
	b, err := io.ReadAll(io.LimitReader(r, int64(limit)+1))
	if err != nil || len(b) > limit {
		return nil, errArchive
	}
	return b, nil
}

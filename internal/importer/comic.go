package importer

import (
	"archive/tar"
	"archive/zip"
	"bytes"
	"hash/crc32"
	"io"
	"io/fs"
	"os"
	"path"
	"strings"

	"github.com/bodgit/sevenzip"
	"github.com/nwaples/rardecode/v2"
)

type comic struct {
	zip           *zip.Writer
	seen          map[string]bool
	size, total   int64
	pages         int64
	first, info   string
	cover, header []byte
	meta          Metadata
}

func renderComic(f *os.File, size int64, format string, dst io.Writer) (Metadata, error) {
	c := comic{zip: zip.NewWriter(dst), seen: make(map[string]bool), size: size, header: make([]byte, 256<<10)}
	var err error
	switch format {
	case "cbt":
		err = c.tar(f)
	case "cbr":
		err = c.rar(f)
	case "cb7":
		err = c.sevenZip(f)
	}
	if err != nil {
		return Metadata{}, err
	}
	if c.first == "" {
		return Metadata{}, errInvalid
	}
	if c.zip.Close() != nil {
		return Metadata{}, errRead
	}
	c.meta.Cover = c.cover
	return c.meta, nil
}

// NOTE: Solid archives require reading even ignored entries to EOF in order.
func (c *comic) add(name string, mode fs.FileMode, size int64, src io.Reader, crc uint32) error {
	if name != "./" {
		name = strings.TrimPrefix(name, "./")
	}
	if mode.IsDir() {
		name = strings.TrimSuffix(name, "/")
	}
	if len(c.seen) >= maxEntries || c.seen[name] || len(name) > 1024 || !fs.ValidPath(name) || strings.ContainsAny(name, "\\:\x00\r\n") ||
		(!mode.IsRegular() && mode.Type() != fs.ModeDir) || mode.IsDir() && size != 0 || !mode.IsDir() && name == "." || size < 0 || size > maxEntry {
		return errArchive
	}
	c.seen[name] = true
	c.total += size
	if c.total > maxTotal || c.total >= 1<<20 && c.total > 200*c.size {
		return errArchive
	}
	if mode.IsDir() {
		return nil
	}
	r := io.LimitReader(src, size+1)
	hash := crc32.NewIEEE()
	if crc != 0 {
		r = io.TeeReader(r, hash)
	}
	visible := !strings.HasPrefix(name, ".") && !strings.Contains(name, "/.") && !strings.HasPrefix(name, "__MACOSX/")
	dst := io.Discard
	var info bytes.Buffer
	var header []byte
	switch {
	case visible && imageName(name):
		c.pages += size
		if c.pages > maxBook {
			return errSize
		}
		header = c.header[:min(size, int64(len(c.header)))]
		if c.first == "" || naturalLess(name, c.first) {
			c.first, c.cover = name, nil
			if size <= maxCover {
				c.cover = make([]byte, size)
				header = c.cover
			}
		}
		if _, err := io.ReadFull(r, header); err != nil || !validImageHeader(header, int(size)) {
			return errInvalid
		}
		var err error
		dst, err = c.zip.CreateHeader(&zip.FileHeader{Name: name, Method: zip.Store})
		if err != nil {
			return errRead
		}
		if _, err = dst.Write(header); err != nil {
			return errRead
		}
	case visible && strings.EqualFold(path.Base(name), "ComicInfo.xml") && size <= 512<<10 && (c.info == "" || name < c.info):
		c.info, dst = name, &info
	}
	n, err := io.Copy(dst, r)
	if err != nil || n+int64(len(header)) != size || crc != 0 && hash.Sum32() != crc {
		return errArchive
	}
	if info.Len() != 0 {
		c.meta = comicInfo(info.Bytes())
	}
	return nil
}

func (c *comic) tar(r io.Reader) error {
	tr := tar.NewReader(r)
	for {
		h, err := tr.Next()
		if err == io.EOF {
			return nil
		}
		if err != nil || h.Typeflag != tar.TypeReg && h.Typeflag != tar.TypeDir || h.Linkname != "" {
			return errArchive
		}
		if err := c.add(h.Name, h.FileInfo().Mode(), h.Size, tr, 0); err != nil {
			return err
		}
	}
}

func (c *comic) rar(r io.Reader) error {
	ar, err := rardecode.NewReader(r, rardecode.MaxDictionarySize(64<<20))
	if err != nil {
		return errArchive
	}
	for {
		h, err := ar.Next()
		if err == io.EOF {
			return nil
		}
		if err != nil || h.UnKnownSize || h.LinkType != 0 || h.LinkTarget != "" || h.PackedSize < 0 || h.PackedSize > c.size ||
			h.UnPackedSize >= 1<<20 && h.UnPackedSize > 200*h.PackedSize {
			return errArchive
		}
		if h.Encrypted || h.HeaderEncrypted {
			return errEncrypted
		}
		if err := c.add(h.Name, h.Mode(), h.UnPackedSize, ar, 0); err != nil {
			return err
		}
	}
}

func (c *comic) sevenZip(r io.ReaderAt) error {
	if err := checkSevenZip(r, c.size); err != nil {
		return err
	}
	ar, err := sevenzip.NewReader(r, c.size)
	if err != nil || len(ar.File) > maxEntries {
		return errArchive
	}
	for _, h := range ar.File {
		if h.UncompressedSize > maxEntry {
			return errArchive
		}
		rc, err := h.Open()
		if err != nil {
			return errArchive
		}
		err = c.add(h.Name, h.Mode(), int64(h.UncompressedSize), rc, h.CRC32)
		if closeErr := rc.Close(); closeErr != nil {
			return errArchive
		}
		if err != nil {
			return err
		}
	}
	return nil
}

package importer

import (
	"bytes"
	"encoding/binary"
	"image/jpeg"
	"image/png"
	"path"
	"strings"
)

func imageName(name string) bool {
	switch strings.ToLower(path.Ext(name)) {
	case ".jpg", ".jpeg", ".png", ".webp":
		return true
	}
	return false
}

// NOTE: Decode headers only to bound memory independently of pixel count.
func coverImage(data []byte) []byte {
	if len(data) > maxCover || !validImageHeader(data, len(data)) {
		return nil
	}
	return data
}

func validImageHeader(data []byte, size int) bool {
	if len(data) < 12 {
		return false
	}
	var w, h int
	switch {
	case data[0] == 0xff && data[1] == 0xd8:
		cfg, err := jpeg.DecodeConfig(bytes.NewReader(data))
		if err != nil {
			return false
		}
		w, h = cfg.Width, cfg.Height
	case string(data[:8]) == "\x89PNG\r\n\x1a\n":
		cfg, err := png.DecodeConfig(bytes.NewReader(data))
		if err != nil {
			return false
		}
		w, h = cfg.Width, cfg.Height
	case string(data[:4]) == "RIFF" && string(data[8:12]) == "WEBP":
		w, h = webpSize(data, size)
	}
	return w > 0 && h > 0 && w <= 32768 && h <= 32768 && int64(w)*int64(h) <= 64_000_000
}

func webpSize(b []byte, size int) (int, int) {
	le := binary.LittleEndian
	if len(b) < 20 || le.Uint32(b[4:]) != uint32(size-8) || le.Uint32(b[16:]) > uint32(size-20) {
		return 0, 0
	}
	chunk := b[20:min(len(b), 20+int(le.Uint32(b[16:])))]
	switch string(b[12:16]) {
	case "VP8 ":
		if len(chunk) >= 10 && string(chunk[3:6]) == "\x9d\x01\x2a" {
			return int(le.Uint16(chunk[6:]) & 0x3fff), int(le.Uint16(chunk[8:]) & 0x3fff)
		}
	case "VP8L":
		if len(chunk) >= 5 && chunk[0] == 0x2f {
			bits := le.Uint32(chunk[1:])
			return int(bits&0x3fff) + 1, int(bits>>14&0x3fff) + 1
		}
	case "VP8X":
		if len(chunk) == 10 {
			return int(le.Uint32(chunk[3:])>>8) + 1, int(le.Uint32(chunk[6:])>>8) + 1
		}
	}
	return 0, 0
}

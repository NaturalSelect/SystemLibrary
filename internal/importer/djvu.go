package importer

import (
	"encoding/binary"
	"io"
)

func inspectDjvu(r io.Reader, size int64) (Metadata, error) {
	var header [34]byte
	if _, err := io.ReadFull(r, header[:]); err != nil || string(header[:8]) != "AT&TFORM" {
		return Metadata{}, errInvalid
	}
	length := int64(binary.BigEndian.Uint32(header[8:]))
	chunk := int64(binary.BigEndian.Uint32(header[20:]))
	if length+12 > size || chunk+12 > length {
		return Metadata{}, errInvalid
	}
	be := binary.BigEndian
	switch string(header[12:20]) {
	case "DJVUINFO":
		if chunk < 5 || be.Uint16(header[24:]) == 0 || be.Uint16(header[26:]) == 0 {
			return Metadata{}, errInvalid
		}
	case "DJVMDIRM":
		// NOTE: Indirect DjVu files reference separate documents outside the uploaded file.
		if chunk < 3 || header[24]&0x80 == 0 || be.Uint16(header[25:]) == 0 || int64(be.Uint16(header[25:]))*4+3 > chunk {
			return Metadata{}, errInvalid
		}
	default:
		return Metadata{}, errInvalid
	}
	return Metadata{}, nil
}

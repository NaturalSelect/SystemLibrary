package main

import (
	"encoding/hex"
	"os"
	"path/filepath"
	"testing"

	"SystemLibrary/internal/importer"
)

func TestDjvuInspect(t *testing.T) {
	file := filepath.Join(t.TempDir(), "blank.djvu")
	for _, tt := range []struct {
		data  string
		valid bool
	}{
		{"41542654464f524d00000016444a5655494e464f0000000a012c00c818002c011601", true},
		{"41542654464f524d00000016444a5655494e464f0000000a012c00c818002c01", false},
		{"41542654464f524d00000016444a5655494e464f0000000a000000c818002c011601", false},
		{"41424344", false},
	} {
		data, err := hex.DecodeString(tt.data)
		if err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(file, data, 0600); err != nil {
			t.Fatal(err)
		}
		if _, err := importer.Inspect(file, "djvu"); (err == nil) != tt.valid {
			t.Fatalf("valid=%v: %v", tt.valid, err)
		}
	}
}

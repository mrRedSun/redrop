package webcontract

import (
	"path"
	"strings"
)

// FileTypeForPath classifies a file by its final extension, including dotfiles.
func FileTypeForPath(name string) FileType {
	if t, ok := typesByExtension[strings.ToLower(path.Ext(name))]; ok {
		return t
	}
	return FallbackType
}

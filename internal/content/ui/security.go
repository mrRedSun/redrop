package ui

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io/fs"
)

// Security scripts are the end-to-end encryption's classic scripts, built by
// web/scripts/build-security.ts into dist/security/ beside the manifest.
// Each is self-contained and served at a stable URL, never under Prefix: a
// registered service worker updates in place only at its registration URL,
// and the intake pages pin their one script by exact path. They are not
// manifest assets, so no page policy can reach them through a manifest walk.
const (
	WorkerScript = "e2e-sw.js"     // the decrypting worker, /__redrop/e2e-sw.js
	IntakeScript = "e2e-intake.js" // the app origin's intake, /e2e/intake.js
	HelperScript = "e2e-helper.js" // the content origin's helper, /__redrop/e2e-intake.js
)

var securityScripts = []string{WorkerScript, IntakeScript, HelperScript}

// Script is one validated security script.
type Script struct {
	Body []byte
	ETag string
}

// readSecurity reads every security script; each must exist and be non-empty.
func readSecurity(root fs.FS) (map[string]Script, error) {
	out := make(map[string]Script, len(securityScripts))
	for _, name := range securityScripts {
		body, err := readBounded(root, "security/"+name, maxAssetBytes)
		if err != nil {
			return nil, fmt.Errorf("security script %s: %w", name, err)
		}
		if len(body) == 0 {
			return nil, fmt.Errorf("security script %s is empty", name)
		}
		sum := sha256.Sum256(body)
		out[name] = Script{Body: body, ETag: `"` + hex.EncodeToString(sum[:]) + `"`}
	}
	return out, nil
}

// Security returns a security script by name. Names are the constants above,
// so an unknown name is a programming error.
func (a *Assets) Security(name string) Script {
	s, ok := a.security[name]
	if !ok {
		panic("share assets: unknown security script " + name)
	}
	return s
}

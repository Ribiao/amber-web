package desktop

import (
	"encoding/json"
	"net/http"
	"runtime"
	"strconv"
	"strings"
)

// The source defaults are shared by direct go builds and both packagers.
// Only the three explicit release fields are overridable at link time.
var (
	releaseVersion = "0.12.0"
	releaseBuild   = "40"
	releaseCommit  string
)

// Version is deliberately separate from deployment status. Never include
// machine names, listener addresses, paths or HC session data here.
type Version struct {
	Version string `json:"version"`
	Build   string `json:"build"`
	Commit  string `json:"commit,omitempty"`
	OS      string `json:"os"`
	Arch    string `json:"arch"`
	Assets  string `json:"assets"`
}

func CurrentVersion() Version {
	_, assets := static()
	return Version{
		Version: releaseVersion, Build: releaseBuild, Commit: releaseCommit,
		OS: runtime.GOOS, Arch: runtime.GOARCH, Assets: strings.TrimPrefix(assets, "v="),
	}
}

func serveVersion(w http.ResponseWriter, r *http.Request) {
	data, _ := json.Marshal(CurrentVersion())
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Content-Length", strconv.Itoa(len(data)))
	if r.Method != http.MethodHead {
		_, _ = w.Write(data)
	}
}

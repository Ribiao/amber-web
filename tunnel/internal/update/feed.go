// Package update checks the fixed Amber Web release channel and updates
// installed copies. It never accepts a download URL or a command from a browser.
package update

import (
	"amber/internal/sysproxy"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"
)

const (
	releaseBase = "https://github.com/Ribiao/amber-web/releases/download/"
	latestURL   = "https://api.github.com/repos/Ribiao/amber-web/releases/latest"
	maxPackage  = 64 << 20
	maxManifest = 64 << 10
)

var (
	semver       = regexp.MustCompile(`^(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})$`)
	validHash    = regexp.MustCompile(`^[0-9a-f]{64}$`)
	errNetwork   = errors.New("无法连接 GitHub，请稍后重试")
	errThrottled = errors.New("GitHub 暂时限制访问，请稍后再试")
	errMetadata  = errors.New("发布信息不完整，无法验证安装包")
	errIntegrity = errors.New("安装包校验不通过，已停止升级")
	errLocal     = errors.New("无法写入更新目录，请检查权限和磁盘空间")
	errStale     = errors.New("发布版本已变化，请重新检查更新")
)

// Compilers and the UI both use three decimal components, without build
// metadata. A re-upload with the same tag must never replace a running build.
func compare(a, b string) int {
	av, bv := strings.Split(a, "."), strings.Split(b, ".")
	for i := 0; i < 3; i++ {
		x, _ := strconv.Atoi(av[i])
		y, _ := strconv.Atoi(bv[i])
		if x != y {
			return x - y
		}
	}
	return 0
}

func packageName(platform, arch string) string {
	switch platform + "-" + arch {
	case "windows-amd64", "darwin-arm64":
		return "amber-web-" + platform + "-" + arch + ".zip"
	case "linux-amd64", "linux-arm64":
		return "amber-web-linux-" + arch + ".tar.gz"
	}
	return ""
}

type asset struct {
	Name   string
	Size   int64
	Digest string
	State  string
}

type release struct {
	Version       string
	Package, Sums asset
}

func (r release) id() string {
	if r.Package.Digest == "" {
		return ""
	}
	return r.Version + "-" + r.Package.Digest
}

func parseRelease(data []byte, current, name string) (release, error) {
	var in struct {
		Tag               string `json:"tag_name"`
		Prerelease, Draft bool
		Assets            []asset
	}
	if json.Unmarshal(data, &in) != nil || in.Draft || in.Prerelease || !strings.HasPrefix(in.Tag, "v") ||
		!semver.MatchString(in.Tag[1:]) || !semver.MatchString(current) {
		return release{}, errMetadata
	}
	r := release{Version: in.Tag[1:]}
	if compare(r.Version, current) <= 0 {
		return r, nil
	}
	for _, a := range in.Assets {
		var dest *asset
		var limit int64
		switch a.Name {
		case "SHA256SUMS":
			dest, limit = &r.Sums, maxManifest
		case name:
			dest, limit = &r.Package, maxPackage
		default:
			continue
		}
		if dest.Name != "" || a.Size <= 0 || a.Size > limit || a.State != "uploaded" || !strings.HasPrefix(a.Digest, "sha256:") {
			return release{}, errMetadata
		}
		a.Digest = strings.TrimPrefix(a.Digest, "sha256:")
		if !validHash.MatchString(a.Digest) {
			return release{}, errMetadata
		}
		*dest = a
	}
	if r.Package.Name == "" || r.Sums.Name == "" {
		return release{}, errMetadata
	}
	return r, nil
}

type feed struct {
	client        *http.Client
	current, name string
}

func github(version, platform, arch string) feed {
	tr := http.DefaultTransport.(*http.Transport).Clone()
	tr.Proxy = sysproxy.Update
	tr.ResponseHeaderTimeout = 30 * time.Second
	tr.DisableCompression = true
	tr.IdleConnTimeout = 30 * time.Second
	return feed{client: &http.Client{Transport: tr, CheckRedirect: allowRedirect}, current: version, name: packageName(platform, arch)}
}

func allowRedirect(req *http.Request, via []*http.Request) error {
	// Do not follow renamed repositories, short URLs, downgrades or arbitrary CDNs.
	if len(via) > 0 && len(via) <= 3 && via[0].URL.Host == "github.com" && req.URL.Scheme == "https" && req.URL.User == nil {
		switch req.URL.Host {
		case "release-assets.githubusercontent.com", "objects.githubusercontent.com", "github-releases.githubusercontent.com":
			req.Header.Del("Referer")
			return nil
		}
	}
	return errNetwork
}

func (f feed) get(ctx context.Context, url string, offset int64) (*http.Response, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return nil, errMetadata
	}
	req.Header.Set("User-Agent", "Amber-Web/"+f.current)
	req.Header.Set("Accept-Encoding", "identity")
	if url == latestURL {
		req.Header.Set("Accept", "application/vnd.github+json")
	}
	if offset > 0 {
		req.Header.Set("Range", fmt.Sprintf("bytes=%d-", offset))
	}
	res, err := f.client.Do(req)
	if err != nil {
		return nil, errNetwork
	} // Never return a signed redirect URL or proxy credentials.
	if res.StatusCode == http.StatusOK || offset > 0 && res.StatusCode == http.StatusPartialContent {
		return res, nil
	}
	res.Body.Close()
	if res.StatusCode == http.StatusForbidden || res.StatusCode == http.StatusTooManyRequests {
		// Do not retry immediately like an interrupted byte stream.
		return nil, errThrottled
	}
	return nil, errNetwork
}
func (f feed) small(ctx context.Context, url string, limit int64) ([]byte, error) {
	ctx, cancel := context.WithTimeout(ctx, 45*time.Second)
	defer cancel()
	r, err := f.get(ctx, url, 0)
	if err != nil {
		return nil, err
	}
	defer r.Body.Close()
	b, err := io.ReadAll(io.LimitReader(r.Body, limit+1))
	if err != nil {
		return nil, errNetwork
	}
	if int64(len(b)) > limit {
		return nil, errMetadata
	}
	return b, nil
}

func (f feed) latest(ctx context.Context) (release, error) {
	b, err := f.small(ctx, latestURL, 1<<20)
	if err != nil {
		return release{}, err
	}
	return parseRelease(b, f.current, f.name)
}

func (r release) url(a asset) string { return releaseBase + "v" + r.Version + "/" + a.Name }

func (f feed) verifyManifest(ctx context.Context, r release) error {
	b, err := f.small(ctx, r.url(r.Sums), r.Sums.Size)
	if err != nil {
		return err
	}
	sum := sha256.Sum256(b)
	if int64(len(b)) != r.Sums.Size || hex.EncodeToString(sum[:]) != r.Sums.Digest {
		return errIntegrity
	}
	found := false
	for _, line := range bytes.Split(b, []byte{'\n'}) {
		fields := strings.Fields(string(line))
		if len(fields) == 0 {
			continue
		}
		if len(fields) != 2 {
			return errMetadata
		}
		file := strings.TrimPrefix(strings.TrimPrefix(fields[1], "*"), "./")
		if file != r.Package.Name {
			continue
		}
		if found || fields[0] != r.Package.Digest {
			return errIntegrity
		}
		found = true
	}
	if !found {
		return errIntegrity
	}
	return nil
}

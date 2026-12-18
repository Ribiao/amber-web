package update

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

type trip func(*http.Request) (*http.Response, error)

func (t trip) RoundTrip(r *http.Request) (*http.Response, error) { return t(r) }

func response(code int, data []byte) *http.Response {
	return &http.Response{StatusCode: code, Header: make(http.Header), Body: io.NopCloser(bytes.NewReader(data)), ContentLength: int64(len(data))}
}
func fixture(version string, data []byte) (release, []byte, []byte) {
	name := packageName(runtime.GOOS, runtime.GOARCH)
	pkg := asset{Name: name, Size: int64(len(data)), Digest: fmt.Sprintf("%x", sha256.Sum256(data)), State: "uploaded"}
	b := []byte(fmt.Sprintf("%s  %s\n", pkg.Digest, name))
	sums := asset{Name: "SHA256SUMS", Size: int64(len(b)), Digest: fmt.Sprintf("%x", sha256.Sum256(b)), State: "uploaded"}
	r := release{version, pkg, sums}
	pkg.Digest = "sha256:" + pkg.Digest
	sums.Digest = "sha256:" + sums.Digest
	info, _ := json.Marshal(map[string]any{"tag_name": "v" + version, "assets": []asset{pkg, sums}})
	return r, info, b
}

func TestReleaseSelection(t *testing.T) {
	for _, pair := range []struct {
		a, b  string
		newer bool
	}{
		{"0.10.0", "0.9.9", true}, {"0.9.1", "0.9.0", true}, {"1.0.0", "0.999.99", true},
		{"3.4.5", "3.4.5", false}, {"0.8.11", "0.9.0", false},
	} {
		expected, b, _ := fixture(pair.a, []byte("installer"))
		r, err := parseRelease(b, pair.b, expected.Package.Name)
		if err != nil || r.Version != pair.a || (r.id() != "") != pair.newer {
			t.Fatal(pair, err, r)
		}
	}
	r, b, _ := fixture("0.10.0", []byte("installer"))
	for _, change := range []func(map[string]any){
		func(d map[string]any) { d["prerelease"] = true },
		func(d map[string]any) { d["draft"] = true },
		func(d map[string]any) { d["tag_name"] = "v0.10.0-rc.2" },
		func(d map[string]any) { d["tag_name"] = "v0.010.0" },
		func(d map[string]any) { d["tag_name"] = "../../../latest" },
		func(d map[string]any) { d["tag_name"] = "1.0.1" },
		func(d map[string]any) { d["assets"] = d["assets"].([]any)[:1] },
		func(d map[string]any) { a := d["assets"].([]any); d["assets"] = append(a, a[0]) },
		func(d map[string]any) { d["assets"].([]any)[0].(map[string]any)["Size"] = maxPackage + 1 },
		func(d map[string]any) { d["assets"].([]any)[0].(map[string]any)["Digest"] = "sha256:bad" },
		func(d map[string]any) { d["assets"].([]any)[0].(map[string]any)["Name"] = "amber-web-elsewhere.zip" },
		func(d map[string]any) { d["assets"].([]any)[1].(map[string]any)["State"] = "new" },
	} {
		var in map[string]any
		json.Unmarshal(b, &in)
		change(in)
		raw, _ := json.Marshal(in)
		if _, err := parseRelease(raw, "0.9.0", r.Package.Name); err == nil {
			t.Fatalf("accepted %s", raw)
		}
	}
	if packageName("windows", "amd64") != "amber-web-windows-amd64.zip" || packageName("darwin", "arm64") != "amber-web-darwin-arm64.zip" ||
		packageName("linux", "arm64") != "amber-web-linux-arm64.tar.gz" || packageName("linux", "amd64") != "amber-web-linux-amd64.tar.gz" ||
		packageName("windows", "386") != "" {
		t.Fatal("unsupported platform")
	}
}

func TestManifestAndOrigin(t *testing.T) {
	r, _, good := fixture("2.4.8", []byte("installer"))
	for i, body := range [][]byte{good, []byte("tamper"), bytes.Repeat(good, 2), bytes.Replace(good, []byte(r.Package.Name), []byte("wrong"), 1), bytes.Replace(good, []byte(r.Package.Digest), []byte(strings.Repeat("0", 64)), 1)} {
		s := r
		if i > 1 {
			s.Sums.Size = int64(len(body))
			s.Sums.Digest = fmt.Sprintf("%x", sha256.Sum256(body))
		}
		f := feed{client: &http.Client{Transport: trip(func(req *http.Request) (*http.Response, error) {
			if req.URL.String() != releaseBase+"v2.4.8/SHA256SUMS" || req.Header.Get("Authorization") != "" || req.Header.Get("Cookie") != "" {
				t.Error("untrusted request")
			}
			return response(200, body), nil
		})}}
		err := f.verifyManifest(t.Context(), s)
		if (err == nil) != (i == 0) {
			t.Fatal(i, err)
		}
	}
	makeReq := func(s string) *http.Request {
		u, err := url.Parse(s)
		if err != nil {
			t.Fatal(err)
		}
		return &http.Request{URL: u, Header: http.Header{"Referer": []string{"secret"}}}
	}
	via := []*http.Request{makeReq(r.url(r.Package))}
	goodRedirect := makeReq("https://release-assets.githubusercontent.com/github-production-release-asset/x")
	if allowRedirect(goodRedirect, via) != nil || goodRedirect.Header.Get("Referer") != "" {
		t.Fatal("asset CDN failed")
	}
	for _, u := range []string{"https://not-allowed.example", "http://objects.githubusercontent.com/a", "https://a@objects.githubusercontent.com/a", "https://objects.githubusercontent.com:99/a", "https://objects.githubusercontent.com.example/a"} {
		if allowRedirect(makeReq(u), via) == nil {
			t.Fatalf("accepted %s", u)
		}
	}
	if allowRedirect(goodRedirect, []*http.Request{makeReq(latestURL)}) == nil {
		t.Fatal("followed API rename")
	}
}

func TestPartialDownload(t *testing.T) {
	data := bytes.Repeat([]byte("a short release"), 4900)
	r, _, _ := fixture("1.0.7", data)
	prefix := data[:1507]
	for _, mode := range []string{"range", "ignored", "wrongRange", "damaged", "oversize", "badPrefix", "interrupted"} {
		t.Run(mode, func(t *testing.T) {
			dir := t.TempDir()
			path := filepath.Join(dir, "partial-"+r.Package.Digest)
			if mode != "interrupted" {
				initial := bytes.Clone(prefix)
				if mode == "badPrefix" {
					initial[0] ^= 1
				}
				if err := os.WriteFile(path, initial, 0600); err != nil {
					t.Fatal(err)
				}
			}
			var calls atomic.Int32
			f := feed{client: &http.Client{Transport: trip(func(req *http.Request) (*http.Response, error) {
				n := calls.Add(1)
				if mode == "interrupted" && n == 1 {
					if req.Header.Get("Range") != "" {
						t.Error("unexpected range")
					}
					res := response(200, prefix)
					res.ContentLength = -1
					return res, nil
				}
				if (mode == "badPrefix" || mode == "damaged") && n == 2 {
					if req.Header.Get("Range") != "" {
						t.Error("reused bad prefix")
					}
					full := bytes.Clone(data)
					if mode == "damaged" {
						full[len(full)-1] ^= 1
					}
					return response(200, full), nil
				}
				if req.Header.Get("Range") != "bytes=1507-" {
					t.Errorf("no resume %v", req.Header)
				}
				if mode == "ignored" {
					return response(200, data), nil
				}
				tail := bytes.Clone(data[len(prefix):])
				if mode == "damaged" {
					tail[1] ^= 1
				}
				if mode == "oversize" {
					tail = append(tail, '!')
				}
				res := response(206, tail)
				res.Header.Set("Content-Range", fmt.Sprintf("bytes %d-%d/%d", len(prefix), len(data)-1, len(data)))
				if mode == "wrongRange" {
					res.Header.Set("Content-Range", "bytes 0-6/7")
				}
				return res, nil
			})}}
			var progress int64
			name, err := f.download(t.Context(), r, dir, func(n int64) { progress = n })
			if mode == "damaged" || mode == "wrongRange" || mode == "oversize" {
				if !errors.Is(err, errIntegrity) {
					t.Fatal("expected rejection", err)
				}
				if _, e := os.Stat(path); !os.IsNotExist(e) {
					t.Fatal("kept corrupt bytes")
				}
				return
			}
			if err != nil || progress != int64(len(data)) {
				t.Fatal(name, progress, err)
			}
			got, _ := os.ReadFile(name)
			if !bytes.Equal(data, got) {
				t.Fatal("data mismatch")
			}
		})
	}
}

func TestCancelAndTimeout(t *testing.T) {
	r, _, _ := fixture("1.3.2", []byte("unavailable"))
	ctx, cancel := context.WithCancel(t.Context())
	f := feed{client: &http.Client{Transport: trip(func(req *http.Request) (*http.Response, error) {
		cancel()
		return nil, fmt.Errorf("secret session URL")
	})}}
	start := time.Now()
	_, err := f.download(ctx, r, t.TempDir(), func(int64) {})
	if !errors.Is(err, errNetwork) || strings.Contains(err.Error(), "secret") || time.Since(start) > time.Second {
		t.Fatal(err)
	}
}

// Opt-in interoperability check against the public repository. No artifact is run.
func TestLivePackages(t *testing.T) {
	if os.Getenv("AMBER_TEST_RELEASES") != "1" {
		t.Skip("set AMBER_TEST_RELEASES=1 to fetch published artifacts")
	}
	checkPackages(t, os.Getenv("AMBER_EXPECT_VERSION"), nil)
}

// Feed the candidate artifacts to the production updater before publication.
// Only the HTTP transport changes. A missing file can never fall back to GitHub.
func TestBuiltPackages(t *testing.T) {
	dir := os.Getenv("AMBER_PACKAGE_DIR")
	if dir == "" {
		t.Skip("set AMBER_PACKAGE_DIR to check local release artifacts")
	}
	version := os.Getenv("AMBER_EXPECT_VERSION")
	if !semver.MatchString(version) || version == "0.0.0" {
		t.Fatal("AMBER_EXPECT_VERSION must be a nonzero release version")
	}
	files, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	var assets []asset
	data := make(map[string][]byte)
	for _, file := range files {
		name := file.Name()
		body, err := os.ReadFile(filepath.Join(dir, name))
		if err != nil {
			t.Fatal(err)
		}
		data[releaseBase+"v"+version+"/"+name] = body
		assets = append(assets, asset{Name: name, State: "uploaded", Size: int64(len(body)),
			Digest: fmt.Sprintf("sha256:%x", sha256.Sum256(body))})
	}
	data[latestURL], err = json.Marshal(map[string]any{"tag_name": "v" + version, "assets": assets})
	if err != nil {
		t.Fatal(err)
	}
	checkPackages(t, version, trip(func(req *http.Request) (*http.Response, error) {
		if body, ok := data[req.URL.String()]; ok && req.Method == http.MethodGet {
			return response(http.StatusOK, body), nil
		}
		return nil, fmt.Errorf("unexpected request: %s", req.URL)
	}))
}

func checkPackages(t *testing.T, expected string, transport http.RoundTripper) {
	t.Helper()
	for _, pair := range [][2]string{{"windows", "amd64"}, {"linux", "amd64"}, {"linux", "arm64"}, {"darwin", "arm64"}} {
		platform, arch := pair[0], pair[1]
		t.Run(platform+"-"+arch, func(t *testing.T) {
			f := github("0.0.0", platform, arch)
			if transport != nil {
				f.client.Transport = transport
			}
			r, err := f.latest(t.Context())
			if err != nil {
				t.Fatal(err)
			}
			if expected != "" && r.Version != expected {
				t.Fatalf("expected %s, got %s", expected, r.Version)
			}
			if err = f.verifyManifest(t.Context(), r); err != nil {
				t.Fatal(err)
			}
			archive, err := f.download(t.Context(), r, t.TempDir(), func(int64) {})
			if err != nil {
				t.Fatal(err)
			}
			candidate, err := unpack(archive, t.TempDir(), platform, arch)
			if err != nil {
				t.Fatal(err)
			}
			if st, err := os.Stat(candidate); err != nil || st.Size() == 0 {
				t.Fatal("no candidate", err)
			}
			t.Log(r.Version, r.Package.Size)
		})
	}
}

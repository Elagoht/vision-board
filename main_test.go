package main

import (
	"io/fs"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func testHandler(t *testing.T) http.Handler {
	t.Helper()
	files, err := fs.Sub(webFS, "web")
	if err != nil {
		t.Fatal(err)
	}
	return newHandler(files)
}

func get(t *testing.T, h http.Handler, method, path string) *httptest.ResponseRecorder {
	t.Helper()
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(method, path, nil))
	return rec
}

func TestRootServesPlayground(t *testing.T) {
	rec := get(t, testHandler(t), http.MethodGet, "/")
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", rec.Code)
	}
	if !strings.Contains(rec.Body.String(), "<title>Vision Board Playground</title>") {
		t.Fatal("root path does not serve playground.html")
	}
}

func TestEmbeddedFilesServed(t *testing.T) {
	h := testHandler(t)
	for path, contentType := range map[string]string{
		"/index.html":               "text/html",
		"/playground.html":          "text/html",
		"/board.js":                 "text/javascript",
		"/store.js":                 "text/javascript",
		"/editor.js":                "text/javascript",
		"/export-png.js":            "text/javascript",
		"/board.css":                "text/css",
		"/fonts/fonts.css":          "text/css",
		"/fonts/caveat-latin.woff2": "font/woff2",
		"/fonts/OFL.txt":            "text/plain",
	} {
		rec := get(t, h, http.MethodGet, path)
		if rec.Code != http.StatusOK {
			t.Errorf("%s: status = %d, want 200", path, rec.Code)
			continue
		}
		if got := rec.Header().Get("Content-Type"); !strings.HasPrefix(got, contentType) {
			t.Errorf("%s: Content-Type = %q, want %s", path, got, contentType)
		}
	}
}

// The board page is opened via URLs like index.html?edit=1: if it were redirected, the editor would open inside the editor.
func TestIndexNotRedirected(t *testing.T) {
	rec := get(t, testHandler(t), http.MethodGet, "/index.html?edit=1&r=16x9")
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), "board.js") {
		t.Fatalf("status = %d, Location = %q; index.html must be served directly", rec.Code, rec.Header().Get("Location"))
	}
}

func TestSecurityHeaders(t *testing.T) {
	rec := get(t, testHandler(t), http.MethodGet, "/index.html")
	for _, name := range []string{"Content-Security-Policy", "X-Content-Type-Options", "Referrer-Policy"} {
		if rec.Header().Get(name) == "" {
			t.Errorf("%s header missing", name)
		}
	}
}

func TestNotFoundAndTraversal(t *testing.T) {
	h := testHandler(t)
	for _, path := range []string{"/missing.html", "/../main.go", "/%2e%2e/main.go", "/web/index.html"} {
		if rec := get(t, h, http.MethodGet, path); rec.Code == http.StatusOK {
			t.Errorf("%s: status = 200, want error", path)
		}
	}
}

func TestOnlyGetAndHead(t *testing.T) {
	h := testHandler(t)
	if rec := get(t, h, http.MethodHead, "/"); rec.Code != http.StatusOK {
		t.Errorf("HEAD: status = %d, want 200", rec.Code)
	}
	if rec := get(t, h, http.MethodPost, "/"); rec.Code != http.StatusMethodNotAllowed {
		t.Errorf("POST: status = %d, want 405", rec.Code)
	}
}

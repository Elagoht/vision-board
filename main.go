// vision-board serves a browser-based vision board editor from a single binary.
//
// The whole app is the static files under web/, embedded into the binary.
// The server stores no data: boards and images live in each user's own browser (localStorage).
package main

import (
	"bytes"
	"context"
	"embed"
	"errors"
	"flag"
	"fmt"
	"io/fs"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"
)

//go:embed web
var webFS embed.FS

// version is set at build time via -ldflags "-X main.version=...".
var version = "dev"

// contentSecurityPolicy allows only same-origin resources. data: and blob: images are needed for images
// stored in localStorage and for PNG export; inline script/style is needed by playground.html.
const contentSecurityPolicy = "default-src 'self'; " +
	"script-src 'self' 'unsafe-inline'; " +
	"style-src 'self' 'unsafe-inline'; " +
	"img-src 'self' data: blob:; " +
	"font-src 'self' data:; " +
	"connect-src 'self'; " +
	"frame-src 'self'; " +
	"frame-ancestors 'self'; " +
	"base-uri 'none'; " +
	"form-action 'none'; " +
	"object-src 'none'"

// newHandler serves the embedded files; the root path opens the editor (playground.html).
func newHandler(files fs.FS) http.Handler {
	fileServer := http.FileServerFS(files)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h := w.Header()
		h.Set("Content-Security-Policy", contentSecurityPolicy)
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("Referrer-Policy", "no-referrer")
		h.Set("Cross-Origin-Opener-Policy", "same-origin")
		h.Set("Permissions-Policy", "camera=(), microphone=(), geolocation=()")
		// Embedded files have no modification time; make the browser always fetch the latest after a new release is deployed.
		h.Set("Cache-Control", "no-cache")

		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			h.Set("Allow", "GET, HEAD")
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		// http.FileServer redirects /index.html to /; since the board page is opened as index.html?...,
		// these two paths are served directly (the root path opens the editor).
		switch r.URL.Path {
		case "/":
			serveFile(w, r, files, "playground.html")
		case "/index.html":
			serveFile(w, r, files, "index.html")
		default:
			fileServer.ServeHTTP(w, r)
		}
	})
}

// serveFile serves an embedded file without any redirect.
func serveFile(w http.ResponseWriter, r *http.Request, files fs.FS, name string) {
	data, err := fs.ReadFile(files, name)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	http.ServeContent(w, r, name, time.Time{}, bytes.NewReader(data))
}

func run(ctx context.Context, args []string) error {
	flags := flag.NewFlagSet("vision-board", flag.ContinueOnError)
	addr := flags.String("addr", envOr("VISION_BOARD_ADDR", "127.0.0.1:8080"), "address to listen on (env: VISION_BOARD_ADDR)")
	showVersion := flags.Bool("version", false, "print the version and exit")
	if err := flags.Parse(args); err != nil {
		return err
	}
	if *showVersion {
		fmt.Println(version)
		return nil
	}

	files, err := fs.Sub(webFS, "web")
	if err != nil {
		return err
	}
	srv := &http.Server{
		Addr:              *addr,
		Handler:           newHandler(files),
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       10 * time.Second,
		WriteTimeout:      30 * time.Second,
		IdleTimeout:       120 * time.Second,
		MaxHeaderBytes:    16 << 10,
	}

	errc := make(chan error, 1)
	go func() {
		slog.Info("listening", "addr", *addr, "version", version)
		errc <- srv.ListenAndServe()
	}()

	select {
	case err := <-errc:
		return err
	case <-ctx.Done():
	}
	slog.Info("shutting down")
	shutdownCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	if err := srv.Shutdown(shutdownCtx); err != nil {
		return err
	}
	if err := <-errc; !errors.Is(err, http.ErrServerClosed) {
		return err
	}
	return nil
}

func envOr(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if err := run(ctx, os.Args[1:]); err != nil && !errors.Is(err, flag.ErrHelp) {
		slog.Error("error", "err", err)
		os.Exit(1)
	}
}

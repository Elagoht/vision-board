VERSION ?= $(shell git describe --tags --always --dirty 2>/dev/null || echo dev)
LDFLAGS := -s -w -X main.version=$(VERSION)
GOFLAGS := -trimpath

.PHONY: build run test dist clean

# Builds for this machine.
build:
	CGO_ENABLED=0 go build $(GOFLAGS) -ldflags '$(LDFLAGS)' -o vision-board .

run:
	go run . -addr 127.0.0.1:8080

test:
	go vet ./...
	go test ./...

# Builds for Linux servers (amd64 and arm64): dist/vision-board-linux-<arch>
dist:
	@mkdir -p dist
	for arch in amd64 arm64; do \
		CGO_ENABLED=0 GOOS=linux GOARCH=$$arch go build $(GOFLAGS) -ldflags '$(LDFLAGS)' -o dist/vision-board-linux-$$arch . ; \
	done

clean:
	rm -rf vision-board dist

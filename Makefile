PYTHON ?= python3
WAILS ?= wails

.PHONY: check build

check:
	$(PYTHON) contracts/verify.py
	cd runtime && go test -race ./... && go vet ./...
	npm --prefix desktop/frontend test
	npm --prefix desktop/frontend run test:ui
	npm --prefix desktop/frontend run build
	cd desktop && go test -race ./... && go vet ./...

build:
	cd runtime && go build -o .local/crew-runtime ./cmd/crew-runtime
	cd desktop && "$(WAILS)" build

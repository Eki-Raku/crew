FROM golang:1.26-trixie
WORKDIR /src/runtime
COPY runtime/go.* ./
RUN go mod download
COPY runtime ./
RUN go test -run '^TestStopOwnedLiveChildAndPreserveOtherHost$' ./execution && \
    go build -trimpath -o /opt/check/crew-runtime ./cmd/crew-runtime && \
    GOOS=windows GOARCH=amd64 CGO_ENABLED=0 go build -trimpath -o /opt/windows/crew-runtime.exe ./cmd/crew-runtime
COPY fixture.go /src/fixture.go
RUN go build -trimpath -o /opt/check/fixture /src/fixture.go && \
    GOOS=windows GOARCH=amd64 CGO_ENABLED=0 go build -trimpath -o /opt/windows/fixture.exe /src/fixture.go
RUN useradd -m verifier && install -d -o verifier -g verifier /evidence
USER verifier

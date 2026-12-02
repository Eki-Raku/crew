FROM debian:trixie-slim AS session
RUN apt-get update && apt-get install -y --no-install-recommends \
    at-spi2-core dbus-x11 fonts-noto-cjk openbox python3-pyatspi \
    xauth xclip xdotool x11-utils x11-apps x11-xserver-utils xvfb \
    && rm -rf /var/lib/apt/lists/*
RUN useradd --create-home --shell /bin/bash verifier

FROM golang:1.26-trixie AS builder
RUN apt-get update && apt-get install -y --no-install-recommends \
    libgtk-3-dev libwebkit2gtk-4.1-dev nodejs npm fakeroot \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /src
COPY runtime runtime
COPY desktop desktop
COPY verification/platforms/fixture.go /src/fixture.go
COPY verification/platforms/package.sh /src/package.sh
ARG CHECK_MODE=m0
RUN sh /src/package.sh "$CHECK_MODE"

FROM session AS installed
COPY --from=builder /out /out
RUN apt-get update && apt-get install -y --no-install-recommends scrot /out/crew-platform-check.deb && rm -rf /var/lib/apt/lists/*

FROM installed AS handoff-git
RUN apt-get update && apt-get install -y --no-install-recommends git && rm -rf /var/lib/apt/lists/*

FROM installed AS channel-disable
RUN apt-get update && apt-get install -y --no-install-recommends curl && rm -rf /var/lib/apt/lists/*

FROM installed AS standard

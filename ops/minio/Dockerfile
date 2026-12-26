# The upstream project ended public binary/container builds. Build the exact
# published community release source instead of pulling vanished registry tags.
FROM golang:1.24-alpine AS build
ARG COMPONENT
ARG RELEASE
ARG SOURCE_COMMIT
ENV CGO_ENABLED=0 GOTOOLCHAIN=local MINIO_RELEASE=RELEASE MC_RELEASE=RELEASE
RUN apk add --no-cache git ca-certificates
RUN case "$COMPONENT" in minio|mc) ;; *) exit 2 ;; esac && \
    git clone --depth 1 --branch "$RELEASE" "https://github.com/minio/$COMPONENT.git" /source && \
    test "$(git -C /source rev-parse HEAD)" = "$SOURCE_COMMIT"
WORKDIR /source
RUN mkdir -p /out/bin /out/licenses && \
    go build -mod=readonly -trimpath -ldflags "$(go run buildscripts/gen-ldflags.go)" \
    -o "/out/bin/$COMPONENT" . && \
    cp LICENSE /out/licenses/LICENSE && \
    cp CREDITS /out/licenses/CREDITS

FROM alpine:3.22 AS runtime
RUN apk add --no-cache ca-certificates curl
COPY --from=build /out/bin/ /usr/local/bin/
COPY --from=build /out/licenses/ /usr/share/licenses/minio/
FROM runtime AS server
RUN mkdir -p /data
VOLUME ["/data"]
ENTRYPOINT ["minio"]
FROM runtime AS client
ENTRYPOINT ["mc"]

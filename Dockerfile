FROM --platform=$BUILDPLATFORM node:22-alpine AS frontend
WORKDIR /web
COPY web/package*.json ./
RUN npm ci --no-audit --no-fund
COPY LICENSE NOTICE /
COPY web/ ./
RUN npm run build

FROM --platform=$BUILDPLATFORM golang:1.26-alpine AS backend
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY *.go schema.sql ./
COPY internal ./internal
ARG TARGETOS TARGETARCH
RUN CGO_ENABLED=0 GOOS=$TARGETOS GOARCH=$TARGETARCH go build -trimpath -ldflags='-s -w' -o /SystemLibrary .
RUN mkdir /data

FROM alpine:3.23
LABEL org.opencontainers.image.licenses="LicenseRef-PerryLink-AGPLNC-1.0"
WORKDIR /app
COPY --from=backend /SystemLibrary ./SystemLibrary
COPY --from=frontend /web/dist ./web/dist
COPY --from=backend --chown=10001:10001 /data /data
ENV BOOK_DIR=/data
USER 10001:10001
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 CMD ["wget", "-q", "-O", "/dev/null", "http://127.0.0.1:8080/healthz"]
ENTRYPOINT ["/app/SystemLibrary"]

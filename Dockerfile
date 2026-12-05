# syntax=docker/dockerfile:1
# Runtime is distroless: Node only, no shell, no package manager, non-root (uid 65532).
# gcr.io / docker.io can be filtered from Iran: point both FROM lines at your registry mirror if needed.

FROM busybox:1.37 AS prep
# distroless has no shell to mkdir/chown, so the data dir is prepared here
RUN mkdir -p /out/data && chown 65532:65532 /out/data

FROM gcr.io/distroless/nodejs22-debian12:nonroot
WORKDIR /app
COPY --from=prep --chown=65532:65532 /out/data /data
COPY package.json ./
COPY src ./src
COPY public ./public
COPY scripts ./scripts
ENV NODE_ENV=production DB_PATH=/data/app.db PORT=8080
VOLUME /data
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s \
  CMD ["/nodejs/bin/node", "-e", "fetch('http://127.0.0.1:8080/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
# the image's entrypoint is node itself
CMD ["--disable-warning=ExperimentalWarning", "src/server.js"]

# syntax=docker/dockerfile:1
# Runtime is distroless: Node only, no shell, no package manager, non-root (uid 65532).
# gcr.io / docker.io can be filtered from Iran: point both FROM lines at your registry mirror if needed.

FROM busybox:1.38 AS prep
# distroless has no shell to mkdir/chown, so the data dir is prepared here
RUN mkdir -p /out/data && chown 65532:65532 /out/data

# Vazirmatn (OFL) from the npm registry, pinned; only the variable woff2 is kept. Fails the build if it is missing.
FROM node:22-alpine AS fonts
WORKDIR /f
RUN npm pack vazirmatn@33.0.3 --silent && tar xzf vazirmatn-33.0.3.tgz \
 && f="$(find package -name 'Vazirmatn\[wght\].woff2' | head -1)" \
 && { [ -n "$f" ] || f="$(find package -name 'Vazirmatn*wght*.woff2' ! -name '*RD*' ! -name '*UI*' ! -name '*NL*' | head -1)"; } \
 && test -s "$f" \
 && mkdir -p /out && cp "$f" /out/Vazirmatn.woff2

FROM gcr.io/distroless/nodejs22-debian12:nonroot
WORKDIR /app
COPY --from=prep --chown=65532:65532 /out/data /data
COPY package.json ./
COPY src ./src
COPY public ./public
COPY --from=fonts /out/Vazirmatn.woff2 ./public/fonts/Vazirmatn.woff2
COPY scripts ./scripts
ENV NODE_ENV=production DB_PATH=/data/app.db PORT=8080
VOLUME /data
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s \
  CMD ["/nodejs/bin/node", "-e", "fetch('http://127.0.0.1:8080/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
# the image's entrypoint is node itself
CMD ["--disable-warning=ExperimentalWarning", "src/server.js"]

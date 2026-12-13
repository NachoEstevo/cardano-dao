ARG TARGETARCH
FROM node:22.23.5-bookworm-slim@sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb AS node-base
WORKDIR /opt/cardo

FROM node-base AS aiken-amd64
ADD --checksum=sha256:c378acccdaf9533f3375ea623c948d3dcb21f7e8c5ecbb741162c53653470b13 https://github.com/aiken-lang/aiken/releases/download/v1.1.24/aiken-x86_64-unknown-linux-musl.tar.gz /tmp/aiken.tar.gz

FROM node-base AS aiken-arm64
ADD --checksum=sha256:faea24b60ca753c3efe65ff1bd1db62622088575e1702349c5b84a75ab26b4bc https://github.com/aiken-lang/aiken/releases/download/v1.1.24/aiken-aarch64-unknown-linux-musl.tar.gz /tmp/aiken.tar.gz

FROM aiken-${TARGETARCH} AS contract
# Supply OpenSSL with the same public trust anchors as the pinned Node runtime.
ENV SSL_CERT_FILE=/tmp/ca.pem
RUN node -e "require('node:fs').writeFileSync(process.env.SSL_CERT_FILE,require('node:tls').rootCertificates.join('\\n'))"
RUN tar -xzf /tmp/aiken.tar.gz --strip-components=1 -C /usr/local/bin --wildcards '*/aiken' && aiken --version
COPY cardano/treasury/ cardano/treasury/
RUN aiken build cardano/treasury && aiken check -D cardano/treasury

FROM node-base AS site
WORKDIR /opt/cardo/landing/a-sala-oscura
COPY landing/a-sala-oscura/package*.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY landing/a-sala-oscura/ ./
RUN npm run build:hosted

FROM node-base AS runtime
COPY cardano/package*.json cardano/
COPY platform/package*.json platform/
RUN --mount=type=cache,target=/root/.npm npm ci --prefix cardano --ignore-scripts --no-audit --no-fund \
 && npm ci --prefix platform --ignore-scripts --no-audit --no-fund
COPY package.json ./
COPY platform/ platform/
COPY cardano/ cardano/
COPY web/ web/
COPY deploy/migrate.js deploy/
COPY --from=contract /opt/cardo/cardano/treasury/plutus.json cardano/treasury/
COPY --from=site /opt/cardo/landing/a-sala-oscura/dist/index.html landing/a-sala-oscura/dist/
COPY --from=site /opt/cardo/landing/a-sala-oscura/dist/assets/ landing/a-sala-oscura/dist/assets/
COPY landing/a-sala-oscura/public/ landing/a-sala-oscura/public/
USER node
CMD ["node","platform/run.js","--hosted"]

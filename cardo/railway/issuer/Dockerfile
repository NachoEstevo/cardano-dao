FROM node:22.23.5-bookworm-slim@sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb
WORKDIR /opt/cardo
ENV NODE_ENV=production
COPY cardano/package*.json cardano/
RUN npm ci --prefix cardano --ignore-scripts --no-fund --no-audit
COPY . ./
# Node gives the mounted order directory to uid 1000 and drops privileges
# before opening a database or starting any network connections.
CMD ["node","platform/mainnet/private-start.js"]

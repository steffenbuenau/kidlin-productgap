# Reproducible image of the clean room app. Every base is pinned by digest, npm
# installs exactly the lockfile, and the build rewrites timestamps to the commit
# time, so anyone can rebuild this commit and get the same image digest.
# The digest is what the confidential container policy measures.

ARG NODE_IMAGE=node:22-alpine@sha256:2dcba0c1231f6aeb65339ab6c76a46f4c1e5f697de5a48243abdcbf50edbc498
ARG FFMPEG_IMAGE=mwader/static-ffmpeg:7.1@sha256:a8090df5f5608daef387e1b2e93b98aaacb4d92153ad904e7d715c725724fca4

FROM ${FFMPEG_IMAGE} AS ffmpeg

FROM ${NODE_IMAGE} AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund && rm -rf /root/.npm

FROM ${NODE_IMAGE}
COPY --from=ffmpeg /ffmpeg /ffprobe /usr/local/bin/
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY package.json server.js ./
COPY lib ./lib
COPY public ./public
ENV NODE_ENV=production PORT=3000 DATA_DIR=/tmp/kidlin-data
USER node
EXPOSE 3000
CMD ["node", "server.js"]

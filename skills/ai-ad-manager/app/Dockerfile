# Graphed builds the service image from this Dockerfile.
FROM node:24-slim

WORKDIR /app

# Install deps first for better layer caching. node_modules is excluded from the
# uploaded archive, so the build installs fresh here, exactly as the lockfile says.
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund

# Headless Chromium for the creative editor's server-side renders (src/editor.js),
# plus fallback fonts so glyphs the ad's web font lacks (✓, emoji) still draw.
# Installed as root (apt), then made readable for the non-root runtime user.
ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright
RUN npx playwright install --with-deps --only-shell chromium \
 && apt-get update && apt-get install -y --no-install-recommends fonts-dejavu-core fonts-noto-color-emoji \
 && rm -rf /var/lib/apt/lists/* \
 && chmod -R a+rX /ms-playwright

# App source, owned by root and read-only for the runtime user.
COPY . .

# Run as the image's unprivileged `node` user, never root. Chromium tries its own
# sandbox first and falls back to --no-sandbox only if the container blocks it.
USER node

# graphed.yaml declares port 3000; the platform sets PORT and hits /health.
ENV PORT=3000
EXPOSE 3000

CMD ["npm", "start"]

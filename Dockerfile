# ---------- build ----------
FROM node:26-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY shared/package.json shared/
COPY server/package.json server/
COPY web/package.json web/
RUN npm ci
# Only the sources: never local data, .env files or other leftovers (see also .dockerignore).
COPY shared/index.d.ts shared/
COPY server/tsconfig.json server/
COPY server/src server/src
COPY web/index.html web/tsconfig.json web/vite.config.ts web/
COPY web/public web/public
COPY web/src web/src
RUN npm run build

# ---------- runtime ----------
FROM node:26-alpine
ENV NODE_ENV=production \
    PORT=8080 \
    DATA_DIR=/data \
    WEB_DIST=/app/web/dist
WORKDIR /app
COPY package.json package-lock.json ./
COPY shared/package.json shared/
COPY server/package.json server/
COPY web/package.json web/
RUN npm ci --omit=dev && npm cache clean --force
COPY --from=build /app/server/dist server/dist
COPY --from=build /app/web/dist web/dist
# The release version the settings show (read by server/src/version.ts).
COPY version.txt ./
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME ["/data"]
EXPOSE 8080
# Checks the address MC Console listens on (HOST), or loopback when it listens on every interface.
HEALTHCHECK --interval=30s --timeout=5s CMD node -e "const h=process.env.HOST||'0.0.0.0';const a=h==='0.0.0.0'||h==='::'?'127.0.0.1':h.includes(':')?'['+h+']':h;fetch('http://'+a+':'+process.env.PORT+'/api/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "server/dist/index.js"]

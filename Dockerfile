FROM node:22-bookworm-slim AS backend
WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3000 DATABASE_PATH=/data/buji.sqlite
RUN mkdir /data && chown node:node /data
COPY package.json ./
COPY backend/ ./backend/
USER node
EXPOSE 3000
CMD ["node", "backend/server.js"]

FROM nginx:stable-alpine AS frontend
COPY deploy/nginx.conf /etc/nginx/conf.d/default.conf
COPY frontend/ /usr/share/nginx/html/

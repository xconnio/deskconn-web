# share.deskconn.com. Built from the repository root: it uses the web app's package.json and src/.
#   docker build -f share/Dockerfile .
FROM --platform=$BUILDPLATFORM node:22-alpine AS builder

WORKDIR /app
COPY package.json package-lock.json ./
RUN apk add --no-cache git && npm ci
COPY . .
RUN npm run share:build

FROM nginx:alpine-slim

COPY --from=builder /app/dist-share /usr/share/nginx/html
COPY share/nginx.conf /etc/nginx/conf.d/default.conf
COPY share/docker-entrypoint.sh /docker-entrypoint.sh

EXPOSE 80

ENTRYPOINT ["/docker-entrypoint.sh"]
CMD ["nginx", "-g", "daemon off;"]

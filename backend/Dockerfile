FROM node:22-bullseye AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
RUN npm run build
RUN npm prune --omit=dev

FROM node:22-bullseye
WORKDIR /app
COPY --from=build /app/dist ./dist
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/package.json ./package.json
ENV NODE_ENV=production
# ROLE=all (default) runs the API and workers in one process; set ROLE=api / ROLE=worker
# to split them and scale workers horizontally against the same Redis/Postgres.
CMD ["node", "dist/index.js"]

FROM oven/bun:1.3.9-debian AS build
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --production
COPY src ./src
COPY scripts ./scripts
RUN bun run model:prepare

FROM oven/bun:1.3.9-debian
WORKDIR /app
COPY --from=build /app /app
COPY migrations ./migrations
COPY fixtures ./fixtures
USER bun
CMD ["bun", "src/api/main.ts"]

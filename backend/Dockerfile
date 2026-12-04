# syntax=docker/dockerfile:1
# Stage cuối (runtime) là mặc định. Stage `tools` dùng cho service seed (D-031); `demo-tools` cho demo một lệnh (D-066).
FROM node:22-bookworm-slim AS base
RUN apt-get update -y && apt-get install -y --no-install-recommends openssl ca-certificates \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /app

# Toàn bộ dependency (kể cả dev) để build và chạy seed
FROM base AS deps
COPY package.json package-lock.json ./
RUN npm ci

FROM deps AS build
COPY prisma ./prisma
COPY prisma.config.ts ./
# Prisma 7 sinh client vào src/generated/prisma (tsc build ra dist); generate không cần DATABASE_URL
RUN npx prisma generate
COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
RUN npm run build

# Chỉ dependency production (gồm prisma CLI + dotenv, cần cho `migrate deploy` khi khởi động)
FROM base AS prod-deps
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

# Công cụ: seed demo (tsx + dev deps + src + prisma + data). KHÔNG dùng để chạy server.
FROM build AS tools
ENV CHECKPOINT_DISABLE=1
COPY data ./data
USER node
CMD ["node_modules/.bin/tsx", "prisma/seed.ts"]

# Khởi tạo demo một lệnh (D-066): tools + scripts/ (generator, demo-init.sh). Chỉ docker-compose.demo.yml dùng.
# Seed nhiều (D-084, prisma/seed-rich.ts + prisma/seed-data/rich/) đã nằm sẵn trong prisma/ và src/ của stage tools.
# scripts/ chỉ được COPY ở stage này, nên image runtime production không chứa nó (kiểm bằng docker run ... ls).
FROM tools AS demo-tools
COPY scripts ./scripts
CMD ["sh", "scripts/demo-init.sh"]

FROM base AS runtime
# D-094: runtime không cần npm (entrypoint chỉ gọi node và prisma từ node_modules); gỡ npm đi 1 lớp phụ thuộc
# đi kèm image gốc (cross-spawn, tar, brace-expansion... của npm) khỏi bề mặt tấn công và khỏi kết quả Trivy.
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx
ENV NODE_ENV=production HOST=0.0.0.0 PORT=4000 CHECKPOINT_DISABLE=1
COPY --chown=node:node --from=prod-deps /app/node_modules ./node_modules
COPY --chown=node:node --from=build /app/dist ./dist
COPY --chown=node:node package.json ./
COPY --chown=node:node prisma ./prisma
COPY --chown=node:node prisma.config.ts ./
# Danh mục tỉnh/phường (đọc lúc khởi động, fail-fast nếu thiếu)
COPY --chown=node:node data ./data
# Ảnh tĩnh phục vụ tại /uploads (ảnh seed trong uploads/seed). Volume named khởi tạo từ nội dung này,
# nên thư mục phải thuộc user node để backend ghi được ảnh tải lên.
COPY --chown=node:node uploads ./uploads
# Entrypoint (docker-entrypoint.sh): kiểm env (thoát trước khi migrate nếu sai) -> migrate -> exec node (PID 1 nhận SIGTERM; kết hợp
# `init: true` ở compose). Không dùng npx/mạng. Là tệp riêng thay vì heredoc để hadolint (D-092) phân tích được Dockerfile.
COPY --chmod=755 docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
USER node
EXPOSE 4000
HEALTHCHECK --interval=15s --timeout=5s --start-period=30s --retries=5 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:4000/api/v1/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
ENTRYPOINT ["docker-entrypoint.sh"]

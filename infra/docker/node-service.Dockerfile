# Imagen de cualquier servicio NestJS del monorepo (V2.2). Se construye desde la raíz del repositorio:
#   docker build -f infra/docker/node-service.Dockerfile --build-arg SERVICE_DIR=services/externos/booking-simulado .
# Los BFF GraphQL (BFF-1) usan además la librería packages/graphql-bff:
#   docker build -f infra/docker/node-service.Dockerfile --build-arg SERVICE_DIR=services/bff/web \
#     --build-arg EXTRA_WORKSPACES=packages/graphql-bff .
# Etapa 1 instala las dependencias del servicio y de sus librerías, y compila todo. Etapa 2 solo copia lo necesario y corre como
# usuario sin privilegios.
FROM node:24.22.1-alpine AS build
ARG SERVICE_DIR
# Librerías del monorepo que el servicio usa además de packages/shared (separadas por espacios). Vacío en casi todos.
ARG EXTRA_WORKSPACES=""
WORKDIR /repo
COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/
COPY packages/graphql-bff/package.json packages/graphql-bff/
COPY ${SERVICE_DIR}/package.json ${SERVICE_DIR}/
RUN extra="$(for w in ${EXTRA_WORKSPACES}; do printf -- '--workspace %s ' "$w"; done)" \
 && npm ci --no-audit --no-fund --workspace packages/shared ${extra} --workspace ${SERVICE_DIR} --include-workspace-root=false
COPY packages/shared packages/shared
COPY packages/graphql-bff packages/graphql-bff
COPY ${SERVICE_DIR} ${SERVICE_DIR}
# TypeScript es dependencia de desarrollo de la raíz (que no se instala aquí): se usa la misma versión del repositorio.
# `tsc -b` compila solo las referencias del servicio: graphql-bff únicamente en los BFF. Su `dist` vacío permite copiarlo siempre.
RUN extra="$(for w in ${EXTRA_WORKSPACES}; do printf -- '--workspace %s ' "$w"; done)" \
 && npm exec --yes --package=typescript@6.0.3 -- tsc -b ${SERVICE_DIR} \
 && npm prune --omit=dev --workspace packages/shared ${extra} --workspace ${SERVICE_DIR} --include-workspace-root=false \
 && mkdir -p packages/graphql-bff/dist

FROM node:24.22.1-alpine
ARG SERVICE_DIR
ENV NODE_ENV=production SERVICE_DIR=${SERVICE_DIR}
WORKDIR /repo
COPY --from=build /repo/node_modules node_modules
COPY --from=build /repo/packages/shared/package.json packages/shared/
COPY --from=build /repo/packages/shared/dist packages/shared/dist
COPY --from=build /repo/packages/graphql-bff/package.json packages/graphql-bff/
COPY --from=build /repo/packages/graphql-bff/dist packages/graphql-bff/dist
COPY --from=build /repo/${SERVICE_DIR}/package.json ${SERVICE_DIR}/
COPY --from=build /repo/${SERVICE_DIR}/dist ${SERVICE_DIR}/dist
# Los contratos que el servicio lee en tiempo de ejecución (p. ej. booking-inventory.proto para gRPC, bff-web.graphql).
COPY contract contract
USER node
CMD ["sh", "-c", "node --enable-source-maps ${SERVICE_DIR}/dist/main.js"]

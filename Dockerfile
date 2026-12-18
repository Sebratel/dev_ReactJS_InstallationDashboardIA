# Imagem de produção da API (que também serve a tela compilada).
#
# Duas particularidades deste repositório mudam o desenho de uma imagem comum:
#
# 1. O backend NÃO tem passo de build — `backend/api/src/index.ts` roda TypeScript
#    direto no Node 24 (suporte nativo, sem tsc/tsx). Só o FRONTEND precisa de
#    build (`npm run web:build`), e o resultado cai em `frontend/dist/`
#    (`frontend/vite.config.ts`) — por isso o stage de runtime copia `backend/`
#    inteiro e, de `frontend/`, só o `dist/`.
# 2. `backend/packages/*` e `backend/tools/*` NÃO são workspaces npm de verdade — não têm
#    `package.json` próprio (confirmado: só `frontend/package.json` existe além
#    do da raiz). São TypeScript puro, importado por caminho relativo e
#    resolvido contra o `node_modules` da raiz. Por isso um único `npm ci` na
#    raiz basta; não há `package.json` por pacote para copiar seletivamente.
#    `backend/api/src/*` importa de `backend/tools/` em runtime — hoje `backend/tools/layout/src/*`
#    (schema/validação/corte de layout) e `backend/tools/refresh/src/status.ts` (o bloco
#    `refresh` de `/api/saude`). Por isso `backend/` INTEIRO vai para o runtime:
#    a lista seletiva que existia aqui envelheceu e derrubou a imagem — ver o
#    comentário longo na própria linha `COPY`, e o guarda em
#    `backend/api/test/imagem-runtime.test.ts`.
# 3. Este monorepo guarda `yaml` (usado em runtime pelo carregamento de
#    backend/specs/layout) dentro de `devDependencies`, junto com `pg`/`mariadb`
#    (usados só pelas ferramentas de materialização, fora deste container).
#    `npm ci --omit=dev` quebraria a API em runtime. Por isso aqui é `npm ci`
#    completo — imagem um pouco maior, correção em vez de suposição.
#
# O `snapshot/` (371 MB, dado de cliente — CPF/RG/endereço) NUNCA entra nesta
# imagem: é volume, montado de fora (ver docker-compose.prod.yml).

FROM node:24-slim AS build
WORKDIR /repo
COPY . .
RUN npm ci
# A configuração do login da tela só existe no build (o Vite a embute no bundle), e o
# `.dockerignore` tira o `.env` da imagem: sem estes ARG a imagem saía SEM login, e a
# stack dependia de um `frontend/dist` compilado no host e montado por cima (PLANO-CARGA
# 3.1). Depois do `npm ci`, para trocar um valor não refazer a instalação. São a config
# pública do Firebase web — `VITE_TOKEN_INTERNO` (botão de desenvolvimento) fica de FORA.
ARG VITE_FIREBASE_API_KEY
ARG VITE_FIREBASE_AUTH_DOMAIN
ARG VITE_FIREBASE_PROJECT_ID
ARG VITE_FIREBASE_APP_ID
RUN npm run web:build

# QUAL VERSÃO ESTÁ NO AR (QA D-15). A stack constrói a imagem no Portainer e o
# `.dockerignore` tira o `.git/`, então dentro do contêiner não há de onde deduzir isso:
# este arquivo é a única resposta que a API tem.
#
# De onde sai o commit, nesta ordem:
#
#   1. O `ARG COMMIT`, quando quem constrói informa (o CI manda o sha do workflow).
#   2. O `.git/HEAD` do próprio contexto, que o `.dockerignore` deixa entrar junto com
#      `refs/` e `packed-refs` — alguns KB. É o que faz o build do Portainer, que clona
#      o repositório e constrói ali, sair identificado sem ninguém digitar nada.
#
# Quem lê o `.git` é `backend/api/src/versao.ts`, o MESMO código que a API usa para
# responder — não uma segunda implementação em shell que divergiria em silêncio.
#
# A `impressao` não depende de nenhuma das duas: é o sha256 do que de fato embarcou, e é
# ela que permite desconfiar de um commit errado. Duas imagens com a mesma impressão são
# a mesma coisa, tenham o commit que tiverem.
ARG COMMIT=""
RUN set -eu; \
    commit="$COMMIT"; \
    if [ -z "$commit" ]; then \
      commit=$(node -e "import('/repo/backend/api/src/versao.ts').then((m) => process.stdout.write(m.versaoDaInstancia('/repo').commit ?? ''))" || true); \
    fi; \
    impressao=$(find backend frontend/dist package.json package-lock.json -type f -print0 \
      | sort -z | xargs -0 sha256sum | sha256sum | cut -c1-16); \
    construido=$(date -u +%Y-%m-%dT%H:%M:%SZ); \
    printf '{"commit":"%s","construidoEm":"%s","impressao":"%s"}' \
      "$commit" "$construido" "$impressao" > /repo/versao.json; \
    cat /repo/versao.json

FROM node:24-slim AS runtime
WORKDIR /repo
ENV NODE_ENV=production

COPY --from=build /repo/node_modules ./node_modules
COPY --from=build /repo/package.json ./package.json
# Quem está no ar: commit, hora do build e impressão do conteúdo (`versao.ts`).
COPY --from=build /repo/versao.json ./versao.json

# `backend/` INTEIRO (api, packages, tools, specs), e a mudança tem motivo medido.
#
# Aqui havia `COPY /repo/tools/layout ./tools/layout`, justificado como
# "confirmado por grep: só tools/layout/ é importado em runtime". O grep estava
# certo no dia em que foi escrito e envelheceu em silêncio: `servidor.ts` passou
# a importar `tools/refresh/src/status.ts` (o Refresh Manager, ACHADOS #84) e a
# imagem parou de subir com `ERR_MODULE_NOT_FOUND` — **descoberto em 04/09/2026,
# na primeira vez que alguém rodou este container.** Ele foi escrito em
# `7642fab` e nunca havia sido executado.
#
# `backend/tools/` inteiro tem **1,2 MB** contra os 558 MB da imagem: a cópia seletiva
# economizava 0,2% e custava uma quebra silenciosa por import novo. Lista mantida
# à mão é dívida que vence sem aviso.
#
# `backend/api/test/imagem-runtime.test.ts` guarda isto: ele falha se a API passar a
# importar de um diretório que este Dockerfile não copia.
COPY --from=build /repo/backend ./backend

# O snapshot é volume — este mountpoint existe só para o container ter onde
# montar; nada é copiado para dentro da imagem aqui. `runtime/` recebe somente
# diagnóstico da API: separar os dois deixa o snapshot montado como leitura.
RUN mkdir -p /repo/snapshot /repo/runtime && chown node:node /repo/snapshot /repo/runtime

# Sem root (13/10/2026): `api` e `refresh` rodam como o usuário `node` (uid 1000) da
# imagem base. Só gravam no snapshot montado e em /tmp. Num servidor Linux, a pasta do
# snapshot no host tem de ser gravável pelo uid 1000 (`chown -R 1000:1000 <pasta>`) —
# docs/DEPLOY.md. (O estágio `cron`, que voltava a root, saiu em 17/10/2026.)
USER node

EXPOSE 3100

# 768, e o número é medido — era 10240, escolhido por estimativa (1536 até 17/10/2026 e
# 1024 até 24/10/2026).
#
# A API tem a mesma cota de 3 GB do dashboard Comercial. Medido em 16/10/2026,
# em um contêiner isolado de 3 GB, com a piscina em 1 worker de 512 MB:
#
#     200 aberturas simultâneas .... 200/200 OK; p95 3,82 s na primeira rajada
#     cache já aquecida ............ 200/200 OK; p95 256 ms; RSS pico 1827 MB
#
# Os 10240 anteriores autorizavam, junto com os 4 × 8192 MB da piscina de então,
# até 42 GB de heap numa máquina de 16 GB. O `mem_limit` do compose tem de ser
# derivado desta linha e revalidado dentro do cgroup.
#
# **768 desde 24/10/2026**, para caber o processo filho da busca ao vivo
# (`backend/api/src/geracao-em-processo.ts`, até 1024 MB de heap, um por vez) no mesmo
# `mem_limit`. O pai usa 34–42 MB de heap em produção (16/10/2026) mais o cache de
# respostas em memória (teto de 256 MB); 768 continua acima dos 512 de cada worker, então
# o que uma worker calcula o pai calcula no caminho de emergência (piscina parada).
#
# Heap autorizado hoje: 768 (aqui) + 2 × 512 (piscina) + 1024 (o filho ao vivo) = 2816 MB,
# dentro do `mem_limit: 3072m` do docker-compose.prod.yml, com 256 MB de folga.
# `backend/api/test/piscina-workers.test.ts` falha se os números saírem de sincronia.
CMD ["node", "--max-old-space-size=768", "--expose-gc", "backend/api/src/index.ts"]

# Frontend separado: entrega o bundle React e encaminha rotas dinâmicas para a
# API na rede Docker. TLS continua sob responsabilidade do proxy externo.
FROM nginxinc/nginx-unprivileged:1.29-alpine AS web
COPY --from=build /repo/frontend/dist /usr/share/nginx/html
COPY nginx.web.conf /etc/nginx/conf.d/default.conf
# Entrada pelo HUBBI (17/12/2026): o `frame-ancestors` do HTML segue o `HUB_ONLY` da stack.
# A entrada da imagem roda o envsubst em /etc/nginx/templates e grava em /tmp (o único
# lugar gravável: o contêiner é `read_only`). O filtro deixa o envsubst tocar só no
# HUB_ONLY, e o padrão `false` garante que a variável sempre existe — sem ela o
# `${HUB_ONLY}` ficaria cru no arquivo e o nginx não subiria.
COPY nginx.web-hub.conf.template /etc/nginx/templates/hub-only.conf.template
ENV NGINX_ENVSUBST_OUTPUT_DIR=/tmp \
    NGINX_ENVSUBST_FILTER=^HUB_ONLY$ \
    HUB_ONLY=false
EXPOSE 8080

FROM node:26-alpine
LABEL fr.aeroclim.application=conges
ENV NODE_ENV=production DATA_DIR=/app/data PORT=3000 TZ=Europe/Paris
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force

# Facultatifs : salaries.csv crée les comptes au tout premier démarrage, reglages.json contient les réglages demandés à la livraison
COPY server.js salaries.csv* reglages.json* ./
COPY src ./src
COPY public ./public

# Les fichiers doivent être lisibles par l'utilisateur « node », quels que soient leurs droits sur le serveur
RUN find . -path ./node_modules -prune -o -exec chmod a+rX {} + && mkdir -p data && chown node:node data
USER node
EXPOSE 3000
HEALTHCHECK --interval=20s --timeout=4s --start-period=15s --start-interval=1s --retries=3 \
  CMD wget -qO /dev/null http://127.0.0.1:3000/health || exit 1
CMD ["node", "--no-warnings=ExperimentalWarning", "server.js"]

FROM node:22-alpine

WORKDIR /app
COPY --chown=node:node . .

# サーバーとして動かす既定値（PC操作ツール・プラグインは無効）
ENV PORT=8787 \
    HOST=0.0.0.0 \
    SERVER_MODE=1 \
    DATA_DIR=/data

# Claude Code を頭脳に使うときだけ: docker build --build-arg INSTALL_CLAUDE=1 .
# （無料の頭脳 Groq / Gemini / OpenRouter / Ollama だけなら不要）
ARG INSTALL_CLAUDE=0
RUN if [ "$INSTALL_CLAUDE" = "1" ]; then npm install -g @anthropic-ai/claude-code; fi \
 && mkdir -p /data && chown node:node /data

USER node
EXPOSE 8787
VOLUME ["/data"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s CMD wget -qO- http://127.0.0.1:8787/healthz || exit 1

CMD ["node", "start.mjs"]

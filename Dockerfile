FROM node:22-slim

RUN apt-get update && apt-get install -y curl unzip ca-certificates \
    && curl -fsSL https://rclone.org/install.sh | bash \
    && npm install -g rclone-mcp \
    && apt-get clean && rm -rf /var/lib/apt/lists/*

COPY proxy.js /proxy.js
COPY start.sh /start.sh
RUN sed -i 's/\r$//' /start.sh && chmod +x /start.sh

CMD ["/start.sh"]

#!/bin/sh
set -e

mkdir -p /root/.config/rclone
if [ -n "$RCLONE_CONF_B64" ]; then
  echo "$RCLONE_CONF_B64" | base64 -d > /root/.config/rclone/rclone.conf
  chmod 600 /root/.config/rclone/rclone.conf
fi

env -u RCLONE_MCP_TOKEN rclone-mcp http --host 127.0.0.1 --port 3000 &
sleep 2
exec node /proxy.js

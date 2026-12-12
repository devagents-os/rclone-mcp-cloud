#!/bin/sh
set -e

mkdir -p /root/.config/rclone
if [ -n "$RCLONE_CONF_B64" ]; then
  echo "$RCLONE_CONF_B64" | base64 -d > /root/.config/rclone/rclone.conf
  chmod 600 /root/.config/rclone/rclone.conf
fi

exec rclone-mcp http --host 0.0.0.0 --port "${PORT:-10000}"

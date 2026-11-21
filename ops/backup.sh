#!/bin/sh
set -eu
umask 077
mkdir -p /backups
while true; do
  stamp=$(date -u +%Y%m%dT%H%M%SZ)
  tar -czf "/backups/uploads-$stamp.tar.gz" -C /uploads .
  if pg_dump -Fc -f "/backups/database-$stamp.dump.partial"; then
    mv "/backups/database-$stamp.dump.partial" "/backups/database-$stamp.dump"
    find /backups -name 'database-*.dump' -mtime +14 -delete
    find /backups -name 'uploads-*.tar.gz' -mtime +14 -delete
  else
    echo 'Database backup failed' >&2
  fi
  sleep 86400
done

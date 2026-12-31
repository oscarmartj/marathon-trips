# Backup and restore tools (task 8.6): PostgreSQL 16 client tools (pg_dump, pg_restore, psql), openssl and rclone.
# Used only by the "backup" service of deploy/docker-compose.prod.yml; the scripts are mounted, not copied in.
FROM postgres:16@sha256:8c56a5f8982cf54400049fdfa1887ac6c3894f9a3c2e1c96646a69a7b9751084
RUN apt-get update && apt-get install -y --no-install-recommends openssl rclone ca-certificates \
 && rm -rf /var/lib/apt/lists/*

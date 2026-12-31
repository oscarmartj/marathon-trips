-- Task 24.6: the queue of the hourly check that emails the owners when the system monitor needs attention.
-- Options as in apps/api/src/platform/jobs/queues.ts. Data only; no table changes.
-- Rollback (with the previous code running): SELECT pgboss.delete_queue('platform.monitor_alert');
SELECT pgboss.create_queue('platform.monitor_alert', '{"policy":"short","retryLimit":2,"retryDelay":300,"expireInSeconds":600,"deleteAfterSeconds":604800}'::jsonb);

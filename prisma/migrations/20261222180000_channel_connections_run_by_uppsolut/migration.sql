-- Uppsolut runs every channel-manager connection (DECISIONS.md, 2026-12-22). The column is no
-- longer read; it is set so that a rollback still shows every connection in the Osta console.
ALTER TABLE "ChannelConnection" ALTER COLUMN "managedBy" SET DEFAULT 'OSTA';
UPDATE "ChannelConnection" SET "managedBy" = 'OSTA' WHERE "managedBy" <> 'OSTA';

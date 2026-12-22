-- A connection always names its channel manager; no vendor is the default.
ALTER TABLE "ChannelConnection" ALTER COLUMN "provider" DROP DEFAULT;

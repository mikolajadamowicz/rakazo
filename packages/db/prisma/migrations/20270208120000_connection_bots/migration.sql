-- Additive: a member can limit one of their connections in a Space to the bots they choose.
-- Existing connections stay open to every bot.
ALTER TABLE "connections" ADD COLUMN "allBots" BOOLEAN NOT NULL DEFAULT true;

CREATE TABLE "connection_bots" (
  "id" TEXT NOT NULL,
  "connectionId" TEXT NOT NULL,
  "botId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "spaceId" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "connection_bots_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "connection_bots_connectionId_fkey" FOREIGN KEY ("connectionId")
    REFERENCES "connections"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "connection_bots_botId_fkey" FOREIGN KEY ("botId")
    REFERENCES "bots"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "connection_bots_spaceId_fkey" FOREIGN KEY ("spaceId")
    REFERENCES "spaces"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "connection_bots_connectionId_botId_key"
  ON "connection_bots"("connectionId", "botId");
CREATE INDEX "connection_bots_userId_spaceId_botId_idx"
  ON "connection_bots"("userId", "spaceId", "botId");

-- The owner reads and changes the bots chosen in the Space they act in.
ALTER TABLE "connection_bots" ENABLE ROW LEVEL SECURITY;
CREATE POLICY connection_bots_tenant ON "connection_bots"
  USING ("userId" = NULLIF(current_setting('app.user_id', true), '')
    AND "spaceId" = NULLIF(current_setting('app.space_id', true), ''));
CREATE POLICY connection_bots_system ON "connection_bots"
  USING ((SELECT app_rls_bypass()));

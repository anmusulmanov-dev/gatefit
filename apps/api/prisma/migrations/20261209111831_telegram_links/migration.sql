-- CreateTable
CREATE TABLE "telegram_links" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "staff_id" UUID NOT NULL,
    "chat_id" BIGINT,
    "code_hash" TEXT,
    "code_expires_at" TIMESTAMPTZ(3),
    "locale" TEXT NOT NULL DEFAULT 'uz',
    "location_id" UUID,
    "digest_enabled" BOOLEAN NOT NULL DEFAULT false,
    "digest_hour" SMALLINT NOT NULL DEFAULT 21,
    "last_digest_on" DATE,
    "linked_at" TIMESTAMPTZ(3),
    "revoked_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "deleted_at" TIMESTAMPTZ(3),

    CONSTRAINT "telegram_links_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "telegram_links_organization_id_staff_id_idx" ON "telegram_links"("organization_id", "staff_id");

-- CreateIndex
CREATE UNIQUE INDEX "telegram_links_organization_id_id_key" ON "telegram_links"("organization_id", "id");

-- AddForeignKey
ALTER TABLE "telegram_links" ADD CONSTRAINT "telegram_links_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "telegram_links" ADD CONSTRAINT "telegram_links_organization_id_staff_id_fkey" FOREIGN KEY ("organization_id", "staff_id") REFERENCES "staff"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "telegram_links" ADD CONSTRAINT "telegram_links_organization_id_location_id_fkey" FOREIGN KEY ("organization_id", "location_id") REFERENCES "locations"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- One active link per Telegram chat across all organizations, and one owner per code.
CREATE UNIQUE INDEX "telegram_links_active_chat_key" ON "telegram_links"("chat_id")
  WHERE "chat_id" IS NOT NULL AND "revoked_at" IS NULL AND "deleted_at" IS NULL;
CREATE UNIQUE INDEX "telegram_links_code_hash_key" ON "telegram_links"("code_hash")
  WHERE "code_hash" IS NOT NULL;
ALTER TABLE "telegram_links" ADD CONSTRAINT "telegram_links_digest_hour_check"
  CHECK ("digest_hour" BETWEEN 0 AND 23);
ALTER TABLE "telegram_links" ADD CONSTRAINT "telegram_links_locale_check"
  CHECK ("locale" IN ('uz', 'ru', 'en'));

-- ---------------------------------------------------------------------------
-- Row level security (docs/ADR/0001-multi-tenancy.md)
-- ---------------------------------------------------------------------------
ALTER TABLE telegram_links ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON telegram_links
  USING (organization_id = app_current_org())
  WITH CHECK (organization_id = app_current_org());

GRANT SELECT, INSERT, UPDATE ON telegram_links TO gatefit_app;

-- ---------------------------------------------------------------------------
-- Bot lookups (docs/ADR/0017-telegram-bot.md)
-- ---------------------------------------------------------------------------
-- A Telegram update carries a chat, not an organization. These functions, owned by
-- gatefit_migrator and so outside RLS, answer only which organization holds the chat's
-- link or the code; the work then happens inside that organization under RLS.

-- The organization whose active link is this chat.
CREATE FUNCTION telegram_organization_of_chat(p_chat_id bigint)
  RETURNS TABLE (organization_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT l.organization_id FROM telegram_links l
    WHERE l.chat_id = p_chat_id AND l.revoked_at IS NULL AND l.deleted_at IS NULL
  $$;

-- The organization of an unused, unexpired one-time code (given as its SHA-256).
CREATE FUNCTION telegram_organization_of_code(p_code_hash text, p_now timestamptz)
  RETURNS TABLE (organization_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT l.organization_id FROM telegram_links l
    WHERE l.code_hash = p_code_hash AND l.chat_id IS NULL AND l.code_expires_at > p_now
      AND l.revoked_at IS NULL AND l.deleted_at IS NULL
  $$;

-- Organizations with someone who asked for the daily digest.
CREATE FUNCTION jobs_organizations_with_telegram_digests()
  RETURNS TABLE (organization_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT DISTINCT l.organization_id FROM telegram_links l
    WHERE l.digest_enabled AND l.chat_id IS NOT NULL
      AND l.revoked_at IS NULL AND l.deleted_at IS NULL
  $$;

REVOKE ALL ON FUNCTION telegram_organization_of_chat(bigint) FROM PUBLIC;
REVOKE ALL ON FUNCTION telegram_organization_of_code(text, timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION jobs_organizations_with_telegram_digests() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION telegram_organization_of_chat(bigint) TO gatefit_app;
GRANT EXECUTE ON FUNCTION telegram_organization_of_code(text, timestamptz) TO gatefit_app;
GRANT EXECUTE ON FUNCTION jobs_organizations_with_telegram_digests() TO gatefit_app;

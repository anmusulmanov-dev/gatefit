-- CreateTable
CREATE TABLE "telegram_member_links" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "member_id" UUID NOT NULL,
    "chat_id" BIGINT NOT NULL,
    "phone" TEXT NOT NULL,
    "locale" TEXT NOT NULL DEFAULT 'uz',
    "selected" BOOLEAN NOT NULL DEFAULT false,
    "linked_at" TIMESTAMPTZ(3) NOT NULL,
    "revoked_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "deleted_at" TIMESTAMPTZ(3),

    CONSTRAINT "telegram_member_links_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "telegram_member_links_organization_id_member_id_idx" ON "telegram_member_links"("organization_id", "member_id");

-- CreateIndex
CREATE UNIQUE INDEX "telegram_member_links_organization_id_id_key" ON "telegram_member_links"("organization_id", "id");

-- AddForeignKey
ALTER TABLE "telegram_member_links" ADD CONSTRAINT "telegram_member_links_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "telegram_member_links" ADD CONSTRAINT "telegram_member_links_organization_id_member_id_fkey" FOREIGN KEY ("organization_id", "member_id") REFERENCES "members"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- One active link per chat and organization; one selected gym per chat.
CREATE UNIQUE INDEX "telegram_member_links_active_chat_key" ON "telegram_member_links"("organization_id", "chat_id")
  WHERE "revoked_at" IS NULL AND "deleted_at" IS NULL;
CREATE UNIQUE INDEX "telegram_member_links_selected_chat_key" ON "telegram_member_links"("chat_id")
  WHERE "selected" AND "revoked_at" IS NULL AND "deleted_at" IS NULL;
ALTER TABLE "telegram_member_links" ADD CONSTRAINT "telegram_member_links_locale_check"
  CHECK ("locale" IN ('uz', 'ru', 'en'));

-- ---------------------------------------------------------------------------
-- Row level security (docs/ADR/0001-multi-tenancy.md)
-- ---------------------------------------------------------------------------
ALTER TABLE telegram_member_links ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON telegram_member_links
  USING (organization_id = app_current_org())
  WITH CHECK (organization_id = app_current_org());

GRANT SELECT, INSERT, UPDATE ON telegram_member_links TO gatefit_app;

-- ---------------------------------------------------------------------------
-- Bot lookups (docs/ADR/0018-member-telegram-bot.md)
-- ---------------------------------------------------------------------------
-- Owned by gatefit_migrator, so outside RLS. They answer only which organizations to enter;
-- everything else happens inside each organization under RLS.

-- Organizations with a member of this phone, for a phone Telegram has confirmed belongs to
-- the person asking. Blocked and deleted organizations and archived members are left out.
CREATE FUNCTION telegram_member_organizations_by_phone(p_phone text)
  RETURNS TABLE (organization_id uuid, name text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT o.id, o.name FROM members m
    JOIN organizations o ON o.id = m.organization_id
    WHERE m.phone = p_phone AND m.deleted_at IS NULL
      AND o.deleted_at IS NULL AND o.status <> 'blocked'
    ORDER BY o.name, o.id
  $$;

-- The organizations a chat is linked to as a member, the selected one marked.
CREATE FUNCTION telegram_member_links_of_chat(p_chat_id bigint)
  RETURNS TABLE (organization_id uuid, name text, selected boolean)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT l.organization_id, o.name, l.selected FROM telegram_member_links l
    JOIN organizations o ON o.id = l.organization_id
    WHERE l.chat_id = p_chat_id AND l.revoked_at IS NULL AND l.deleted_at IS NULL
      AND o.deleted_at IS NULL AND o.status <> 'blocked'
    ORDER BY o.name, o.id
  $$;

REVOKE ALL ON FUNCTION telegram_member_organizations_by_phone(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION telegram_member_links_of_chat(bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION telegram_member_organizations_by_phone(text) TO gatefit_app;
GRANT EXECUTE ON FUNCTION telegram_member_links_of_chat(bigint) TO gatefit_app;

-- 有效合作夥伴的 PartnerID 不可重複。已軟刪的列不佔編號。
-- 不改、不刪既有資料。若仍有重複的有效編號，此索引會建立失敗，需先處理那幾筆。

CREATE UNIQUE INDEX IF NOT EXISTS partners_partner_id_active_unique
  ON public.partners ("PartnerID")
  WHERE deleted_at IS NULL;

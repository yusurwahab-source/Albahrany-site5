-- Transactions get their own list of steps: each transaction starts from the suggested list and
-- people rename, add, remove and reorder its steps, and name who is responsible for a step, with
-- tags. `std` keeps the key of the suggested step a row came from. The old table ws_deal_steps is
-- kept as it was and no longer read.
ALTER TABLE ws_deals ADD COLUMN owner TEXT NOT NULL DEFAULT '';

CREATE TABLE ws_deal_items (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  deal_id     INTEGER NOT NULL REFERENCES ws_deals(id),
  pos         INTEGER NOT NULL,
  label       TEXT NOT NULL,
  std         TEXT,
  owner       TEXT NOT NULL DEFAULT '',
  tags        TEXT NOT NULL DEFAULT '',
  on_date     TEXT,
  by_name     TEXT,
  note        TEXT,
  recorded_at TEXT,
  recorded_by TEXT,
  created_at  TEXT NOT NULL,
  created_by  TEXT NOT NULL
);
CREATE INDEX ws_deal_items_deal ON ws_deal_items (deal_id, pos);

-- every existing transaction gets the suggested steps, with what people recorded (one statement
-- per step: D1 limits the terms of a compound SELECT)
INSERT INTO ws_deal_items (deal_id, pos, label, std, on_date, by_name, note, recorded_at, recorded_by, created_at, created_by)
  SELECT d.id, 0, 'استلام طلب الزبون', 'request', s.on_date, s.by_name, s.note, s.recorded_at, s.recorded_by, d.created_at, d.created_by
  FROM ws_deals d LEFT JOIN ws_deal_steps s ON s.deal_id = d.id AND s.step = 'request';
INSERT INTO ws_deal_items (deal_id, pos, label, std, on_date, by_name, note, recorded_at, recorded_by, created_at, created_by)
  SELECT d.id, 1, 'دراسة أو تصميم أولي', 'study', s.on_date, s.by_name, s.note, s.recorded_at, s.recorded_by, d.created_at, d.created_by
  FROM ws_deals d LEFT JOIN ws_deal_steps s ON s.deal_id = d.id AND s.step = 'study';
INSERT INTO ws_deal_items (deal_id, pos, label, std, on_date, by_name, note, recorded_at, recorded_by, created_at, created_by)
  SELECT d.id, 2, 'عرض المورد', 'supplier_offer', s.on_date, s.by_name, s.note, s.recorded_at, s.recorded_by, d.created_at, d.created_by
  FROM ws_deals d LEFT JOIN ws_deal_steps s ON s.deal_id = d.id AND s.step = 'supplier_offer';
INSERT INTO ws_deal_items (deal_id, pos, label, std, on_date, by_name, note, recorded_at, recorded_by, created_at, created_by)
  SELECT d.id, 3, 'تسعير شركة المجموعة', 'group_offer', s.on_date, s.by_name, s.note, s.recorded_at, s.recorded_by, d.created_at, d.created_by
  FROM ws_deals d LEFT JOIN ws_deal_steps s ON s.deal_id = d.id AND s.step = 'group_offer';
INSERT INTO ws_deal_items (deal_id, pos, label, std, on_date, by_name, note, recorded_at, recorded_by, created_at, created_by)
  SELECT d.id, 4, 'عرض البحراني', 'our_offer', s.on_date, s.by_name, s.note, s.recorded_at, s.recorded_by, d.created_at, d.created_by
  FROM ws_deals d LEFT JOIN ws_deal_steps s ON s.deal_id = d.id AND s.step = 'our_offer';
INSERT INTO ws_deal_items (deal_id, pos, label, std, on_date, by_name, note, recorded_at, recorded_by, created_at, created_by)
  SELECT d.id, 5, 'اعتماد العرض وختمه', 'approved', s.on_date, s.by_name, s.note, s.recorded_at, s.recorded_by, d.created_at, d.created_by
  FROM ws_deals d LEFT JOIN ws_deal_steps s ON s.deal_id = d.id AND s.step = 'approved';
INSERT INTO ws_deal_items (deal_id, pos, label, std, on_date, by_name, note, recorded_at, recorded_by, created_at, created_by)
  SELECT d.id, 6, 'إرسال العرض للزبون', 'sent', s.on_date, s.by_name, s.note, s.recorded_at, s.recorded_by, d.created_at, d.created_by
  FROM ws_deals d LEFT JOIN ws_deal_steps s ON s.deal_id = d.id AND s.step = 'sent';
INSERT INTO ws_deal_items (deal_id, pos, label, std, on_date, by_name, note, recorded_at, recorded_by, created_at, created_by)
  SELECT d.id, 7, 'مسودة العقد', 'contract_draft', s.on_date, s.by_name, s.note, s.recorded_at, s.recorded_by, d.created_at, d.created_by
  FROM ws_deals d LEFT JOIN ws_deal_steps s ON s.deal_id = d.id AND s.step = 'contract_draft';
INSERT INTO ws_deal_items (deal_id, pos, label, std, on_date, by_name, note, recorded_at, recorded_by, created_at, created_by)
  SELECT d.id, 8, 'توقيع العقد', 'signed', s.on_date, s.by_name, s.note, s.recorded_at, s.recorded_by, d.created_at, d.created_by
  FROM ws_deals d LEFT JOIN ws_deal_steps s ON s.deal_id = d.id AND s.step = 'signed';
INSERT INTO ws_deal_items (deal_id, pos, label, std, on_date, by_name, note, recorded_at, recorded_by, created_at, created_by)
  SELECT d.id, 9, 'استلام الدفعة الأولى', 'payment', s.on_date, s.by_name, s.note, s.recorded_at, s.recorded_by, d.created_at, d.created_by
  FROM ws_deals d LEFT JOIN ws_deal_steps s ON s.deal_id = d.id AND s.step = 'payment';
INSERT INTO ws_deal_items (deal_id, pos, label, std, on_date, by_name, note, recorded_at, recorded_by, created_at, created_by)
  SELECT d.id, 10, 'عقد الشراء من المورد', 'purchase', s.on_date, s.by_name, s.note, s.recorded_at, s.recorded_by, d.created_at, d.created_by
  FROM ws_deals d LEFT JOIN ws_deal_steps s ON s.deal_id = d.id AND s.step = 'purchase';
INSERT INTO ws_deal_items (deal_id, pos, label, std, on_date, by_name, note, recorded_at, recorded_by, created_at, created_by)
  SELECT d.id, 11, 'التوريد والتنصيب', 'delivery', s.on_date, s.by_name, s.note, s.recorded_at, s.recorded_by, d.created_at, d.created_by
  FROM ws_deals d LEFT JOIN ws_deal_steps s ON s.deal_id = d.id AND s.step = 'delivery';
INSERT INTO ws_deal_items (deal_id, pos, label, std, on_date, by_name, note, recorded_at, recorded_by, created_at, created_by)
  SELECT d.id, 12, 'الاستلام النهائي', 'handover', s.on_date, s.by_name, s.note, s.recorded_at, s.recorded_by, d.created_at, d.created_by
  FROM ws_deals d LEFT JOIN ws_deal_steps s ON s.deal_id = d.id AND s.step = 'handover';

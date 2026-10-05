-- 004: jobs.page_count + shops.settings (preferred printer, etc.)

ALTER TABLE jobs
  ADD COLUMN IF NOT EXISTS page_count INTEGER;

ALTER TABLE shops
  ADD COLUMN IF NOT EXISTS settings JSONB NOT NULL DEFAULT '{}';

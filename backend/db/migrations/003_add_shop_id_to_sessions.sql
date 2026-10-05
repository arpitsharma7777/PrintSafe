-- 1. Add shop_id column as nullable
ALTER TABLE sessions ADD COLUMN shop_id UUID;

-- 2. Populate shop_id for existing sessions with the test shop 'abc-digital-prints'
UPDATE sessions 
SET shop_id = (SELECT id FROM shops WHERE slug = 'abc-digital-prints' LIMIT 1)
WHERE shop_id IS NULL;

-- 3. Set a default UUID just in case (for future rows without a shop_id, though constraint requires it)
-- Since we are setting to NOT NULL, alter the column.
ALTER TABLE sessions ALTER COLUMN shop_id SET NOT NULL;

-- 4. Add foreign key constraint with ON DELETE RESTRICT
ALTER TABLE sessions 
ADD CONSTRAINT sessions_shop_id_fk 
FOREIGN KEY (shop_id) 
REFERENCES shops(id) 
ON DELETE RESTRICT;

-- 5. Add index on shop_id
CREATE INDEX IF NOT EXISTS idx_sessions_shop_id ON sessions(shop_id);

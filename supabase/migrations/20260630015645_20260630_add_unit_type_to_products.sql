/*
# Add unit_type column to products table

1. Changes
- Add `unit_type` column to `products` table
- Column accepts 'Unidade' or 'Kg' values
- Default value is 'Unidade'

2. Usage
- When creating products, user can specify if it's sold by Unit or by Kg
- This affects how charges calculate totals (quantity * price for units, weight * price for Kg)
*/

ALTER TABLE products 
ADD COLUMN IF NOT EXISTS unit_type VARCHAR(10) NOT NULL DEFAULT 'Unidade';

-- Add check constraint to only allow valid values
DO $$ 
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'products_unit_type_check'
  ) THEN
    ALTER TABLE products ADD CONSTRAINT products_unit_type_check 
    CHECK (unit_type IN ('Unidade', 'Kg'));
  END IF;
END $$;
-- Production code writes group_type='all' for unified ranking.
-- Keep existing high/low values for historical records.
ALTER TYPE group_type ADD VALUE IF NOT EXISTS 'all';

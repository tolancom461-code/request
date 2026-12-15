-- Optional net price per base unit. Keep the source and unit snapshots separate from purchase records.
ALTER TABLE `item_suppliers`
    ADD COLUMN `reference_cost` DECIMAL(24, 12) NULL,
    ADD COLUMN `reference_unit_id` CHAR(36) NULL,
    ADD COLUMN `reference_source` VARCHAR(500) NULL;

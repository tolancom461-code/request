-- CreateTable
CREATE TABLE `invoice_cost_lines` (
    `id` CHAR(36) NOT NULL,
    `invoice_id` CHAR(36) NOT NULL,
    `version` INTEGER NOT NULL,
    `position` INTEGER NOT NULL,
    `active_key` VARCHAR(48) NULL,
    `reversed_version` INTEGER NULL,
    `item_id` CHAR(36) NOT NULL,
    `supplier_id` CHAR(36) NOT NULL,
    `base_unit_id` CHAR(36) NOT NULL,
    `base_quantity` DECIMAL(40, 12) NOT NULL,
    `net_amount` DECIMAL(36, 12) NOT NULL,
    `unit_cost` DECIMAL(48, 6) NOT NULL,
    `purchased_on` DATE NOT NULL,
    `invoice_reference` VARCHAR(150) NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `invoice_cost_lines_active_key_key`(`active_key`),
    INDEX `invoice_cost_lines_item_id_supplier_id_reversed_version_purc_idx`(`item_id`, `supplier_id`, `reversed_version`, `purchased_on`),
    INDEX `invoice_cost_lines_supplier_id_invoice_reference_idx`(`supplier_id`, `invoice_reference`),
    INDEX `invoice_cost_lines_base_unit_id_idx`(`base_unit_id`),
    UNIQUE INDEX `invoice_cost_lines_invoice_id_version_position_key`(`invoice_id`, `version`, `position`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `invoice_cost_lines` ADD CONSTRAINT `invoice_cost_lines_invoice_id_fkey` FOREIGN KEY (`invoice_id`) REFERENCES `invoices`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `invoice_cost_lines` ADD CONSTRAINT `invoice_cost_lines_invoice_id_version_fkey` FOREIGN KEY (`invoice_id`, `version`) REFERENCES `invoice_revisions`(`invoice_id`, `version`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `invoice_cost_lines` ADD CONSTRAINT `invoice_cost_lines_item_id_fkey` FOREIGN KEY (`item_id`) REFERENCES `items`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `invoice_cost_lines` ADD CONSTRAINT `invoice_cost_lines_supplier_id_fkey` FOREIGN KEY (`supplier_id`) REFERENCES `suppliers`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `invoice_cost_lines` ADD CONSTRAINT `invoice_cost_lines_base_unit_id_fkey` FOREIGN KEY (`base_unit_id`) REFERENCES `units`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;


INSERT INTO permissions (id,code,name) VALUES (UUID(),'invoice.approve','Approve, correct and cancel reviewed purchases')
ON DUPLICATE KEY UPDATE code=code;
INSERT INTO role_permissions (role_id,permission_id)
SELECT r.id,p.id FROM roles r CROSS JOIN permissions p
WHERE r.code IN ('data_entry','system_admin') AND p.code='invoice.approve'
ON DUPLICATE KEY UPDATE permission_id=VALUES(permission_id);

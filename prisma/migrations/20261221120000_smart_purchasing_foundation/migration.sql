-- Existing sites may have installed the photo assistant separately.
INSERT INTO `permissions` (`id`, `code`, `name`)
VALUES (UUID(), 'item.photos.manage', 'Manage assigned branches’ item photos')
ON DUPLICATE KEY UPDATE `code` = `code`;

INSERT INTO `role_permissions` (`role_id`, `permission_id`)
SELECT r.`id`, p.`id`
FROM `roles` r
JOIN `permissions` p ON p.`code` = 'item.photos.manage'
WHERE r.`code` = 'system_admin'
ON DUPLICATE KEY UPDATE `permission_id` = VALUES(`permission_id`);

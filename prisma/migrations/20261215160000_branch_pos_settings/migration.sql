ALTER TABLE `categories` ADD COLUMN `name_ur` VARCHAR(200) NULL;

CREATE TABLE `branch_pos_settings` (
    `branch_id` CHAR(36) NOT NULL,
    `logo_data_url` MEDIUMTEXT NULL,
    `category_order` JSON NOT NULL,
    `revision` INTEGER NOT NULL DEFAULT 1,
    PRIMARY KEY (`branch_id`),
    CONSTRAINT `branch_pos_settings_branch_id_fkey` FOREIGN KEY (`branch_id`) REFERENCES `branches` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

UPDATE `categories` SET `name_ur` = CASE `code`
    WHEN 'CAT-01' THEN 'گوشت اور اس کی مصنوعات'
    WHEN 'CAT-02' THEN 'دودھ اور ڈیری مصنوعات'
    WHEN 'CAT-03' THEN 'پھل اور سبزیاں'
    WHEN 'CAT-04' THEN 'مشروبات'
    WHEN 'CAT-05' THEN 'پیکنگ کا سامان'
    WHEN 'CAT-06' THEN 'ساس اور چٹنیاں'
    WHEN 'CAT-07' THEN 'تلی ہوئی اشیا'
    WHEN 'CAT-08' THEN 'منجمد اشیا'
    WHEN 'CAT-09' THEN 'ڈبہ بند اشیا اور اچار'
    WHEN 'CAT-10' THEN 'تیل اور پکانے کے اجزا'
    WHEN 'CAT-11' THEN 'پاستا اور نوڈلز'
    WHEN 'CAT-12' THEN 'روٹی اور بیکری مصنوعات'
    WHEN 'CAT-13' THEN 'کافی اور چائے'
    WHEN 'CAT-14' THEN 'شربت اور مشروبات کے پاؤڈر'
    WHEN 'CAT-15' THEN 'بھرائی کا سامان'
    WHEN 'CAT-16' THEN 'مٹھائیاں'
    WHEN 'CAT-17' THEN 'خشک میوہ جات اور کھجوریں'
    WHEN 'CAT-18' THEN 'نمکین اور ہلکے پھلکے ناشتے'
    WHEN 'CAT-19' THEN 'روزمرہ استعمال کا سامان'
    WHEN 'CAT-20' THEN 'کوئلہ اور لکڑی'
    WHEN 'CAT-21' THEN 'کھلونے اور تحائف'
    WHEN 'CAT-22' THEN 'الیکٹرانکس اور لوازمات'
END
WHERE `code` IN ('CAT-01', 'CAT-02', 'CAT-03', 'CAT-04', 'CAT-05', 'CAT-06', 'CAT-07', 'CAT-08', 'CAT-09', 'CAT-10', 'CAT-11', 'CAT-12', 'CAT-13', 'CAT-14', 'CAT-15', 'CAT-16', 'CAT-17', 'CAT-18', 'CAT-19', 'CAT-20', 'CAT-21', 'CAT-22')
  AND (`name_ur` IS NULL OR `name_ur` = '');

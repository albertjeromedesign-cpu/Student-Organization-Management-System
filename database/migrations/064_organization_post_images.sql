-- Add ordered photos to organization posts and preserve existing single-image paths.

CREATE TABLE IF NOT EXISTS `organization_post_images` (
  `id` BIGINT AUTO_INCREMENT PRIMARY KEY,
  `post_id` BIGINT NOT NULL,
  `image_path` VARCHAR(500) NOT NULL,
  `sort_order` SMALLINT UNSIGNED NOT NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY `uq_organization_post_images_order` (`post_id`, `sort_order`),
  UNIQUE KEY `uq_organization_post_images_path` (`post_id`, `image_path`),
  INDEX `idx_organization_post_images_path` (`image_path`),
  CONSTRAINT `fk_organization_post_images_post`
    FOREIGN KEY (`post_id`) REFERENCES `organization_posts` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT IGNORE INTO `organization_post_images` (`post_id`, `image_path`, `sort_order`)
SELECT `id`, `image_path`, 0
FROM `organization_posts`
WHERE `image_path` IS NOT NULL AND `image_path` <> '' AND `deleted_at` IS NULL;

INSERT IGNORE INTO `schema_migrations` (`migration_key`)
VALUES ('064_organization_post_images');

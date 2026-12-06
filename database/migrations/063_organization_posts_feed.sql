CREATE TABLE IF NOT EXISTS `organization_posts` (
  `id` BIGINT AUTO_INCREMENT PRIMARY KEY,
  `organization_id` INT NOT NULL,
  `academic_year_id` BIGINT NOT NULL,
  `author_user_id` BIGINT NULL,
  `content` TEXT NOT NULL,
  `image_path` VARCHAR(500) NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  `deleted_at` TIMESTAMP NULL DEFAULT NULL,
  INDEX `idx_organization_posts_feed` (`organization_id`, `deleted_at`, `created_at`, `id`),
  INDEX `idx_organization_posts_year` (`organization_id`, `academic_year_id`, `deleted_at`),
  CONSTRAINT `fk_organization_posts_org`
    FOREIGN KEY (`organization_id`) REFERENCES `organizations` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_organization_posts_year`
    FOREIGN KEY (`organization_id`, `academic_year_id`)
    REFERENCES `organization_year_catalog` (`organization_id`, `academic_year_id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_organization_posts_author`
    FOREIGN KEY (`author_user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `organization_post_likes` (
  `post_id` BIGINT NOT NULL,
  `user_id` BIGINT NOT NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`post_id`, `user_id`),
  INDEX `idx_organization_post_likes_user` (`user_id`, `post_id`),
  CONSTRAINT `fk_organization_post_likes_post`
    FOREIGN KEY (`post_id`) REFERENCES `organization_posts` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_organization_post_likes_user`
    FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT IGNORE INTO `schema_migrations` (`migration_key`)
VALUES ('063_organization_posts_feed');

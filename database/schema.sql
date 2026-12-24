-- ============================================================================
-- HSC Aviation — TiDB / MySQL Production Database Schema
-- Compatible with TiDB Cloud (Serverless / Dedicated) and MySQL 8.0+
-- Character Set: utf8mb4 (Full Thai & Unicode support)
-- ============================================================================

CREATE DATABASE IF NOT EXISTS `hsc_aviation`
  DEFAULT CHARACTER SET utf8mb4
  DEFAULT COLLATE utf8mb4_unicode_ci;

USE `hsc_aviation`;

-- ----------------------------------------------------------------------------
-- 1. Customer Inquiries (ข้อมูลลูกค้าที่ติดต่อเข้ามา)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS `inquiries` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `ticket_code` VARCHAR(32) NOT NULL,
  `full_name` VARCHAR(150) NOT NULL,
  `organization` VARCHAR(200) DEFAULT NULL,
  `email` VARCHAR(190) NOT NULL,
  `phone` VARCHAR(50) NOT NULL,
  `topic` VARCHAR(200) NOT NULL,
  `message` TEXT NOT NULL,
  `status` ENUM('new', 'in_progress', 'replied', 'closed', 'spam') NOT NULL DEFAULT 'new',
  `source_ip` VARCHAR(64) DEFAULT NULL,
  `deleted_at` TIMESTAMP NULL DEFAULT NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_inquiries_ticket_code` (`ticket_code`),
  KEY `idx_inquiries_status_created` (`status`, `created_at`),
  KEY `idx_inquiries_deleted_created` (`deleted_at`, `created_at`),
  KEY `idx_inquiries_email` (`email`),
  KEY `idx_inquiries_created_at` (`created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ----------------------------------------------------------------------------
-- 2. Staff Replies to Customers (ประวัติการตอบกลับลูกค้าผ่าน Resend)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS `inquiry_replies` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `inquiry_id` BIGINT UNSIGNED NOT NULL,
  `sender_name` VARCHAR(120) NOT NULL DEFAULT 'HSC Aviation Team',
  `subject` VARCHAR(255) NOT NULL,
  `reply_message` TEXT NOT NULL,
  `resend_email_id` VARCHAR(120) DEFAULT NULL,
  `delivery_status` ENUM('sent', 'failed', 'skipped') NOT NULL DEFAULT 'sent',
  `error_message` TEXT DEFAULT NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_replies_inquiry_created` (`inquiry_id`, `created_at`),
  CONSTRAINT `fk_replies_inquiry`
    FOREIGN KEY (`inquiry_id`) REFERENCES `inquiries` (`id`)
    ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ----------------------------------------------------------------------------
-- 3. Email Audit Logs (บันทึกการส่งอีเมลทุกฉบับผ่าน Resend)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS `email_logs` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `inquiry_id` BIGINT UNSIGNED DEFAULT NULL,
  `email_type` ENUM('customer_confirmation', 'admin_notification', 'staff_reply') NOT NULL,
  `recipient_email` VARCHAR(190) NOT NULL,
  `subject` VARCHAR(255) NOT NULL,
  `resend_email_id` VARCHAR(120) DEFAULT NULL,
  `status` ENUM('sent', 'failed', 'skipped') NOT NULL DEFAULT 'sent',
  `error_message` TEXT DEFAULT NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_email_logs_inquiry_created` (`inquiry_id`, `created_at`),
  KEY `idx_email_logs_status` (`status`),
  CONSTRAINT `fk_email_logs_inquiry`
    FOREIGN KEY (`inquiry_id`) REFERENCES `inquiries` (`id`)
    ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ----------------------------------------------------------------------------
-- 4. First-Party PDPA Website Analytics Events (สถิติผู้เข้าชมเว็บไซต์)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS `analytics_events` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `event_id` VARCHAR(64) NOT NULL,
  `visitor_hash` CHAR(64) NOT NULL,
  `session_id` VARCHAR(64) NOT NULL,
  `is_returning` TINYINT(1) NOT NULL DEFAULT 0,
  `page_path` VARCHAR(255) NOT NULL,
  `page_title` VARCHAR(255) DEFAULT NULL,
  `referrer` VARCHAR(500) DEFAULT NULL,
  `device_type` ENUM('desktop', 'mobile', 'tablet') NOT NULL DEFAULT 'desktop',
  `browser` VARCHAR(64) DEFAULT NULL,
  `os_name` VARCHAR(64) DEFAULT NULL,
  `viewport_width` SMALLINT UNSIGNED DEFAULT NULL,
  `load_time_ms` INT UNSIGNED DEFAULT NULL,
  `dwell_seconds` INT UNSIGNED NOT NULL DEFAULT 0,
  `scroll_depth` TINYINT UNSIGNED NOT NULL DEFAULT 0,
  `utm_source` VARCHAR(100) DEFAULT NULL,
  `utm_medium` VARCHAR(100) DEFAULT NULL,
  `utm_campaign` VARCHAR(150) DEFAULT NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_ae_event_id` (`event_id`),
  KEY `idx_ae_created_device` (`created_at`, `device_type`),
  KEY `idx_ae_visitor_created` (`visitor_hash`, `created_at`),
  KEY `idx_ae_session` (`session_id`),
  KEY `idx_ae_page_created` (`page_path`, `created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ----------------------------------------------------------------------------
-- 5. Bot Shield Blocked Events (ประวัติการกรอง Bot & Automated Traffic)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS `analytics_bot_events` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `reason` VARCHAR(120) NOT NULL,
  `user_agent` VARCHAR(300) DEFAULT NULL,
  `page_path` VARCHAR(255) DEFAULT NULL,
  `ip_hash` CHAR(64) DEFAULT NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_bot_created` (`created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ----------------------------------------------------------------------------
-- 6. Real User Monitoring (RUM) Client JS Errors
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS `analytics_js_errors` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `page_path` VARCHAR(255) NOT NULL,
  `message` VARCHAR(500) NOT NULL,
  `source` VARCHAR(300) DEFAULT NULL,
  `device_type` ENUM('desktop', 'mobile', 'tablet') NOT NULL DEFAULT 'desktop',
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_jserr_created` (`created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ----------------------------------------------------------------------------
-- 7. Admin Users (บัญชีผู้ดูแลระบบ — ใช้คู่กับหรือแทนค่า .env ได้)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS `admin_users` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `email` VARCHAR(190) NOT NULL,
  `display_name` VARCHAR(120) NOT NULL DEFAULT 'HSC Admin',
  `password_hash` VARCHAR(255) NOT NULL,
  `role` ENUM('superadmin', 'staff') NOT NULL DEFAULT 'staff',
  `is_active` TINYINT(1) NOT NULL DEFAULT 1,
  `last_login_at` TIMESTAMP NULL DEFAULT NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_admin_users_email` (`email`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ----------------------------------------------------------------------------
-- 8. Admin Security & Audit Trail Logs (บันทึกการเข้าสู่ระบบและการจัดการ)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS `admin_audit_logs` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `action` VARCHAR(64) NOT NULL,
  `severity` ENUM('info', 'warning', 'critical') NOT NULL DEFAULT 'info',
  `actor_email` VARCHAR(190) DEFAULT NULL,
  `target_type` VARCHAR(64) DEFAULT NULL,
  `target_id` VARCHAR(64) DEFAULT NULL,
  `summary` VARCHAR(500) NOT NULL,
  `ip_address` VARCHAR(64) DEFAULT NULL,
  `user_agent` VARCHAR(300) DEFAULT NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_audit_created` (`created_at`),
  KEY `idx_audit_action` (`action`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ----------------------------------------------------------------------------
-- 9. Admin Security State (เก็บเวลา Revoke Session สำหรับ "ออกจากระบบทุกเครื่อง")
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS `admin_security_state` (
  `state_key` VARCHAR(64) NOT NULL,
  `state_value` VARCHAR(255) NOT NULL,
  `updated_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`state_key`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ----------------------------------------------------------------------------
-- 10. Lead Actions & Course Interest Events (พฤติกรรมความสนใจหลักสูตรและการติดต่อ)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS `analytics_actions` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `visitor_hash` CHAR(64) NOT NULL,
  `session_id` VARCHAR(64) NOT NULL,
  `action_type` ENUM('course_view', 'contact_submit', 'phone_click', 'email_click', 'social_click', 'copy_action') NOT NULL,
  `action_label` VARCHAR(255) DEFAULT NULL,
  `page_path` VARCHAR(255) DEFAULT NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_actions_created_type` (`created_at`, `action_type`),
  KEY `idx_actions_visitor` (`visitor_hash`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

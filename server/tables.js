'use strict';
/**
 * The tables that hold WOD's content, in an order that satisfies foreign keys when inserting.
 * (sessions are deliberately NOT here: everyone simply signs in again after a restore/migration.)
 * `identity` = the table has an auto-numbered "id" column.
 */
const TABLES = [
  { name: 'meta', identity: false, key: 'key', upsert: 'key' }, // `upsert`: rows such as the migration markers may already exist in a freshly set-up database
  { name: 'admins', identity: true },
  { name: 'homepage_content', identity: false, key: 'key' },
  { name: 'giving_settings', identity: false, key: 'key' },
  { name: 'site_settings', identity: false, key: 'key' },
  { name: 'social_links', identity: true },
  { name: 'vision_pillars', identity: true },
  { name: 'leaders', identity: true },
  { name: 'ministries', identity: true },
  { name: 'sermons', identity: true },
  { name: 'events', identity: true },
  { name: 'gallery', identity: true },
  { name: 'contact_messages', identity: true },
  { name: 'activity_logs', identity: true },
];

/**
 * Tables added by migration 002 and later extensions (Secretariat, Registrations, Bookshop, Payments), in an order that satisfies foreign keys.
 * `upsert: 'key'` = a settings table that migration 002 pre-fills; restored rows replace those defaults.
 * Sessions (sec_sessions) are deliberately not backed up: everyone signs in again.
 */
const EXT_TABLES = [
  { name: 'ext_audit_log', identity: true },
  { name: 'sec_users', identity: true },
  { name: 'sec_files', identity: true },
  { name: 'sec_documents', identity: true },
  { name: 'sec_meetings', identity: true },
  { name: 'sec_minutes', identity: true },
  { name: 'sec_attachments', identity: true },
  { name: 'sec_members', identity: true },
  { name: 'sec_attendance_sessions', identity: true },
  { name: 'sec_attendance_records', identity: true },
  { name: 'sec_communications', identity: true },
  { name: 'sec_decisions', identity: true },
  { name: 'sec_action_points', identity: true },
  { name: 'sec_action_updates', identity: true },
  { name: 'sec_platforms', identity: true },
  { name: 'reg_programmes', identity: true },
  { name: 'reg_fields', identity: true },
  { name: 'reg_registrations', identity: true },
  { name: 'reg_answers', identity: true },
  { name: 'payment_settings', identity: false, key: 'key', upsert: 'key' },
  { name: 'registration_payments', identity: true },
  { name: 'payment_webhook_events', identity: true },
  { name: 'books', identity: true },
  { name: 'book_stock_movements', identity: true },
  { name: 'bookshop_settings', identity: false, key: 'key', upsert: 'key' },
  { name: 'book_orders', identity: true },
  { name: 'book_order_items', identity: true },
  { name: 'bookshop_payments', identity: true },
  { name: 'book_access_codes', identity: true },
];

module.exports = { TABLES, EXT_TABLES };

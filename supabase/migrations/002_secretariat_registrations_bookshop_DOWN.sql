-- =============================================================================
--  ROLLBACK for migration 002.  Removes ONLY the tables/sequences that 002 created.
--  Your original 15 tables and all their data are NOT touched.
--  WARNING: this permanently deletes everything entered in the Secretariat workspace,
--  registrations, bookshop and payment records. Export what you need first.
-- =============================================================================
drop table if exists bookshop_payments cascade;
drop table if exists book_order_items cascade;
drop table if exists book_orders cascade;
drop table if exists bookshop_settings cascade;
drop table if exists book_stock_movements cascade;
drop table if exists books cascade;
drop table if exists payment_webhook_events cascade;
drop table if exists registration_payments cascade;
drop table if exists payment_settings cascade;
drop table if exists reg_answers cascade;
drop table if exists reg_registrations cascade;
drop table if exists reg_fields cascade;
drop table if exists reg_programmes cascade;
drop table if exists sec_platforms cascade;
drop table if exists sec_action_updates cascade;
drop table if exists sec_action_points cascade;
drop table if exists sec_decisions cascade;
drop table if exists sec_communications cascade;
drop table if exists sec_attendance_records cascade;
drop table if exists sec_attendance_sessions cascade;
drop table if exists sec_members cascade;
drop table if exists sec_minutes cascade;
drop table if exists sec_meetings cascade;
drop table if exists sec_documents cascade;
drop table if exists sec_attachments cascade;
drop table if exists sec_files cascade;
drop table if exists sec_sessions cascade;
drop table if exists sec_users cascade;
drop table if exists ext_audit_log cascade;
drop sequence if exists registration_receipt_seq;
drop sequence if exists bookshop_receipt_seq;
delete from meta where key = 'migration_002';

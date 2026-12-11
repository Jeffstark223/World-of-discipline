-- =============================================================================
--  UNDO migration 003  (manual rollback only: nothing runs this automatically)
-- =============================================================================
--  WARNING: this PERMANENTLY DELETES the data that migration 003 added:
--    receipt numbers / receipt links of registrations, transaction references submitted by participants,
--    and the "verified / rejected by" record on payments. Registrations and payments themselves are NOT deleted.
--  Take a backup first (npm run backup). Only run this if you are sure.
-- =============================================================================
drop table if exists reg_lookup_attempts;
drop index if exists idx_reg_pay_txn;
drop index if exists idx_reg_pay_review;
drop index if exists reg_regs_receipt_number_key;
drop index if exists reg_regs_access_token_key;
alter table registration_payments drop column if exists transaction_reference;
alter table registration_payments drop column if exists reference_submitted_at;
alter table registration_payments drop column if exists reviewed_by_type;
alter table registration_payments drop column if exists reviewed_by_id;
alter table registration_payments drop column if exists reviewed_by_name;
alter table registration_payments drop column if exists reviewed_at;
alter table registration_payments drop column if exists review_note;
alter table reg_registrations drop column if exists receipt_number;
alter table reg_registrations drop column if exists receipt_issued_at;
alter table reg_registrations drop column if exists access_token;
delete from payment_settings where key in ('manual_account_name','manual_account_number','manual_bank_name');
delete from meta where key = 'migration_003';

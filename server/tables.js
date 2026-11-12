'use strict';
/**
 * The tables that hold WOD's content, in an order that satisfies foreign keys when inserting.
 * (sessions are deliberately NOT here: everyone simply signs in again after a restore/migration.)
 * `identity` = the table has an auto-numbered "id" column.
 */
const TABLES = [
  { name: 'meta', identity: false, key: 'key' },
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

module.exports = { TABLES };

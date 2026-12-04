import {sqliteTable,text,integer,index,uniqueIndex} from 'drizzle-orm/sqlite-core';
export const accounts=sqliteTable('accounts',{
  username:text().primaryKey(), display:text().notNull(), team:text().notNull(),
  salt:text().notNull(), digest:text().notNull(), status:text().notNull(), role:text().notNull(),
  created:integer().notNull(), updated:integer().notNull(), revision:integer().notNull().default(1),
  reviewer:text(), ownerIdentity:text('owner_identity').unique()
});
export const sessions=sqliteTable('sessions',{
  token:text().primaryKey(), username:text().notNull().references(()=>accounts.username), expires:integer().notNull(), revision:integer().notNull()
}, t=>[index('sessions_expiry').on(t.expires)]);
export const limits=sqliteTable('auth_limits',{
  bucket:text().primaryKey(), count:integer().notNull(), expires:integer().notNull()
}, t=>[index('limits_expiry').on(t.expires)]);
export const bugs=sqliteTable('bugs',{
  id:integer().primaryKey({autoIncrement:true}), owner:text().notNull().references(()=>accounts.username),
  request:text().notNull(), title:text().notNull(), caseName:text('case_name').notNull(),
  description:text().notNull(), status:text().notNull(), created:integer().notNull(), updated:integer().notNull(),
  revision:integer().notNull().default(1)
},t=>[index('bugs_owner_id').on(t.owner,t.id),uniqueIndex('bugs_request').on(t.owner,t.request)]);

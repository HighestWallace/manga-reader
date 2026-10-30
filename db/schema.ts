import { sqliteTable, text, integer, primaryKey, foreignKey } from 'drizzle-orm/sqlite-core';
export const libraries = sqliteTable('sync_libraries', {
  userId: text('user_id').notNull(), id: text('id').notNull(), name: text('name').notNull(), grouping: text('grouping').notNull(), createdAt: integer('created_at').notNull(),
}, t => [primaryKey({ columns: [t.userId, t.id] })]);
export const aliases = sqliteTable('sync_aliases', {
  userId: text('user_id').notNull(), aliasKey: text('alias_key').notNull(), libraryId: text('library_id').notNull(),
}, t => [primaryKey({ columns: [t.userId, t.aliasKey] }), foreignKey({ columns: [t.userId,t.libraryId], foreignColumns: [libraries.userId,libraries.id] }).onDelete('cascade')]);
export const progress = sqliteTable('sync_progress', {
  userId: text('user_id').notNull(), libraryId: text('library_id').notNull(), bookKey: text('book_key').notNull(), payload: text('payload').notNull(), readAt: integer('read_at').notNull(), eventId: text('event_id').notNull(), revision: integer('revision').notNull(), updatedAt: integer('updated_at').notNull(),
}, t => [primaryKey({ columns: [t.userId,t.libraryId,t.bookKey] }), foreignKey({ columns: [t.userId,t.libraryId], foreignColumns: [libraries.userId,libraries.id] }).onDelete('cascade')]);

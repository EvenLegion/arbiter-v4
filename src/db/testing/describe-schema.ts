import type { Client } from "pg";

const BOOKKEEPING = ["_arbiter_migrations", "_prisma_migrations"];

const QUERIES = {
  columns: `select table_name, column_name, ordinal_position, data_type, udt_name,
                   datetime_precision, is_nullable, column_default
              from information_schema.columns
             where table_schema = 'public' and not (table_name = any($1))
             order by table_name, ordinal_position`,
  constraints: `select conrelid::regclass::text as table_name, conname,
                       pg_get_constraintdef(oid) as definition
                  from pg_constraint
                 where connamespace = 'public'::regnamespace
                   and not (conrelid::regclass::text = any(select quote_ident(t) from unnest($1::text[]) t))
                 order by 1, 2`,
  indexes: `select tablename, indexname, indexdef from pg_indexes
             where schemaname = 'public' and not (tablename = any($1))
             order by indexname`,
  enums: `select t.typname, array_agg(e.enumlabel order by e.enumsortorder) as labels
            from pg_type t
            join pg_enum e on e.enumtypid = t.oid
           where t.typnamespace = 'public'::regnamespace
           group by t.typname order by t.typname`,
  sequences: `select sequence_name, data_type, start_value, increment
                from information_schema.sequences
               where sequence_schema = 'public'
               order by sequence_name`,
} as const;

export async function describeSchema(client: Client) {
  const rows = async (query: string) =>
    (await client.query(query, query.includes("$1") ? [BOOKKEEPING] : [])).rows;
  return {
    columns: await rows(QUERIES.columns),
    constraints: await rows(QUERIES.constraints),
    indexes: await rows(QUERIES.indexes),
    enums: await rows(QUERIES.enums),
    sequences: await rows(QUERIES.sequences),
  };
}

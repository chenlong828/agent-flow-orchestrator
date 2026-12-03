// 一次性工具：比较两个库的 public schema（表、列、约束、索引），排除 schema_migrations。
// 用法：bun docs/works/2026-12-03-db-baseline-squash/diff-schema.ts <refDatabase> <newDatabase>
import { SQL } from "bun";

const [refDatabase, newDatabase] = process.argv.slice(2);
if (refDatabase === undefined || newDatabase === undefined) {
  throw new Error("usage: diff-schema.ts <refDatabase> <newDatabase>");
}

const base = (database: string) =>
  new SQL(`postgres://postgres@127.0.0.1:54330/${database}`, { max: 1 });

type Row = Record<string, unknown>;

async function snapshot(database: string) {
  const sql = base(database);
  const tables = await sql<Row[]>`
    select tablename from pg_tables where schemaname = 'public' and tablename <> 'schema_migrations'
    order by tablename
  `;
  const columns = await sql<Row[]>`
    select c.relname as table_name,
           a.attname as column_name,
           format_type(a.atttypid, a.atttypmod) as type,
           a.attnotnull as notnull,
           pg_get_expr(d.adbin, d.adrelid) as default
      from pg_attribute a
      join pg_class c on c.oid = a.attrelid
      join pg_namespace n on n.oid = c.relnamespace
      left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
     where n.nspname = 'public' and c.relkind = 'r' and c.relname <> 'schema_migrations'
       and a.attnum > 0 and not a.attisdropped
     order by c.relname, a.attnum
  `;
  const constraints = await sql<Row[]>`
    select c.relname as table_name, con.conname, pg_get_constraintdef(con.oid, true) as def
      from pg_constraint con
      join pg_class c on c.oid = con.conrelid
      join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and c.relname <> 'schema_migrations'
       and con.contype <> 'n'
     order by c.relname, con.conname
  `;
  const indexes = await sql<Row[]>`
    select c.relname as table_name, i.indexrelid::regclass::text as name, pg_get_indexdef(i.indexrelid) as def
      from pg_index i
      join pg_class c on c.oid = i.indrelid
      join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and c.relname <> 'schema_migrations'
       and not exists (select 1 from pg_constraint where conindid = i.indexrelid)
     order by c.relname, i.indexrelid::regclass::text
  `;
  await sql.close();
  return { tables, columns, constraints, indexes };
}

const ref = await snapshot(refDatabase);
const next = await snapshot(newDatabase);

const key = (row: Row) => JSON.stringify(row);
function diff(label: string, a: Row[], b: Row[]) {
  const left = new Set(a.map(key));
  const right = new Set(b.map(key));
  const onlyRef = a.filter((row) => !right.has(key(row)));
  const onlyNew = b.filter((row) => !left.has(key(row)));
  console.log(`${label}: ref=${a.length} new=${b.length} onlyRef=${onlyRef.length} onlyNew=${onlyNew.length}`);
  for (const row of onlyRef) console.log("  -", JSON.stringify(row));
  for (const row of onlyNew) console.log("  +", JSON.stringify(row));
  return onlyRef.length + onlyNew.length;
}

let failures = 0;
failures += diff("tables", ref.tables, next.tables);
failures += diff("columns", ref.columns, next.columns);
failures += diff("constraints", ref.constraints, next.constraints);
failures += diff("indexes", ref.indexes, next.indexes);
if (failures > 0) process.exit(1);
console.log("schema 一致");

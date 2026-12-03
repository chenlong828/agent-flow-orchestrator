// 一次性工具：从当前最终 schema 生成干净的 0001 基线 SQL。
// 用法：bun docs/works/2026-12-03-db-baseline-squash/generate-baseline.ts > /tmp/0001_baseline.sql
import { SQL } from "bun";

const url = process.env.DATABASE_URL ?? "postgres://postgres@127.0.0.1:54330/agentflow";
const sql = new SQL(url);

type TableRow = { relname: string };
type ColumnRow = {
  attname: string;
  type: string;
  notnull: boolean;
  default: string | null;
};
type ConstraintRow = { conname: string; contype: string; def: string };
type IndexRow = { name: string; def: string };

const quote = (value: string) => `"${value.replaceAll('"', '""')}"`;

const tables = await sql<TableRow[]>`
  select c.relname
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public'
     and c.relkind = 'r'
     and c.relname <> 'schema_migrations'
   order by c.relname
`;

const out: string[] = [
  "-- 单基线：折叠 0001–0016 后的当前业务表结构。",
  "-- 由 docs/works/2026-12-03-db-baseline-squash/generate-baseline.ts 从最终 schema 生成；",
  "-- 后续结构变更只在文件末尾追加新迁移，不再改本文件。",
  "",
];

for (const { relname } of tables) {
  const columns = await sql<ColumnRow[]>`
    select a.attname,
           format_type(a.atttypid, a.atttypmod) as type,
           a.attnotnull as notnull,
           pg_get_expr(d.adbin, d.adrelid) as default
      from pg_attribute a
      left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
     where a.attrelid = ${`public.${relname}`}::regclass
       and a.attnum > 0
       and not a.attisdropped
     order by a.attnum
  `;
  const lines = columns.map((column) => {
    const parts = [`  ${quote(column.attname)} ${column.type}`];
    if (column.default !== null) parts.push(`default ${column.default}`);
    if (column.notnull) parts.push("not null");
    return parts.join(" ");
  });
  out.push(`create table ${quote(relname)} (`, lines.join(",\n"), ");", "");
}

const constraintsByTable: Array<{ relname: string; rows: ConstraintRow[] }> = [];
for (const { relname } of tables) {
  const constraints = await sql<ConstraintRow[]>`
    select conname, contype, pg_get_constraintdef(oid, true) as def
      from pg_constraint
     where conrelid = ${`public.${relname}`}::regclass
       and contype in ('p', 'u', 'c', 'f')
     order by conname
  `;
  constraintsByTable.push({ relname, rows: constraints });
}

// 先加主键/唯一约束，再加 check，最后加外键；否则外键可能早于被引用表的主键。
for (const contype of ["p", "u", "c", "f"] as const) {
  for (const { relname, rows } of constraintsByTable) {
    for (const constraint of rows.filter((row) => row.contype === contype)) {
      out.push(
        `alter table ${quote(relname)} add constraint ${quote(constraint.conname)} ${constraint.def};`,
      );
    }
  }
}
out.push("");

for (const { relname } of tables) {
  const indexes = await sql<IndexRow[]>`
    select indexrelid::regclass::text as name,
           pg_get_indexdef(indexrelid) as def
      from pg_index
     where indrelid = ${`public.${relname}`}::regclass
       and not exists (
         select 1 from pg_constraint where conindid = pg_index.indexrelid
       )
     order by indexrelid::regclass::text
  `;
  for (const index of indexes) out.push(`${index.def};`);
  if (indexes.length > 0) out.push("");
}

out.push(
  "insert into skill_category (code, label, position) values",
  "  ('coding', '编码', 0),",
  "  ('retrieval', '检索', 1),",
  "  ('review', '审视', 2),",
  "  ('testing', '测试', 3),",
  "  ('process', '流程', 4),",
  "  ('docs', '文档', 5)",
  "on conflict (code) do nothing;",
  "",
);

console.log(out.join("\n"));
await sql.close();

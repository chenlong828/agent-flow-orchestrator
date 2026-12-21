-- 旧的不变量把等待人工也算作占位；REQ-0011 后只有 running 的 run 互斥。
-- 0004 曾与旧索引并存；已应用的 0004 不改写，旧索引在本迁移删除。
drop index "workflow_run_active_instance_key";

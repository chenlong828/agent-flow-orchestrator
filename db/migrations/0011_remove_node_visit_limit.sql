-- 移除节点重入轮次上限（REQ-0116）：去掉 run_node 与 run_artifact 的 visit <= 100 硬上限，保留 visit >= 1。
alter table "run_node" drop constraint "run_node_visit_check";
alter table "run_node" add constraint "run_node_visit_check" check (visit >= 1);

alter table "run_artifact" drop constraint "run_artifact_visit_check";
alter table "run_artifact" add constraint "run_artifact_visit_check" check (visit is null or visit >= 1);

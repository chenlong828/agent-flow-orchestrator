-- 专家工具装配与参考知识下线：删除两张关联表，以及 expert 上三个过渡列。
-- 前置：0015 已把 skill_order / verify_order / notes 的内容并入 duty，执行本迁移前三列应全空。
-- 回滚：表与列删除不可回滚；需要恢复时从备份还原。

drop table expert_tool;
drop table expert_ref;

alter table expert drop column skill_order;
alter table expert drop column verify_order;
alter table expert drop column notes;

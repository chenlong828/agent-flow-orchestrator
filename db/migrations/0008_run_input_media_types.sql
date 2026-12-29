-- 通用附件初始资料（REQ-0109）：放宽 run_input.media_type 闭集，保留既有 4 种图片值。
-- 只向前、不改既有数据；新值覆盖 md/markdown、zip 与通用二进制附件。
alter table "run_input" drop constraint "run_input_media_type_check";
alter table "run_input" add constraint "run_input_media_type_check" check (
  media_type = any (array[
    'image/png',
    'image/jpeg',
    'image/webp',
    'image/gif',
    'text/markdown',
    'application/zip',
    'application/octet-stream'
  ]::text[])
);

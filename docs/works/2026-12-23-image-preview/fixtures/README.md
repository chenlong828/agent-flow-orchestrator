---
layer: works
module: global
status: closed
updated: 2026-12-23
procedure: 2026-12-23-image-preview
---

# 图片预览测试样本

用于 client `O-12` / `W-04` 与编排侧 `API-69` / `API-70` 的真实图片验证。`pixel.*` 是用 Pillow 12.3.0 生成的 2×2 真实图片（非仅魔数拼接头），可以直接被浏览器解码。

| 文件 | 用途 |
|---|---|
| `pixel.png` | PNG 正例 |
| `pixel.jpg` | JPEG 正例 |
| `pixel.gif` | GIF 正例 |
| `pixel.webp` | WebP 正例 |
| `pixel.bmp` | BMP 正例 |
| `pixel.avif` | AVIF 正例（ISO Media, AVIF Image） |
| `not-image.png` | 扩展名伪装：ASCII 文本，应为 `415 unsupported_file` |
| `vector.svg` | SVG 反例，首期不支持 |
| `document.pdf` | PDF 反例，首期不支持 |
| `archive.zip` | ZIP 反例，首期不支持；GitLab 不允许 `.zip` 后缀文件入库，已从仓库移除，按需本地生成（见下） |
| `exact.png` | 恰好 8 MiB；本地生成、不入库，应通过 |
| `oversize.png` | 8 MiB + 1 字节；本地生成、不入库，应返回 `413 payload_too_large` |

## 生成本地大文件

在样本目录执行：

```bash
bun -e '
import { readFileSync, writeFileSync } from "node:fs";
const base = readFileSync("pixel.png");
const make = (name, size) => writeFileSync(name, Buffer.concat([base, Buffer.alloc(size - base.length)]));
make("exact.png", 8388608);
make("oversize.png", 8388609);
'
```

`oversize.png`、`exact.png` 与 `archive.zip` 已在本目录 `.gitignore` 中排除；它们只用于本地与联调验证，不随仓库提交。`oversize.png` 在保留 PNG 头与完整 PNG 数据后追加零字节，因此既验证魔数仍为 PNG，也验证体积上限。

`archive.zip` 被 GitLab 的 pre-receive 钩子拦截（不允许 `.zip` 后缀文件入库），已从仓库历史移除。需要跑探针时在本目录执行：

```bash
printf 'not an image\n' > not-an-image.txt && zip archive.zip not-an-image.txt && rm not-an-image.txt
```

## 预期

- 六个 `pixel.*`：`200`，`content-type` 分别为 `image/png`、`image/jpeg`、`image/gif`、`image/webp`、`image/bmp`、`image/avif`；`content-length` 等于文件大小；body 字节与文件一致；`cache-control: no-store`、`x-content-type-options: nosniff`。
- `not-image.png`、`vector.svg`、`document.pdf`、`archive.zip`：`415 unsupported_file`，内容类型不符时 `details.reason=unsupported_image_format`。
- `exact.png`：`200`；`oversize.png`：`413 payload_too_large`，`details.limit=preview_image_bytes`、`details.maxBytes=8388608`。

# SystemLibrary

SystemLibrary 是一个自托管的私人图书馆。你可以在电脑上整理和批注电子书，在手机或平板上接着读，也可以提前把书保存到设备，断网时继续阅读。

Go 服务同时提供网页和 API。PostgreSQL 17 保存书目与阅读记录，原书保存在独立的数据卷中。客户端是可安装的渐进式 Web 应用（PWA），无需单独部署前端。

## 快速开始

需要 Git、Docker 和 Docker Compose v2。以下命令从源码构建，不需要预先安装 Go 或 Node.js。

```sh
git clone https://github.com/NaturalSelect/SystemLibrary.git
cd SystemLibrary
cp .env.example .env
```

编辑 `.env`，为 `ADMIN_PASSWORD` 和 `POSTGRES_PASSWORD` 分别设置不同的强密码。管理员密码至少 10 个字符，最多 72 字节。只在本机试用时，建议把 `PORT` 设为 `127.0.0.1:8080`，默认配置会监听宿主机的所有网络接口。

```sh
docker compose config --quiet
docker compose up -d --build
docker compose ps
```

服务就绪后访问 [http://localhost:8080](http://localhost:8080)，用 `admin` 和设置的管理员密码登录。若无法打开页面，先检查服务日志：

```sh
docker compose logs --tail=100 library db
```

### 第一次读书

1. 点击 **导入图书**，可以多选文件，也可以把文件拖入书库。系统按文件内容去重，并尽可能提取书名、作者和封面。
2. 点击封面开始阅读。点击书卡上的 **⋯** 打开详情，可编辑书目、更换封面、添加标签、收藏、评分或下载原书。
3. 在侧栏 **我的书架** 旁点击加号，输入名称，选择图书后加入书架。一本书可以放入多个书架。
4. 在阅读器中打开 **目录** 跳转章节，或拖动进度条。选中文字可高亮、复制或写想法。打开 **笔记** 可回到标注位置。书库侧栏的 **全部笔记** 支持跨书搜索、编辑、删除和跳回原文。

## 阅读器

| 支持的文件 | 阅读方式 | 使用限制 |
| --- | --- | --- |
| EPUB、MOBI、AZW、AZW3、FB2 | 目录、书内搜索、书签、摘录、朗读 | 仅支持未加密图书。固定版式 EPUB 的排版选项受原书限制 |
| TXT、Markdown（`.md`） | 按章节或标题分节，支持正文搜索和标注 | 支持 UTF-8、带字节序标记的 UTF-16，以及 GB18030 解码回退 |
| HTML、HTM、XHTML | 净化为静态章节，可搜索和标注 | 不执行脚本，不下载外部资源，仅保留支持的内嵌图片 |
| DOCX、PPTX、RTF | 提取正文供重排阅读，下载仍为原文档 | 不保留精确分页、动画和复杂版式。旧版 DOC、PPT 不支持 |
| PDF | 保留原版式，支持缩放、目录、跳页、双页、连续阅读、旋转、裁边和手绘 | 搜索和选字需要文字层。扫描页可手动识别 |
| CBZ、CBR、CB7、CBT | 按文件名自然排序，支持双页、从右向左翻页和本机识别 | 支持 JPEG、PNG、WebP 图片页。加密、分卷和部分压缩方式不支持 |
| DjVu、DJV | 浏览器按页渲染，支持单页文件及内嵌多页文件 | 不从外部加载分离存储的页面 |

**文件上限：** TXT 和 Markdown 每本 64 MiB，FB2、HTML 系列和 RTF 每本 32 MiB，其他格式每本 512 MiB。自定义封面最大 8 MiB，支持 JPEG、PNG 和 WebP。压缩包还会检查条目数量、压缩比和解压后大小。不支持受数字版权管理（DRM）保护的图书。

- **翻页与导航**：点按页面两侧翻页，点中间显示或隐藏工具栏。桌面端可用方向键、Page Up、Page Down 和空格键。
- **排版与主题**：流式图书可切换单栏、宽屏双栏、滚动和中文竖排。设置中可填入设备字体名、调整字号、字距、行距、段距、缩进、栏宽及页边距。支持跟随系统、自选纸色和字色、横线或点阵。书内 CSS 仅应用排版属性，例如 `p { text-indent: 2em; }`。
- **阅读辅助**：顶部时钟按钮可开启可拖动标尺、定时翻页、自动滚动、逐组速读和睡眠定时。耳机按钮朗读当前页并连续翻页，也能单独朗读选文。声音、语速在设置中调整。逐句高亮依赖文字层和浏览器支持，系统或联网声音可能向平台发送文字。
- **标注与迁移**：选文后选高亮、下划线、删除线或波浪线，再选颜色或写想法。支持笔记标签。固定版面可从 **工具** 进入手绘，每笔单独保存，不改原书。单书支持 Markdown、纯文本、JSON、CSV 导出。仅 JSON 和 CSV 可导回同一书库中同一图书，重复条目跳过。
- **本机词典**：在 **工具** 中导入 UTF-8 的 TSV 词表，每行由词条、制表符、释义组成，不含表头。单文件最大 16 MiB，按当前账户存于本机浏览器。可离线查词。
- **扫描件识别**：在 **工具** 中选择本机识别当前页。简体中文和英文模型、运行时随站点资源缓存。图片不上传。识别文字可编辑、复制和朗读，不自动写入正文或全文索引。
- **阅读统计**：查看今日和累计阅读时长、最近七天的阅读记录、读完数量和单本阅读时长。可在图书详情中手动标为已读。

### 跨设备续读与离线使用

在不同设备上访问同一个服务并登录同一账户，即可同步进度、书签、高亮和笔记。两台设备分别更新了同一本书的进度时，返回书库可选择保留本机或云端位置。这里的云端指你部署的 SystemLibrary 服务。

1. 在 HTTPS 或 localhost 环境下打开网页。可通过浏览器菜单安装应用或添加到主屏幕。
2. 联网时打开图书详情，选择 **保存到设备**。也可在筛选菜单选择 **批量加入书架 / 离线管理**，选书后点击 **批量离线**。转换格式只缓存阅读版，不缓存原文件。安装应用不会自动下载整个书库。
3. 在 **离线图书** 中查看文件占用、浏览器可用空间估算并管理副本。待同步的进度或标注会阻止移除副本。断网后可以继续阅读和标注，恢复网络后重新打开书库即可同步。离线修改的排版偏好不会排队上传。

> 离线副本保存在当前浏览器中，没有独立密码锁。只在可信设备上保存。退出登录会清除本机副本，清理浏览器站点数据也会移除本地记录。请先联网确认进度和笔记已同步。

## 账户与部署配置

系统不开放注册。管理员可以在侧栏底部的账户菜单中添加用户。每个账户都有独立的图书、书架、标注和阅读记录。修改密码后，其他设备需要重新登录。

[环境变量模板](.env.example) 与 [Compose 配置](compose.yaml) 适用于容器部署：

| 变量 | 模板值 | 用途 |
| --- | --- | --- |
| `ADMIN_PASSWORD` | 必填 | 首次初始化时创建 `admin`。之后修改该变量不会重置已有账户的密码 |
| `POSTGRES_PASSWORD` | 必填 | 初始化 PostgreSQL 并供应用连接。已有数据库需单独修改数据库角色密码 |
| `PORT` | `8080` | 宿主机端口映射，容器内服务始终监听 `8080` |
| `COOKIE_SECURE` | `false` | 使用 HTTPS 反向代理时设为 `true`，让浏览器仅通过 HTTPS 发送会话 Cookie |
| `COMPOSE_PROJECT_NAME` | `systemlibrary` | Compose 项目名，也是默认数据卷名称的前缀 |
| `LIBRARY_IMAGE` | `systemlibrary:local` | 本地构建的镜像名称，或指定已发布的镜像及标签 |

通过反向代理部署时，请保留原始 `Host`，在站点根路径提供服务，并按需调整请求体上限和上传超时。手机通过局域网 IP 访问时也需要 HTTPS 才能可靠使用离线功能。数据库默认不向宿主机发布端口。`GET /healthz` 可检查应用能否连接数据库。

### 使用预构建镜像

[GitHub Actions 工作流](.github/workflows/image.yml) 会运行数据库集成测试、前端构建和浏览器测试，再构建 Linux AMD64 和 ARM64 镜像。拉取请求只验证，不发布。默认分支使用 `latest`，推送 `v*` 标签时会生成对应版本标签。

如果目标镜像已经发布且你有拉取权限，在 `.env` 中设置以下值。生产部署建议把 `latest` 换成已发布的具体版本标签。

```dotenv
LIBRARY_IMAGE=ghcr.io/naturalselect/systemlibrary:latest
```

```sh
docker compose pull library db
docker compose up -d --no-build
```

## 数据与备份

完整备份必须同时包含以下两部分。仅下载原书或导出 Markdown 笔记不能恢复整个书库。

| Compose 卷 | 容器内位置 | 内容 |
| --- | --- | --- |
| `books` | `/data` | 原文件和转换后的 `.rendition` 阅读文件，按数据库图书 ID 关联 |
| `postgres` | `/var/lib/postgresql/data` | 用户、会话、书目、封面、书架、进度、笔记和统计 |

建议先让各设备完成同步，再停止 `library` 服务，保持 `db` 运行。用 `pg_dump` 导出数据库，同时备份 `books` 卷。备份完成后重新启动应用。将同一批次的数据库备份和原书放在一起，另行安全保管 `.env`。

> 日常停机用 `docker compose stop`。不要使用 `docker compose down -v`，它会删除命名卷。如果升级后书库看起来是空的，先检查 Compose 项目名是否与原部署一致，不要立即重新导入或删除旧卷。

## 本地开发与测试

使用 Go 1.26、Node.js 22、npm 和 PostgreSQL 17。下列命令在仓库根目录执行。先创建独立的开发数据库，在当前终端设置 `DATABASE_URL` 和 `ADMIN_PASSWORD`。直接运行 Go 时不会自动读取 Compose 的 `.env`。原书默认写入 `./data`，可用 `BOOK_DIR` 修改。

```sh
npm ci --prefix web
npm run build --prefix web
go run .
```

Go 在启动时执行内嵌的 [schema.sql](schema.sql)，并从 `web/dist` 提供生产页面。开发前端时可另开终端运行 `npm run dev --prefix web`，Vite 会把 `/api` 请求代理到本机 Go 服务。

```sh
go vet ./...
go test -race ./...
npm run check --prefix web
```

- 设置 `TEST_DATABASE_URL` 后，Go 测试会在指定数据库中创建和清理独立 schema。未设置时会跳过数据库集成测试。
- 浏览器测试使用 `DATABASE_URL`，会为每个用例创建独立的测试账户并导入示例图书。请使用独立的测试库和 `BOOK_DIR`，不要指向正式书库。确保 `ADMIN_PASSWORD` 与测试库的管理员密码一致。

先构建前端，停止已运行的本地 Go 服务并确保端口 `8080` 空闲，再执行：

```sh
cd web
npx playwright install chromium
npm test
```

[Playwright 测试](web/tests/library.spec.ts) 会自动启动 Go 服务，覆盖多格式阅读、移动端布局、离线同步和多会话进度冲突。

## 许可证

SystemLibrary © 2026 NaturalSelect。项目原创内容采用 [PerryLink AGPLNC-1.0](https://github.com/PerryLink/agplnc/blob/main/LICENSE) 的 2026-12-21 修订版，标识为 `LicenseRef-PerryLink-AGPLNC-1.0`。本软件不提供担保。完整条款和归属声明见 [LICENSE](LICENSE) 与 [NOTICE](NOTICE)，第三方组件仍适用各自的许可证。

这是源码可用许可证，不是标准 GNU AGPL。**NC 指 No Claude，不是禁止商用**。许可证不向 Anthropic 或其他被排除方授予权利。依第 18 条，被许可人不得使用 Claude、Claude Code 或其他被排除方的产品或服务提交、存储或处理本项目的全部或部分内容，即使关闭训练或数据留存也一样。

再分发时须随附 LICENSE 和 NOTICE，并按条款提供对应源码。修改后通过网络提供服务时，须按第 13 条向被排除方以外的远程用户显著提供免费获取该版本对应源码的入口。部署修改版时，请将账户页的源码链接指向你的实际版本。

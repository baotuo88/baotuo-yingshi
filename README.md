<p align="center">
  <img src="docs/assets/readme-banner.png" alt="宝拓影视" width="100%">
</p>

<p align="center">
  <a href="https://github.com/baotuo88/baotuo-yingshi/stargazers"><img src="https://img.shields.io/github/stars/baotuo88/baotuo-yingshi?style=flat-square&logo=github&label=Stars" alt="Stars"></a>
  <a href="https://github.com/baotuo88/baotuo-yingshi/forks"><img src="https://img.shields.io/github/forks/baotuo88/baotuo-yingshi?style=flat-square&logo=github&label=Forks" alt="Forks"></a>
  <a href="https://github.com/baotuo88/baotuo-yingshi/commits/main"><img src="https://img.shields.io/github/last-commit/baotuo88/baotuo-yingshi?style=flat-square&label=Last%20Commit" alt="Last commit"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/baotuo88/baotuo-yingshi?style=flat-square&label=License" alt="License"></a>
</p>

影视聚合站点。后端 Node.js + Express，前端 Vue 3 + Bootstrap，附带 Kotlin + Jetpack Compose 的 Android 客户端。

- 部署与使用教程 https://minerchu.github.io/dongguaTV/
- 后台地址：`http://服务器IP:3000/admin.html`

## 界面

| 首页 | 详情 |
| --- | --- |
| ![首页](docs/assets/screenshots/home-tmdb.jpg?v=20261109) | ![详情](docs/assets/screenshots/tmdb-detail.jpg?v=20261109) |

电脑和电视使用横版剧照，手机自动切换无字竖版海报。详情页由大背景、海报缩略图和 TMDb 透明 Logo 组成。

## 部署

需要 Docker 20.10+ 和 Docker Compose v2。无需在部署设备编译；根据设备和功能选择主站镜像：

| 标签 | Linux 设备 | 后台生成 Android APK | 适用场景 |
| --- | --- | --- | --- |
| `latest`（默认） | amd64 | 支持 | Intel/AMD 服务器，需要定制客户端 |
| `lite` | amd64、arm64 | 不支持；可下载数据目录中已有的 APK | ARM64 NAS、只需要观影服务的设备 |

ARM64 设备首次部署前，在 `.env` 添加 `BAOTUO_IMAGE=ghcr.io/baotuo88/baotuo-yingshi:lite`。两个版本共用 Compose 和 `./data` 挂载；切换前备份整个 `data/`（含 APK 签名），不要同时启动两个实例写入同一目录。可固定版本，例如发布 `v1.0.0` 后使用 `:v1.0.0-lite`。新标签只有在对应 GitHub Actions 发布成功后才能拉取。

[开发路线与轻量版验收清单](docs/roadmap.md)

将 [docker-compose.yml](docker-compose.yml) 和 [.env.example](.env.example) 下载到同一目录，把 `.env.example` 复制为 `.env`，先将 `ADMIN_PASSWORD` 改为强密码，再运行：

```bash
docker compose pull
docker compose up -d
```

**发布自己的镜像：** 启用仓库的 GitHub Actions，推送到默认分支会发布 `latest`，推送 `v*` 标签（例如 `v1.0.0`）会发布同名镜像标签。工作流使用自带的 `GITHUB_TOKEN`，需允许写入 Packages。首次发布后，在 GitHub Packages 将包设为 Public，其他设备即可匿名拉取；私有包需要先 `docker login ghcr.io`（使用有读取权限的账号和 `read:packages` 令牌）。如果仓库不是 `baotuo88/baotuo-yingshi`，在部署端 `.env` 设置 `BAOTUO_IMAGE=ghcr.io/你的账号/你的仓库:latest`（账号和仓库名均用小写）。也可以将 `latest` 换为已发布的版本标签以固定版本。

本地源码调试仍可运行 `docker build -t baotuo-video:local .`，在 `.env` 设置 `BAOTUO_IMAGE=baotuo-video:local` 后直接 `docker compose up -d`，无需拉取主站镜像。

启动后访问 `http://服务器IP:3000`，登录后台的「系统设置」填写 TMDb 凭据；短 Key 和长 Token 任选一个，整段粘贴也能自动识别。

默认会同时启动 PanSou，地址为 `http://pansou:8888`，不需要在公网开放 8888。

正式使用建议选一台能稳定访问 TMDb 的海外服务器；域名和 HTTPS 配置见[教程](https://minerchu.github.io/dongguaTV/#reverse-proxy)。

不想用 Compose 时，可以构建单容器版本：

```bash
docker build -f Dockerfile.allinone -t baotuo-video:allinone .

docker run -d --name baotuo-video \
  -p 3000:3000 \
  -v baotuo-video-data:/app/data \
  -e ADMIN_PASSWORD=你的密码 \
  baotuo-video:allinone
```

All-in-One 和轻量版都不包含 APK 编译组件。需要后台生成 Android 客户端时，请在 amd64 设备上使用默认 `latest` 镜像，或用标准 `Dockerfile` 构建。

## 网页播放器：同集换源

遇到「无法读取播放列表」「源站限制了访问来源」时，通常有三种原因：源站不允许其他网站直接播放（CORS）、播放地址已失效，或者 HTTPS 页面加载了 HTTP 视频。

- 优先换一条线路，或在「同集换源」里手动切到另一来源。
- 如果是自有媒体/CDN，优先在媒体服务器放行前台站点的 Origin，例如 `https://yingshi.baotuo.qzz.io`。主列表、子列表、分片和密钥都需要支持 HTTPS 和正确的跨域响应；改前台自己的跨域头不能替源站授权。收到 403 请检查源站授权，404 请刷新地址或换源，解码失败请换兼容格式。
- 对**允许本站中转**的 HTTPS 媒体源，HLS.js 网页播放可在网络错误时额外尝试一次同源中转。默认关闭，不是 Android 或所有浏览器的通用代理。在部署目录更新 Compose 配置后，在 `.env` 同时设置 `PLAY_PROXY_ENABLED=1` 和 `PLAY_PROXY_ORIGINS=https://media.example.org,https://segments.example.org`（示例需替换），执行 `docker compose up -d`。填写实际媒体域名，而非采集 API；分片、密钥及重定向使用的源也必须明确允许。只列专用媒体域名，不要列用户可上传任意文件的公共托管站。
- 中转消耗本站出站带宽，不解决上游拒绝授权、链接失效或解码问题。保持 `PLAY_PROXY_ENABLED=0` 可只直连；既有直播行为不受该开关影响。

播放卡住或失败时，在播放器中手动选择同集换源。选择范围是当前影片已有的其他来源，不会搜索新站点，也不会自动跳集。只有能明确对应的集数才适合续播；如果是预告、不同剪辑、集数不明或存在多个可能的结果，请返回普通选集手动核对。

以第 3 集 12:40 为例：尝试 B 线路时先保留 A 的续播记录；B 能播放并恢复到相应时间后才切换记录。失败时仍可从原记录继续。已配对的浏览器通过已有的「跨设备续播」同步成功后的线路、集数和进度；未配对仍只保存在本机。

## 手机和电脑接着看（浏览器）

默认只在当前浏览器保存继续观看和影片收藏。想让手机接着电脑的进度看，请在两台设备上打开**同一个站点**，不需要管理员密码或注册账号：

1. 在顶部导航点击「设备同步」，勾选同意上传本机记录，点「创建同步组」，再点「生成配对码」。
2. 在手机浏览器的同一入口选择加入，输入 8 位配对码（5 分钟有效，只能使用一次）。不要把配对码发给其他人；加入者可以读取、修改记录或解散整组。
3. 在电脑暂停播放，待同步完成后，在手机刷新同步，点击「继续观看」。配对离线时仍使用本地记录；重新连线时，不同影片的变更可以合并，同一记录已被其他设备改动或删除则以服务器版本为准。
4. 不再共享时，在任一已配对浏览器解除绑定；所有设备的同步凭据随之失效，已下载到设备的本地副本不会被远程擦除。只清除浏览器数据不等于解散同步组。

仅同步网页的影视续播和影片收藏，不同步直播收藏、后台设置或 Android 原生客户端。公网请使用 HTTPS；只希望提供本地模式的站长可在 `.env` 设置 `LIBRARY_SYNC_ENABLED=0`，再执行 `docker compose up -d`。关闭开关不会删除服务器上的旧记录。同步库在 `data/library-sync/`，后台的站点配置备份不包含它；迁移前请停服备份整个 `data/`，并妥善保护备份中的观看记录。解除整组配对后，当前服务器会删除该组；旧备份不会自动擦除，不要用包含已撤销绑定的旧快照回滚同步库。每组最多 8 台设备，保留最近 40 条观看记录和 80 条收藏。

## Android 客户端

1. 在后台添加至少一个可用的 Maccms 接口。
2. 打开「Android 客户端」，填写应用名称和手机能访问的服务器地址。
3. 可选上传 512×512 PNG 图标，修改版本号和版本名称。
4. 保存后等待生成完成，在后台或首页下载 APK。
5. 客户端首次打开可点「扫码连接服务器」，扫描后台 Android 页面的二维码，不用手输地址。

![后台生成 Android 客户端](docs/assets/screenshots/admin-android.jpg?v=20261109c)

标准 Docker 镜像已经包含 Android SDK、Gradle、apktool 和签名工具。第一次构建镜像会下载依赖，耗时较长；后续修改客户端配置只会重新打包 APK，通常几十秒完成。

签名保存在 `data/android-client/`。升级服务时请保留整个 `data/`，否则手机可能无法覆盖安装。

客户端设置页可以检查站点是否生成了新版本；发现新版本会直接打开下载地址。播放页右上角可以把当前集交给系统里的其他播放器或投屏应用。

## 采集站

仓库不带采集站地址。新安装的站点列表为空，请在后台自行添加。

常见接口地址：

```text
https://example.com/api.php/provide/vod
https://example.com/inc/apijson.php
```

在浏览器里给地址加上 `?ac=list&pg=1`，返回包含 `list` 的 JSON 才可用。

可以搜索：

- `"api.php/provide/vod"`
- `inurl:"api.php/provide/vod"`
- `"inc/apijson.php"`
- `maccms 采集接口`

后台的「导入采集源」支持两种方式，解析后会先查重，再让你勾选导入：

- **TVBox 配置**：每行粘贴一个配置地址。支持明文 JSON、Base64、图片尾部隐写、TVBox 2423/2324 加密，以及配置里的 `urls` 仓库。
- **苹果CMS 接口**：每行一个接口，可以只填地址，也可以写成「名称,地址」。

```text
资源站A,https://example.com/api.php/provide/vod
资源站B,https://example.org/inc/apijson.php
```

预览表里会直接标出「新接口」和「已存在」，已存在的不能重复导入。TVBox 里的 `csp_` 内置源、Jar 源需要播放器自己运行，网页后台用不了，会自动跳过并显示原因。

站点配置保存在 `data/db.json`，不会提交到 Git。

## 自定义适配器

内置采集只支持 Maccms JSON。遇到自建 JSON、非标准 JSON 或需要自己拼接请求头的站点，可以写一个服务端适配器。

1. 把 `.js` 文件放进 `data/adapters/`。
2. 打开后台「采集站管理」→「重载适配器」。
3. 添加采集站时切到「自定义适配器」，选择适配器、填写基础地址和 JSON 配置。

仓库里有一个通用示例：

```bash
mkdir -p data/adapters
cp examples/adapters/generic-json.js data/adapters/
```

然后点「重载适配器」。示例支持配置：

```json
{
  "searchPath": "/api/search",
  "queryParam": "q",
  "detailPath": "/api/detail/{id}",
  "testQuery": "测试"
}
```

适配器接口和完整示例见 [examples/adapters/README.md](examples/adapters/README.md)。适配器会在服务端执行，只安装你信任的代码。

## 配置与端口

| 变量 | 用途 |
| --- | --- |
| `ADMIN_PASSWORD` | 后台密码，公网部署前必须修改 |
| `TMDB_API_KEY` | 短的 TMDb API Key；也可以在后台「系统设置」填写 |
| `TMDB_READ_TOKEN` | 长的 TMDb Read Access Token；和 API Key 二选一 |
| `HOST_PORT` | Docker 对外端口，默认 `3000` |
| `PANSOU_URL` | 使用外部 PanSou 时填写；Compose 默认使用内置实例 |

后台「系统设置」里填写的 TMDb 凭据优先于环境变量，两种凭据只需填一个。完整配置见 [.env.example](.env.example)。改端口只需在 `.env` 写 `HOST_PORT=8080`，再执行 `docker compose up -d`；容器内部仍是 `3000`。

服务器无法直连 TMDb（例如部署在国内）时，在后台「系统设置 → TMDb 网络线路」填写 TMDb 反代根地址即可，保存后立即生效。注意：网站域名反代的目标是 `http://127.0.0.1:3000`，TMDb 反代的目标只有 `api.themoviedb.org` 和 `image.tmdb.org`，两者不要混用。Cloudflare Worker、Nginx 和宝塔配置见[这里](https://minerchu.github.io/dongguaTV/#tmdb-proxy)。

## 数据与更新

后台「备份与恢复」可以下载、创建和恢复备份；自动备份在 `data/backups/`，每天一次，保留 7 份。

```bash
docker compose pull
docker compose up -d
```

`data/db.json` 不会因重建容器丢失。API 与二次开发接口见[教程](https://minerchu.github.io/dongguaTV/#api)。

## 常见问题

搜索没结果先在后台 PING 测速；播放失败请手动切换线路。很多源本身不提供 m3u8，不是所有采集站都能直接播放。首页没有海报多半是 TMDb Key 或服务器网络问题。更多排查见[教程 FAQ](https://minerchu.github.io/dongguaTV/#faq)。

## 安全

- 公网部署前修改 `ADMIN_PASSWORD`。
- 建议配置 HTTPS。
- 不要提交 `db.json`、`.env` 或采集站地址。
- 定期备份数据。

## 免责声明

本项目只做接口聚合，不存储或发布影视内容。采集站和网盘资源均由第三方提供，请只接入你有权使用的接口，并遵守当地法律法规。

## License

MIT，详见 [LICENSE](LICENSE)。

## Star History

[![Star History Chart](https://api.star-history.com/svg?repos=baotuo88/baotuo-yingshi&type=Date)](https://star-history.com/#baotuo88/baotuo-yingshi&Date)

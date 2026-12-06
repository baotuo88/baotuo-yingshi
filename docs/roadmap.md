# 宝拓影视二开路线

按可独立发布和回退的阶段推进。第二期起均为计划，不是现有功能。

| 阶段 | 交付范围 | 验收场景 |
| --- | --- | --- |
| 1 · 轻量部署 | 新增 `lite`；标准镜像继续支持 APK 生成。共用现有 Compose 和数据目录，不迁移数据库。 | 见下方分架构验收。 |
| 2 · 跨设备续播 | 先做浏览器之间的可选设备配对，保持未配对用户本地存储；实现短时单次配对码、设备解除绑定，定义删除与离线写入的冲突规则，再接 Android。 | 电脑看至第 3 集 12:40，在另一设备配对后能继续；解除绑定后不能再读取或写入对方记录。 |
| 3 · 同集换源 | 先做手动切换：按季、集匹配候选；不同剪辑或不明确匹配时由用户确认，不自动跳集。 | 原线路失败，切到同集另一来源，能定位进度；不支持定位时明确提示。 |
| 4 · 电视遥控器 | 先覆盖 Android TV 的启动入口、首页焦点、选集和播放器返回路径，再扩展搜索。 | 真机仅用方向键、确定和返回即可续播；从播放器返回能回到原来选中的剧集。 |

## 第一期发布验收

1. 等默认分支的轻量镜像工作流通过，执行 `docker buildx imagetools inspect ghcr.io/baotuo88/baotuo-yingshi:lite`，确认包含 `linux/amd64` 和 `linux/arm64`。同样检查 `ghcr.io/fish2018/pansou:latest`：这是独立上游镜像，架构和可用性不由本项目控制。
2. 在对应架构设备创建独立测试目录，复制 Compose 和配置模板，设置管理员强密码以及 `BAOTUO_IMAGE=ghcr.io/baotuo88/baotuo-yingshi:lite`。执行 `docker compose pull`、`docker compose up -d`、`docker compose ps`，检查主站健康且 PanSou 正常运行。
3. 打开首页，使用自有或获授权的测试源检查搜索、详情、选集、播放；后台 Android 页面应提示不能生成 APK。已有的 APK 应可下载。不要用空站点列表判断搜索功能失效。
4. 修改一个可识别的后台设置，执行 `docker compose down` 再 `docker compose up -d`，确认设置仍在。使用副本测试：在 amd64 上切回完整版后，原设置和已有 APK 签名仍可使用。
5. 上线前记录当前可用版本标签和备份（整个 `data/`）。回退时将 `BAOTUO_IMAGE` 改回适合该架构的上一版本，再执行 `docker compose pull` 和 `docker compose up -d`；ARM64 不要回退到仅支持 amd64 的完整版。

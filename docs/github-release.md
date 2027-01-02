# GitHub 构建、发布与应用更新

仓库：https://github.com/dadandiaoming/sendP 。CI 在 master/main 推送和 PR 时运行 macOS、Windows、Linux 的前端构建、测试和 Rust 测试。

## 首次配置

更新签名密钥已在本机 `.local-signing/sendp.key` 生成，公钥已写入 Tauri 配置，私钥目录被 Git 忽略。请将私钥安全备份；丢失或更换密钥会导致已安装版本无法验证后续更新。

在仓库 Settings → Secrets and variables → Actions 添加：

- `TAURI_SIGNING_PRIVATE_KEY`：`.local-signing/sendp.key` 的完整内容。
- `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`：当前生成的密钥密码为空，可不设置。

私钥绝不能提交到仓库。工作流使用仓库自动提供的 `GITHUB_TOKEN` 上传 Release，无需另建发布 Token。如果仓库未开放 Actions，需要先启用。Apple/Windows 开发者签名和公证是独立配置；当前 macOS 使用 ad-hoc 签名，不包含 Apple 公证。

## 发版

1. 将 `package.json`、`package-lock.json`、`src-tauri/tauri.conf.json`、`src-tauri/Cargo.toml`、`src-tauri/Cargo.lock` 中应用版本同步提高（可通过 npm install --package-lock-only、cargo check 更新锁文件）。
2. 在 `docs/releases/v<版本>.md` 编写更新说明，然后将说明与代码一起提交并推送。工作流会把说明写入 Actions 摘要、GitHub Release 和自动更新清单。
3. 创建同版本标签，例如 `git tag v0.2.26`，然后 `git push origin v0.2.26`。也可在 Actions 手动运行 Release，并填写已有的版本标签。

工作流生成 macOS Apple Silicon/Intel 的 DMG 和更新包、Windows x64 NSIS 安装包、Linux x64 deb/AppImage，以及签名和 `latest.json`。所有平台先上传到草稿 Release；全部构建成功且四个平台更新条目完整后才转为正式 Release，避免客户端拿到不完整更新。

## 客户端

启动 5 秒后检查更新，此后每 6 小时检查一次，也可手动点击“检查应用更新”。发现新版本后显示安装按钮，发送或定时任务未停止时禁止安装。安装前验证更新包签名，完成后重启；本地项目配置不删除。

更新源为 `https://github.com/dadandiaoming/sendP/releases/latest/download/latest.json`。仓库与 Release 需允许客户端公开读取；私有仓库需要另设可公开访问的更新源，不能在客户端嵌入 GitHub Token。

0.2.6 及更早的已安装版本没有更新插件，需要先手工安装一次含更新插件的新版本，此后即可使用内置更新。

本机打包也需要签名环境变量，例如将 `TAURI_SIGNING_PRIVATE_KEY` 设置为 `.local-signing/sendp.key` 的绝对路径后运行打包命令；CI 会从 Secret 读取。

参考：[Tauri 更新插件](https://v2.tauri.app/plugin/updater/)、[Tauri GitHub Action](https://github.com/tauri-apps/tauri-action)。

# macOS 和 Windows 打包

打包命令使用当前工作区代码，默认采用 `src-tauri/tauri.conf.json` 中的版本号。通过 `--version` 临时覆盖应用版本，不修改配置文件、package.json 或 Cargo.toml。

```sh
npm run package:mac
npm run package:windows
npm run package:all -- --version 0.1.1
```

macOS 默认构建本机架构的 `.dmg` 和 `.app.zip`。Windows 默认构建 x64 NSIS 安装包和应用 `.exe`。`package:all` 在 macOS 上依次执行这两个构建。Windows 主机使用 `package:windows`。

## 架构和版本

```sh
npm run package:mac -- --arch arm64 --version 0.1.1
npm run package:mac -- --arch x64 --version 0.1.1
npm run package:mac -- --arch universal --version 0.1.1
npm run package:windows -- --arch x64 --version 0.1.1
npm run package:windows -- --arch arm64 --version 0.1.1
npm run package:all -- --dry-run
```

不同版本、平台和架构分别输出到 `artifacts/releases/<版本>/<平台>-<架构>/`。同版本、同架构重新打包会覆盖该目录的同名产物。目录内提供 `SHA256SUMS.txt` 和 `build-info.json`。构建失败会以非零状态退出。

## 本机依赖

所有平台需要 Node.js、npm 和 Rust，以及 `npm ci` 安装的前端依赖。

- macOS 构建需要 Xcode Command Line Tools。Intel 或通用版构建需要安装 `x86_64-apple-darwin` Rust target。通用版还需要 `aarch64-apple-darwin` target。
- Windows 本机需要 Visual Studio C++ Build Tools、Windows SDK 和 MSVC Rust target。
- 在 macOS 交叉构建 Windows 时，需要 NSIS、LLVM、LLD、cargo-xwin 和 Windows Rust target。

```sh
brew install nsis llvm lld
rustup target add x86_64-pc-windows-msvc
cargo install --locked cargo-xwin
export PATH="$(brew --prefix llvm)/bin:$(brew --prefix lld)/bin:$HOME/.cargo/bin:$PATH"
npm run package:windows
```

`cargo-xwin` 首次构建会下载 Windows SDK，需要联网。Windows ARM64 构建还需要 `aarch64-pc-windows-msvc` target。macOS 安装包需要在 Mac 上生成。

本机隔离的 Windows 工具链可放在 `.tooling/windows/`，其中 `cargo/bin` 存放 rustup 代理，`rustup/` 存放工具链，`xwin/bin` 存放 cargo-xwin，`sdk/` 和 `target/` 缓存 SDK 与编译结果。打包脚本自动识别这个目录，按需查找 Homebrew 的 LLVM 和 LLD，不修改全局 PATH。也可用 `SENDP_WINDOWS_TOOLS` 指定其他位置。该目录不提交到 Git。

Windows 应用运行需要 WebView2 Runtime。NSIS 安装包默认根据 Tauri 配置处理其安装，裸 `.exe` 需要目标机器已安装 WebView2。macOS 未配置开发者签名时，脚本使用 ad-hoc 临时签名覆盖应用资源，不进行 Apple 公证。Windows 未配置证书时不签名。系统可能显示来源提示。跨平台编译成功后，仍应在目标系统验证启动、TCP/UDP/WebSocket 收发和文件导入。

官方参考为 [Tauri Windows 打包文档](https://v2.tauri.app/distribute/windows-installer/)。

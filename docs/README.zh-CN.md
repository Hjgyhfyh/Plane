# Plane

[Русский](../README.md) · [English](README.en.md) · [Español](README.es.md) · 简体中文

用于管理 Telegram 账号的 Windows 本地应用。

[下载 Windows 版 Plane](https://github.com/Hjgyhfyh/Plane/releases/latest)

![Windows 版 Plane 与演示账号](plane-desktop.png)

## 开始使用

1. 从最新版本中下载并运行 `Plane-Setup-…-x64.exe`。
2. 创建至少 12 个字符的主密码。Plane 会迁移已有账号和设置。全新安装时，请输入 API ID 和 API Hash。[获取 Telegram API 密钥](https://core.telegram.org/api/obtaining_api_id/)

安装包包含运行所需的依赖。打开更新对话框，即可手动检查新版本、查看上次成功检查的时间和版本历史。更新时，请在对话框中打开官方 GitHub Releases 页面，等当前操作完成后再运行下载的安装程序。

## 管理账号

- 使用 Telegram 登录验证码登录，或将 `.session` 文件、`tdata` 文件夹及 ZIP 压缩包拖入窗口。一次导入可以混合多种格式。
- 按姓名、用户名或 ID 搜索账号，按姓名、导入顺序或 Stars 余额排序，也可筛选 Premium 账号。
- 查看手机号、两步验证、Stars 余额和 Premium。Plane 会显示 Telegram 提供的订阅周期与日期。也可以手动填写到期日并查看剩余天数。使用 2FA 状态旁的按钮可以启用、更改或关闭两步验证（关闭需要输入当前密码）；密码和提示会发送到 Telegram，不会保存在 Plane 中。
- 打开登录事件标签页，开始检查自己账号的事件。Plane 显示事件类型和接收时间。窗口隐藏、退出标签页，或 Telegram 返回错误或暂停请求时，检查会停止。Windows 版 Plane 在窗口保护开启时可显示所选验证码 15 秒。复制验证码到剪贴板和系统登录通知默认关闭，可在应用设置中开启。通知仅在明确开始检查时显示，不包含姓名、手机号或验证码。每个账号可单独启用本地历史，仅保存最近 7 天内最多 100 条事件的时间和类型。关闭历史记录或删除账号时，会清除该账号的记录。更新会删除未关联账号的旧记录。

通知区域图标和 Windows 自动启动默认关闭。自动启动时 Plane 仅以锁定状态打开，不连接任何账号。图标菜单提供“锁定”和“退出”。
- 使用刷新按钮检查保存的会话。打开列表或切换账号时只读取本地数据。重启后仍会遵守 Telegram 的限流等待时间。
- 可导出 Telethon 的 `.session` 文件或包含 Telegram Desktop `tdata` 文件夹的 ZIP。

Plane 将账号资料、设置和会话加密保存在 `%LOCALAPPDATA%\Plane`。解锁需要原来的 Windows 用户账户和主密码。会话备份可用于访问账号，请妥善保管。[Telegram 并行连接说明](https://core.telegram.org/api/errors#406-not-acceptable)

## 开发

使用 Node.js 26 和 npm，运行 `npm ci` 与 `npm run dev`。开发环境使用独立的 `Plane-dev` 目录。构建 Windows x64 安装包需要 Git、Python、带 C++ 工具的 Visual Studio Build Tools 和 Windows SDK。运行 `npm ci --prefix desktop` 和 `npm run desktop:build`。

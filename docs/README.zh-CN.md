# Plane

[Русский](../README.md) · [English](README.en.md) · [Español](README.es.md) · 简体中文

用于管理 Telegram 账号的 Windows 本地应用。

[下载 Windows 版 Plane](https://github.com/Hjgyhfyh/Plane/releases/latest)

![Windows 版 Plane 与演示账号](plane-desktop.png)

## 开始使用

1. 从最新版本中下载并运行 `Plane-Setup-…-x64.exe`。
2. 首次打开时输入 API ID 和 API Hash，Plane 会把设置保存在本机。如果之前用过 Plane，已有账号和设置会继续保留。[获取 Telegram API 密钥](https://core.telegram.org/api/obtaining_api_id/)

安装包包含运行所需的依赖。Plane 会在后台下载 GitHub Releases 中的新版本，并在关闭应用时安装已下载的更新。

## 管理账号

- 使用 Telegram 登录验证码登录，或将 `.session` 文件、`tdata` 文件夹及 ZIP 压缩包拖入窗口。一次导入可以混合多种格式。
- 按姓名、用户名或 ID 搜索账号，按姓名、导入顺序或 Stars 余额排序，也可筛选 Premium 账号。
- 查看手机号、两步验证、Stars 余额和 Premium。Plane 会显示 Telegram 提供的订阅周期与日期。也可以手动填写到期日并查看剩余天数。
- 打开登录验证码标签页即可查看近期验证码及其日期和时间。标签页打开时，列表每 10 秒刷新一次。点击验证码即可复制。
- Plane 通过 Telegram 的账号资料请求检查本地会话。已确认失效的会话会显示原因，可以逐个或批量删除。网络故障只会使状态暂时无法验证。
- 可导出 Telethon 的 `.session` 文件或包含 Telegram Desktop `tdata` 文件夹的 ZIP。

设置和会话保存在 `%LOCALAPPDATA%\Plane`。会话备份可用于访问账号，请妥善保管。如果多个客户端使用同一会话副本，请一次只连接一个客户端。[Telegram 并行连接说明](https://core.telegram.org/api/errors#406-not-acceptable)

## 开发

使用 Node.js 22.13+ 和 npm，运行 `npm ci` 与 `npm run dev`。如需构建 Windows x64 安装包，运行 `npm ci --prefix desktop` 和 `npm run desktop:build`。构建结果与更新元数据位于 `release/`。

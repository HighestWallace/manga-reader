# 独立服务器部署

`server/index.mjs` 使用 Node.js 24 和内置 SQLite，不需要安装前端框架依赖即可运行。原有 Sites 部署继续保留；自托管入口复用相同阅读器与同步协议。

- 服务：`manga-reader.service`，以 `manga-reader` 用户运行；默认仅监听 `127.0.0.1:3000`。
- 程序：`/srv/manga-reader/current`，指向保留的版本目录。
- 数据：`/var/lib/manga-reader/manga.sqlite`，更新程序和服务重启均保留数据。
- 环境：`/etc/manga-reader.env`，root 可读，保存密钥摘要和会话签名密钥。
- HTTPS：Caddy 2.11.9 提供反向代理，自动申请与续期 Let's Encrypt 短期 IP 证书，配置为 `/etc/manga-reader/Caddyfile`，证书状态位于 `/var/lib/manga-proxy`。
- 端口：公网只使用已经开放的 80，访问地址需明确使用 `https://服务器IP:80/`。`manga-ingress.service` 按连接首字节把 HTTP 证书验证转发到本机 8080，把 TLS 原样转发到本机 8443，TLS 由 Caddy 终止；HTTP 自动跳转至 HTTPS。保留已有的 443 服务，3000、8080、8443、2019 仅监听本机。浏览器到 Caddy 的漫画站点通信使用有效的 HTTPS。

访问首页需要私有密钥。带 `#access=...` 的私有链接会自动登录；片段不会随 HTTP 请求发送，也会在使用后从地址栏移除。登录状态使用 HttpOnly、Secure、SameSite Cookie。多设备用同一密钥登录，并绑定同一 SMB 目录，即可同步章节和页码。密钥不放进源代码，不能从密钥摘要还原，请妥善保存访问链接。

迁移到新网址后，各浏览器需要重新选择本机目录。新服务器使用独立 SQLite 存储，不会自动读取旧 Sites 地址下的浏览器数据或 D1 数据；旧站点和旧记录继续保留。漫画文件不上传。

常用管理命令：

```sh
systemctl status manga-reader
systemctl restart manga-reader
journalctl -u manga-reader -n 50 --no-pager
systemctl status manga-proxy
systemctl status manga-ingress
journalctl -u manga-proxy -n 50 --no-pager
```

备份 SQLite 应使用在线备份接口或先停服务后复制数据库；运行时不要只复制主数据库而遗漏 WAL。原有云站点源码与配置不需要改动。

部署时安装官方 Node.js 24 Linux x64 与 Caddy Linux amd64 二进制，并核对官方发布的校验值（Node.js 使用 SHA-256，Caddy 使用 SHA-512）。复制本目录三个 systemd 服务及 Caddyfile，创建对应系统用户与数据目录，按 `environment.example` 创建权限为 600 的 `/etc/manga-reader.env`。访问密钥只保存 SHA-256 摘要，会话密钥需使用独立的随机值。不要在公网开放 Node.js 3000 端口。域名或端口变化时，同时修改 `PUBLIC_ORIGIN` 与 Caddyfile，再重启对应服务。

由于入口仅转发 TCP 字节，Caddy 看到的是本机入口的 IP，应用的错误密钥限流会由所有设备共同计数（15 分钟内最多 20 次失败）。访问日志未启用。若日后开放标准 HTTPS 端口，可直接由 Caddy 对外监听，并停用入口转发服务。

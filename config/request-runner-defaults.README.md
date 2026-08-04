# 接口调试/压测默认值

`request-runner-defaults.json` 用于给测试报告里的“接口调试 / 压测”自动补默认值。

常用字段：

- `activeEnv`：当前使用的环境，默认 `sit`。
- `environments.sit.gateway`：把 `{{gateway}}` 替换成真实网关，当前固定为 `https://sit-lens.leoao.com`。
- `environments.uat.gateway`：当前固定为 `https://uat-lens.leoao.com`。
- `environments.pro.gateway`：当前固定为 `https://lens.leoao.com`。
- `environments.sit.token`：把 `{{token}}` 替换成鉴权 token。
- `environments.sit.headers`：追加或覆盖公共请求头。
- `environments.sit.placeholders`：替换 `{{uid}}`、`{{traceId}}`、`{{bizKey}}` 等参数。
- `placeholders`：跨环境通用参数。

协议说明：

- HTTP/mock HTTP 入口可以单次调试和轻量压测。
- MQ/内部事件不能用通用 HTTP Runner 直接压测；需要专用 MQ producer 或压测平台。
- Dubbo/RPC 不能由浏览器 HTTP Runner 直压；需要 Dubbo 泛化调用、网关桥接或专用压测脚本。

不要把真实长期 token 提交到仓库；本地使用即可。

# 企业微信连接器用户研究

核对日期 2026-11-29。接口结论来自企业微信开放平台和官方 SDK。业务场景来自公开作者的开发、产品和使用经验，未在真实企业租户中试接。

## 官方能力与授权

| 入口 | 可读取的内容、权限与限制 |
| --- | --- |
| 普通自建应用回调 | 管理员在应用的「设置 API 接收」配置 URL、Token 和 EncodingAESKey。GET 验证 URL，POST 接收成员发给应用的消息（如文本、图片、语音）和已订阅事件。开放平台未提供用普通自建应用读取任意普通群正文、回溯群历史或跨群订阅成员个人被 @ 的权限。 [消息格式](https://developer.work.weixin.qq.com/document/path/90239) · [加解密方案](https://developer.work.weixin.qq.com/document/path/90968) |
| OA 审批 | 自建应用须加入「审批 → 可调用接口的应用」并开启「审批状态通知事件」，才能接收指定类型的 `sys_approval_change`。按 `SpNo` 关联同一审批单，`StatuChangeEvent=5` 明确表示原生催办。群聊里写的催办需要来自另一个合法消息源，其他状态变化按其原始类型处理。 [审批申请状态变化回调通知](https://developer.work.weixin.qq.com/document/path/91815) |
| 应用群聊 | `GET /cgi-bin/appchat/get` 查已知 `chatid` 的群名、群主和成员。应用群是自建应用通过接口创建的内部群，此类接口要求自建应用可见范围为根部门。适用于读取群资料，接口无群消息历史或增量消息游标。 [获取群聊会话](https://developer.work.weixin.qq.com/document/path/98914) |
| 客户联系群 | `POST /cgi-bin/externalcontact/groupchat/list` 按 `cursor` 分页，`POST /cgi-bin/externalcontact/groupchat/get` 取群名、群主和成员等资料。须使用具有客户联系接口权限的凭证，例如客户联系 Secret，或列为可调用应用的自建应用 Secret。返回范围受调用应用可见范围与群主权限约束。列表的 `cursor` 延续本次查询，群变更事件可触发资料更新。两个接口都没有聊天正文或消息摘要。 [客户群列表](https://developer.work.weixin.qq.com/document/path/92120) · [客户群详情](https://developer.work.weixin.qq.com/document/path/92122) |
| 会话内容存档 | 管理员单独开通、配置存档人员与对应版本、告知员工，并遵循外部联系人同意机制。企业获授权的服务配置存档 Secret、RSA 密钥，调用 Finance SDK 的 `GetChatData` 和 `DecryptData`。从 `seq=0` 首拉，后续传已处理的最大 `seq`，响应从 `seq+1` 起，单次最多 1,000 条，官方读取窗口最长 5 天。群消息带 `roomid`，普通文本格式仅有 `text.content`，没有结构化的 @ 目标字段。连接器可消费授权服务导出的摘要并读取来源明确提供的提及身份。摘要属于授权服务处理结果。 [获取会话内容](https://developer.work.weixin.qq.com/document/path/91774) · [获取会话同意情况](https://developer.work.weixin.qq.com/document/path/91782) |
| 智能机器人长连接 | 单独创建智能机器人，启用长连接 API 模式。用 BotID 和机器人 Secret 建立 `wss://openws.work.weixin.qq.com` WebSocket，接收发给机器人的消息，例如群内 @ 机器人。这个入口没有普通自建应用回调或跨群读取个人 @ 的权限。本连接器的中继 WebSocket 只提示队列更新，增量数据通过 HTTP 拉取。 [机器人接收消息](https://developer.work.weixin.qq.com/document/path/100719) · [智能机器人长连接](https://developer.work.weixin.qq.com/document/path/101463) · [企业微信官方 SDK](https://github.com/WecomTeam/aibot-node-sdk/blob/main/README.md) |

## 首用诊断

`GET https://qyapi.weixin.qq.com/cgi-bin/gettoken` 用企业 CorpID 和对应应用的 CorpSecret 换取 access token。按返回的 `expires_in` 缓存，失效再取。Token 错误处理须结合失败的接口和凭据类型。 [获取 access_token](https://developer.work.weixin.qq.com/document/path/91039)

| 错误码 | 含义和核对步骤 |
| --- | --- |
| 40001 | Secret 不合法。回到「应用管理 → 对应自建应用」核对当前 Secret 及其所属 CorpID。确认有权调用目标接口且未误用客户联系 Secret、机器人 Secret 或回调 Token。 |
| 40014 / 42001 | Access token 不合法或已过期。丢弃该缓存并重新取 token 后重试原请求一次。仍失败时核对使用的企业、应用和权限，保留错误结果。 |
| 60020 | 发出 API 请求的公网出口 IP 不安全。确认发起请求的机器或网关实际使用的固定公网出口，由管理员加入对应应用「企业可信 IP」，等待约 1 分钟后重试。第三方服务 IP 受官方规则约束。 |

错误码和适用范围见 [全局错误码](https://developer.work.weixin.qq.com/document/path/90313)。可信 IP 约束的是连接器向企微发出的 API 请求。回调由企业微信访问配置的入口地址，开发隧道用于入站转发。保存回调配置时校验 `msg_signature`，解密 `echostr`，核对接收方 CorpID 后原样返回明文。POST 对密文做相同验签与解密，再接收入站事件。 [加解密方案](https://developer.work.weixin.qq.com/document/path/90968)

## 跟进场景与设计依据

- **项目群和跨群 @我。** 企业微信客户端已有 `@我`、内外部群与项目标签筛选。公开开发者经验提到多个群和沟通渠道需定期回看，来不及处理的消息要另标待办。连接器筛选使用已授权输入中的群、重点联系人和显式提及身份，保留消息来源供回查。现有资料证实客户端功能与多群跟进负担，未给出跨群遗漏率。 [企业微信官方 App 页面](https://apps.apple.com/cn/app/id1087897068) · [腾讯云开发者社区的多渠道跟进经验](https://developer.cloud.tencent.com/article/2385196)
- **上下游协作和审批催办。** 腾讯云供应链案例描述销售、采购和库存、财务跨系统处理时依赖人工核对与消息催办，微搭公开模板也提供催审批的拉群流程。由此把审批单号或可信业务单据 ID 用于识别上下文。商务交期变更示例里的“改到周五”要能绑定到已知订单或由用户选定目标。 [腾讯云供应链应用场景](https://cloud.tencent.cn/document/product/1831/139461) · [腾讯云微搭审批催办模板](https://cloud.tencent.com/document/product/1301/101120)
- **客户服务群。** 腾讯企点公开说明客服在社群中需要查看客户历史工单和进展，工单补充回复需要通知处理人。会话存档实践也报告了外部参与者拒绝后的消息缺口。客户补发报错可以关联已绑定的同群工单，保留原消息 ID、会话、发送时间和摘要。缺少 ID 关联时由用户选定事项，避免把同一客户群里的不同故障合并。 [腾讯企点工单实践](https://developer.cloud.tencent.com/article/2125673) · [开发者的会话内容存档实测](https://www.cnblogs.com/taoshihan/p/19268916)
- **接入排障。** 开源连接器作者记录了普通群添加机器人与自建应用的产品差异，以及回调路径虽可达、企微仍可能拒绝 URL 校验的情况。连接测试应分别显示 API 出站鉴权和企微入站回调状态。 [开源连接器实操记录](https://github.com/dingxiang-me/OpenClaw-Wechat/blob/main/README.md)

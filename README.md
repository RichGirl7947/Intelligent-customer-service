# Super Support

一个基于 TypeScript 构建的企业级智能客服 Agent。它面向电商售后场景，可以在已认证客户范围内查询订单、判断退款资格、提交退款、查询服务政策，并在自动流程无法解决时创建人工客服工单。

项目重点不只是“让模型聊天”，而是解决智能客服落地中的四个核心问题：**业务事实可信、客户数据隔离、高风险操作可控、失败后能够转人工**。

## 业务能力

| 能力 | 实现方式 |
| --- | --- |
| 客户识别 | 客户身份由服务端注入，模型不能修改 `customerId` |
| 订单查询 | 查询当前客户订单、商品、金额、状态和物流 |
| 退款处理 | 规则引擎检查资格，明确确认后才允许提交 |
| 政策问答 | 内置政策搜索，并支持 RAG 企业知识库扩展 |
| 人工升级 | 物流异常、超期退款等情况自动转售后工单 |
| 会话连续性 | Session 持久化、长期记忆和上下文压缩 |
| 成本治理 | Token、缓存命中、实际成本与节省金额统计 |
| 安全治理 | RBAC、Hook Pipeline、审计日志和危险 Bash 拦截 |

## 系统架构

```mermaid
flowchart LR
    C["客户 / CLI"] --> I["认证客户上下文"]
    I --> P["客服 Prompt Pipeline"]
    P --> A["Agent Loop"]
    A <--> L["Qwen / Mock Model"]

    A --> R["Tool Registry"]
    R --> RBAC["角色与工具过滤"]
    RBAC --> PRE["Pre-Tool Hooks"]
    PRE --> LOCK["并发与独占锁"]
    LOCK --> TOOLS["客服业务工具"]
    TOOLS --> POST["Post-Tool Hooks"]

    TOOLS --> ORDER["客户 / 订单服务"]
    TOOLS --> REFUND["退款规则与申请"]
    TOOLS --> TICKET["人工工单"]
    TOOLS --> KB["政策搜索 / RAG"]

    A --> SESSION["Session / Context"]
    A --> USAGE["Usage / Cost"]
```

### 退款安全流程

```mermaid
sequenceDiagram
    participant U as 客户
    participant A as Super Support
    participant E as 退款规则引擎
    participant O as 订单服务

    U->>A: 我想退掉耳机
    A->>E: check_refund_eligibility(orderId)
    E->>O: 校验归属、状态、签收时间
    O-->>E: 当前客户订单数据
    E-->>A: 可退款 ¥399
    A-->>U: 说明金额和规则，请求明确确认
    U->>A: 确认退款
    A->>O: request_refund(confirmed=true)
    O-->>A: 退款申请已提交
    A-->>U: 返回处理时效和下一步
```

## 关键安全设计

### 1. 服务端身份隔离

客服工具不接收 `customer_id`。当前身份由服务端闭包注入，即使模型尝试传入其他客户号，也无法读取其他客户订单。

### 2. 退款双重门槛

退款必须同时满足：

1. `check_refund_eligibility` 规则校验通过。
2. 客户明确确认，工具收到 `confirmed=true`。

### 3. 最小工具暴露

客服模式默认使用 `guest` 角色，只向模型暴露客服业务工具和 RAG 搜索。文件写入、Shell、MCP 管理等开发者工具仍保留在 Runtime 中，但不会进入客服模型上下文。

### 4. 自动转人工

已发货退款、超过七天期限、物流异常或政策无法匹配时，Agent 会使用 `create_support_ticket` 转交人工处理，而不是编造解决方案。

## 内置演示数据

默认客户：

```text
客户号: cust_001
姓名: 小明
等级: gold
```

| 订单号 | 商品 | 状态 | 金额 | 可演示场景 |
| --- | --- | --- | ---: | --- |
| `SO20260808001` | 降噪蓝牙耳机 | 已签收 2 天 | ¥399 | 七天无理由退款 |
| `SO20260809002` | 机械键盘腕托 | 运输中 | ¥129 | 物流查询、转人工 |
| `SO20260720003` | USB-C 扩展坞 | 已签收 18 天 | ¥89 | 超期退款、人工审核 |

系统另有 `cust_002` 的隔离数据，用于自动化测试跨客户越权访问。

## 快速开始

### 环境要求

- Node.js 20+
- pnpm 11+

```bash
pnpm install
copy .env.example .env
pnpm start
```

macOS/Linux 使用：

```bash
cp .env.example .env
```

启动后打开 [http://127.0.0.1:3000](http://127.0.0.1:3000)，进入智能客服可视化工作台。

不配置 API Key 时使用离线 Mock Model，可以稳定演示客服界面。配置 `DASHSCOPE_API_KEY` 后切换到真实 Qwen，体验完整的自主工具调用流程。

如需使用原来的终端客服界面：

```bash
pnpm cli
```

## 推荐演示流程

进入项目后输入：

```text
/customer
/orders
查看我的订单
订单 SO20260808001 可以退款吗？
确认退款，原因是佩戴不舒服
订单 SO20260809002 的物流一直没更新
/tickets
/context
/usage
```

其他管理命令：

```text
/hooks              查看审计 Hook
/role               查看当前角色
/role owner         切换到系统管理员模式
/role guest         回到最小权限客服模式
status              查看 Session、Token 和 Memory 状态
```

## 配置

```dotenv
DASHSCOPE_API_KEY=
USE_MOCK_MODEL=false
CUSTOMER_ID=cust_001
ENABLE_DEVELOPER_TOOLS=false
GITHUB_PERSONAL_ACCESS_TOKEN=
WEB_PORT=3000
```

`ENABLE_DEVELOPER_TOOLS=true` 时才连接 GitHub MCP 并展示通用开发者工具，默认客服业务不需要开启。
面试现场可以设置 `USE_MOCK_MODEL=true` 强制使用离线演示，避免网络或账户状态影响。

## 工程能力

底层 Runtime 仍然包含：

- 流式 Agent Loop、步骤上限和 Token 熔断
- 指数退避重试、重复调用和乒乓循环检测
- Tool Registry、JSON Schema、读写锁、结果截断
- MCP Client、延迟工具发现和工具 Token 估算
- RAG、SQLite-Vec、混合检索和企业知识库
- Session、长期记忆、Microcompact、摘要与 TTL 修剪
- Usage 归一化、缓存成本和上下文矩阵
- RBAC、Pre/Post Hook、Bash 风险分类和审计日志

## 项目结构

```text
src/
├─ customer-service/  客户、订单、退款、工单领域模型与工具
├─ agent/             Agent Loop、重试和循环检测
├─ commands/          客服与管理命令
├─ context/           客服 Prompt、压缩和上下文防御
├─ rag/               文档分块、Embedding 与向量检索
├─ security/          RBAC、Hook Pipeline、命令风险分类
├─ tools/             Tool Registry、本地工具与 MCP
├─ index.ts           应用装配和客服交互入口
└─ usage-tracker.ts   Token、成本和上下文可视化
```

## 质量检查

```bash
pnpm typecheck
pnpm test
pnpm build
pnpm check
```

测试覆盖客户数据隔离、退款规则、明确确认、工单流转、角色权限、Hook、危险命令和成本追踪。GitHub Actions 会在 push 和 pull request 时自动执行类型检查、测试和构建。

## 面试介绍

> Super Support 是我基于 TypeScript 从零实现的企业级智能客服 Agent。它将大模型的自然语言能力与确定性的订单、退款和工单流程结合，通过服务端身份隔离、规则校验、人工确认和最小权限工具暴露，解决客服 Agent 容易编造事实、越权访问和误操作的问题。底层还实现了 Agent Loop、RAG、MCP、上下文治理、成本追踪与安全 Hook。

## Roadmap

- [ ] 客服 Web 工作台和对话时间线
- [ ] 人工坐席接管与审批界面
- [ ] OpenTelemetry Trace 和客服质量指标
- [ ] Docker 部署与健康检查
- [ ] FAQ 命中率、转人工率和退款准确率 Eval

## License

[MIT](./LICENSE)

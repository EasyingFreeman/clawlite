---
title: ADR-004 - 有界且脱敏的工具结果
tags:
  - AI工具/AgentHarness
  - ADR
created: 2026-08-19
status: accepted
---

# ADR-004 - 有界且脱敏的工具结果

## Status

Accepted

## Context

Tool Gateway 已经要求工具声明 `maxResultBytes`，但此前没有执行这个限制。工具返回值会原样进入 `tool.completed` 事件和模型 observation，因此一个过大的结果可能挤占上下文窗口，敏感字段也可能被写进轨迹。

结果边界需要同时约束两个消费者：事件日志与模型。只在模型输入前处理不够，因为原始值仍会留在事件中；只在事件落盘前处理也不够，因为 Runtime 可能继续把原始值交给模型。

## Decision

成功的工具结果统一使用 `ToolResult`：

```ts
type ToolResult<T> =
  | { kind: "inline"; value: T }
  | { kind: "artifact"; reference: ArtifactReference };
```

Gateway 按固定顺序处理返回值：

1. 验证结果可以表示为 JSON。
2. 调用显式注入的 `ResultRedactor`。
3. 把脱敏结果转成 canonical JSON，并按 UTF-8 计算字节数。
4. 未超过 `maxResultBytes` 时返回 inline envelope。
5. 超限时把 canonical JSON 写入显式注入的 `ArtifactStore`，只返回 `ArtifactReference`。

Runtime 只接收 `ToolResult`，同一 envelope 同时写入 `tool.completed` 并传给模型。原始工具返回值不会绕过 Gateway 进入这两个通道。

当前适配器是 `InMemoryArtifactStore` 与 `JsonResultRedactor`。Artifact id 和 SHA-256 摘要由脱敏后的 canonical JSON 生成。内存适配器用于验证契约，不提供跨进程持久化。

## Alternatives

| 方案 | 优点 | 缺点 | 拒绝原因 |
|---|---|---|---|
| 直接截断字符串 | 实现很短 | 可能生成无效 JSON，也丢失完整产物 | 无法安全回放或按需读取 |
| 只在模型输入前脱敏 | 模型看不到已识别的凭证 | 原始数据仍会进入事件日志 | 审计轨迹仍有泄露风险 |
| Gateway 统一处理结果 | 事件与模型使用同一契约 | 增加 ArtifactStore 和 Redactor ports | 采用 |

## Consequences

### Positive

- 事件和模型 observation 不再接收无限大的原始结果。
- 脱敏先于大小判断，也先于事件与模型消费。
- Artifact 引用携带 media type、字节数和 SHA-256 摘要。
- 存储与脱敏实现可以替换，不需要改动 Runtime。

### Negative

- 模型若要读取大型结果，需要未来提供受策略约束的 artifact 读取工具。
- 当前敏感字段规则只能覆盖已知键名和部分 credential 形状。
- 内存 ArtifactStore 在进程退出后会丢失内容。
- 相同内容使用相同 artifact id，不适合作为访问控制凭证。

### Risks and mitigations

- 风险：把基础 redactor 当作完整的防泄露系统。缓解：README 明确说明它不替代 policy、sandbox、鉴权或专业 secret scanner。
- 风险：artifact 引用存在，但内容不可恢复。缓解：当前只把内存实现用于确定性测试，持久化适配器随 Durable RunStore 一起设计。
- 风险：ArtifactStore 写入失败后误报成功。缓解：Gateway 把写入异常归一为 `internal` outcome，Runtime 记录 `tool_failed`。

## Validation

- 小结果以 inline envelope 进入事件。
- 敏感键在大小计算前替换为 `[REDACTED]`。
- 超限结果只以 artifact reference 进入事件，原始 payload 不出现于轨迹。
- ArtifactStore 保存的是脱敏后的 canonical JSON。
- ArtifactStore 写入异常返回结构化 internal outcome。
- 完整测试为 20/20，trace doctor 返回 `ok: true`。

## References

- `docs/adr/0003-versioned-tool-gateway-contracts.md`
- `04 工具编排与协议层`
- GitHub Issue #2

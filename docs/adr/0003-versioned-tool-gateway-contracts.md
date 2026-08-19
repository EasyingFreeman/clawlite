---
title: ADR-003 - 版本化 Tool Gateway 与结构化 Outcome
tags:
  - AI工具/AgentHarness
  - ADR
created: 2026-08-19
status: accepted
---

# ADR-003 - 版本化 Tool Gateway 与结构化 Outcome

## Status

Accepted

## Context

M0 的 Tool Registry 把名称、版本、副作用、校验和执行函数放在同一对象上，并通过抛异常表达所有失败。这不足以支持精确版本解析、审计、超时、取消、重试判断和跨后端适配。

## Decision

工具被拆成三个边界：

1. `ToolManifest`：声明版本、风险、副作用、幂等、能力、deadline、结果上限、取消与 replay；
2. `ToolImplementation`：保存输入校验与执行函数；
3. `ToolGateway`：负责 resolve、prepare、canonical fingerprint、deadline、取消和 `ToolOutcome` 规范化。

模型可请求明确版本；未指定版本时，只有注册表中恰好存在一个版本才允许自动选择。fingerprint 使用：

```text
SHA256("tool-call:v1" + tool_id + version + canonical_json(args))
```

工具执行失败后统一返回 `ToolOutcome`。`retryable` 表示故障是否可能消失，`safeToRetry` 表示重复执行是否安全。当前只有 `intrinsic` 工具可以标记 `safeToRetry: true`。`keyed` 工具要等幂等键生成并持久化后，才能升级这个判断。

## Alternatives

| 方案 | 优点 | 缺点 | 拒绝原因 |
|---|---|---|---|
| 继续用异常 | 代码短 | 失败语义依赖异常类型和字符串 | 无法稳定回放与治理 |
| Registry 直接执行 | 对象更少 | 版本发现、准备与执行职责混合 | 难以插入 policy/sandbox |
| Manifest + Implementation + Gateway | 契约清晰、可插拔 | 类型与测试数量增加 | 采用 |

## Consequences

### Positive

- 相同语义参数得到相同 fingerprint。
- unknown version、重复注册、timeout、cancelled 与 internal 有稳定语义。
- Runtime 只消费结构化 outcome，不猜测工具异常。
- 后续 policy、approval、sandbox 可插入 prepare 与 execute 之间。

### Negative

- 工具定义比 M0 更冗长。
- 结果边界增加了额外类型与依赖，具体设计记录在 ADR-004。
- timeout 能停止 Harness 等待并传递取消信号，但不保证不合作的外部系统已经停止副作用。

### Risks and mitigations

- 风险：把 timeout 当作“工具肯定没执行”。缓解：通过幂等分类决定 `safeToRetry`，无幂等保证时默认 false。
- 风险：fingerprint 被误当作机密保护。缓解：当前仅处理无机密测试参数；未来敏感字段必须改为带密钥的 HMAC 或独立引用。

## Validation

- exact、unknown 与 ambiguous version 场景。
- canonical argument ordering。
- duplicate registration。
- timeout、parent cancellation、thrown error 与 malformed result。
- 原有 happy path、预算、Store 和 trace 不变量不回退。

## References

- `04 工具编排与协议层`
- `12 Capstone：构建 ClawLite#Tool executor`
- GitHub Issue #2
- `docs/adr/0004-bounded-redacted-tool-results.md`

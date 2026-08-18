---
title: ADR-001 - M0 采用确定性 Fake Model
tags:
  - AI工具/AgentHarness
  - ADR
created: 2026-08-18
status: accepted
---

# ADR-001 - M0 采用确定性 Fake Model

## Status

Accepted

## Context

第一阶段要验证 Harness 的循环、预算、取消、事件和工具调用不变量。接入真实模型会同时引入网络、凭证、模型漂移和非确定性，无法判断失败来自运行时还是模型。

## Decision

M0 仅使用按脚本推进的 Fake Model，以及无外部副作用的 `add`、`multiply` 工具。每次运行使用 Fake Clock，事件序列由确定性断言验收。

## Alternatives

| 方案 | 优点 | 缺点 | 拒绝原因 |
|---|---|---|---|
| 直接接云模型 | 演示更像真实产品 | 依赖网络、凭证与随机输出 | 无法稳定验证运行时不变量 |
| 先做 UI | 可视化反馈快 | 核心状态机仍未被证明 | 不解决 M0 风险 |
| Fake Model | 离线、稳定、可故障注入 | 暂不展示模型能力 | 采用 |

## Consequences

### Positive

- 测试不需要网络或生产凭证。
- 重复 callId、预算耗尽和取消可以稳定复现。
- 未来接入模型时有清晰的 `ModelAdapter` 边界。

### Negative

- M0 不验证真实模型的工具选择质量与流式行为。
- Fake Model 不能替代后续集成测试。

### Risks and mitigations

- 风险：实现过度迎合脚本。缓解：保留通用 `ModelDecision`、`Tool` 和 `RunBudget` 契约，并加入反向测试。

## Validation

- 测试：happy path、maxSteps、abort、重复 callId、工具异常。
- 指标：每次场景输出 steps、modelCalls、toolCalls。
- 回滚方法：删除 M0 包；当前无数据库或外部副作用。

## References

- `03 Harness Runtime MVP：最小可运行内核`
- `13 实验记录与 ADR 模板`

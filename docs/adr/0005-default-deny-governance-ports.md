---
title: ADR-005 - 默认拒绝的执行治理端口
tags:
  - AI工具/AgentHarness
  - ADR
created: 2026-08-19
status: accepted
---

# ADR-005 - 默认拒绝的执行治理端口

## Status

Accepted

## Context

Tool Gateway 已能解析版本、校验参数、处理超时并约束结果，但通过 `prepare` 的工具会直接调用实现代码。这样无法在执行前插入策略判断、人工审批或隔离环境，也容易让测试用的进程内执行被误当作生产默认值。

治理失败属于预执行拒绝。若 `tool.started` 在策略判断之前出现，轨迹就无法区分“工具已经开始”和“工具从未获准执行”。

## Decision

Gateway 增加三个必需端口：

1. `ToolPolicyPort` 返回 `allow`、`deny` 或 `require_approval`。
2. `ApprovalPort` 在策略要求时返回带非空 approval id 的 `approved`，或返回 `denied`。
3. `SandboxPort` 返回 `ready` session 或 `denied`。只有 `SandboxSession` 可以调用工具实现。

执行顺序固定为：

```text
prepare -> policy -> optional approval -> sandbox prepare
        -> tool.started -> sandbox session execute
```

`ToolGatewayDependencies` 要求显式提供三个端口，不设置自动放行的默认实现。仓库提供 `DenyAllPolicy`、`DenyAllApproval` 和 `DenyAllSandbox`。端口抛异常、返回未知 decision、给出空 approval id 或无效 sandbox session 时，Gateway 都会失败关闭。

治理拒绝使用 `policy_denied`、`approval_denied` 或 `sandbox_denied`，并写入 `tool.rejected`。在版本和参数已解析的情况下，拒绝事件会保留 fingerprint。获批调用则在 `tool.started` 中记录 approval id。

算术场景使用明确工具版本 allowlist 和进程内测试 session。该夹具只服务确定性测试，不是安全隔离实现。

## Alternatives

| 方案 | 优点 | 缺点 | 拒绝原因 |
|---|---|---|---|
| Gateway 内置自动放行 | 旧代码改动少 | 忘记配置时直接执行工具 | 违反默认拒绝原则 |
| Policy 只返回 boolean | 接口简单 | 无法表达审批路径与原因 | 后续会再次改协议 |
| 先发出 `tool.started` 再治理 | Runtime 改动小 | 拒绝看起来像执行失败 | 轨迹语义不准确 |
| 三个显式端口加预执行授权 | 边界清楚，可分别替换 | 类型和故障测试增加 | 采用 |

## Consequences

### Positive

- 工具实现无法绕过 Gateway 中的治理顺序。
- 未配置生产策略或沙盒时可以使用 deny-all 适配器安全失败。
- 审批只在 policy 明确要求时发生。
- 治理拒绝不计入已开始的工具调用。
- 测试可以独立注入 policy、approval 与 sandbox 故障。

### Negative

- Gateway 增加独立的 `authorize` 阶段。
- 当前 approval 只返回一次性决定，不支持等待、恢复或过期。
- 当前没有生产 policy engine 或 sandbox executor。
- 进程内测试 session 不提供任何操作系统隔离。

### Risks and mitigations

- 风险：测试夹具被当成生产 sandbox。缓解：夹具放在 `scenarios`，README 明确说明它不是安全边界。
- 风险：第三方端口在运行时返回不符合 TypeScript 类型的值。缓解：Gateway 对 decision 和 session 做结构检查，未知值一律拒绝。
- 风险：审批成功但轨迹无法追溯。缓解：批准必须带非空 approval id，并写入 `tool.started`。

## Validation

- 三个 deny-all 适配器阻止工具执行，toolCalls 保持为 0。
- approval 被拒绝时不调用 SandboxPort。
- policy 要求审批时，只有 approval 与 sandbox 都通过才执行。
- SandboxPort 拒绝后不发出 `tool.started`。
- 畸形 policy decision 按 `policy_denied` 处理。
- 完整测试为 26/26，trace doctor 返回 `ok: true`。

## References

- `docs/adr/0003-versioned-tool-gateway-contracts.md`
- `docs/adr/0004-bounded-redacted-tool-results.md`
- `04 工具编排与协议层`
- `05 安全沙盒与权限系统`
- GitHub Issue #2

---
title: ADR-002 - Store 拥有事件排序与终态保护
tags:
  - AI工具/AgentHarness
  - ADR
created: 2026-08-18
status: accepted
---

# ADR-002 - Store 拥有事件排序与终态保护

## Status

Accepted

## Context

M0 的 Runtime 直接在局部数组里分配事件序号。这样虽然可以测试循环，却无法保证未来更换 SQLite、恢复 run 或引入并发写入时仍遵守相同不变量。

## Decision

引入最小 `RunStore` port：

```ts
interface RunStore {
  append(runId: string, event: HarnessEventInput): Promise<HarnessEvent>;
  read(runId: string): Promise<readonly HarnessEvent[]>;
  saveCheckpoint(runId: string, state: RunCheckpointState): Promise<RunCheckpoint>;
  load(runId: string): Promise<LoadedRun | undefined>;
}
```

事件的 `sequence`、`ts` 和终态后禁止追加由 Store 实现负责。M0 使用 `InMemoryRunStore`；Runtime 只提交无元数据的事件提案。

## Alternatives

| 方案 | 优点 | 缺点 | 拒绝原因 |
|---|---|---|---|
| Runtime 继续管理数组 | 实现最少 | 持久化后会重复实现不变量 | 无法形成稳定 Store 边界 |
| 立即接 SQLite | 可开始恢复实验 | 同时引入 Schema、迁移和并发问题 | 超出当前最小切片 |
| 先定义 port + 内存实现 | 可测试边界，替换成本低 | 暂不支持恢复与跨进程 | 采用 |

## Consequences

### Positive

- Runtime 不再决定事件序号与时间戳。
- 终态保护可在未来所有 Store 后端复用同一测试。
- SQLite 可以作为适配器加入，而不改变 Agent Loop 的调用方式。

### Negative

- 所有事件写入变为异步。
- 当前 port 已有 checkpoint state，但还没有 lease、fence 或持久化适配器。

### Risks and mitigations

- 风险：内存 Store 让人误以为已经支持恢复。缓解：README 与 GitHub Issue 明确列出未实现能力。

## Validation

- Store 自动分配连续 sequence。
- `run.completed` 后追加事件会返回 `store_invariant_violation`。
- happy path 与所有故障场景继续通过 `trace doctor`。

## References

- `03 Harness Runtime MVP：最小可运行内核`
- `12 Capstone：构建 ClawLite#Store`
- `docs/adr/0006-checkpoint-state-and-load.md`

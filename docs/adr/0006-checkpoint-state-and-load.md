---
title: ADR-006 - Checkpoint State 与 Load Snapshot
tags:
  - AI工具/AgentHarness
  - ADR
created: 2026-08-20
status: accepted
---

# ADR-006 - Checkpoint State 与 Load Snapshot

## Status

Accepted

## Context

此前的 `checkpoint.saved` 只是一个事件标记。它记录已提交到哪个 sequence，却没有保存模型 observation、已完成的 call ID 或预算指标。进程即使读回事件，也无法直接取得下一次循环所需的最小状态。

同时，Runtime 自己计算 `committedSequence` 并发出 checkpoint 事件。这样会把安全恢复点的判断分散到 Runtime 和 Store 两处，未来的持久化适配器很难保证状态与事件一致提交。

## Decision

RunStore 增加两个方法：

```ts
interface RunStore {
  saveCheckpoint(
    runId: string,
    state: RunCheckpointState,
  ): Promise<RunCheckpoint>;
  load(runId: string): Promise<LoadedRun | undefined>;
}
```

Checkpoint state 使用版本化结构：

```ts
interface RunCheckpointState {
  schemaVersion: 1;
  observations: readonly ToolObservation[];
  completedCallIds: readonly string[];
  metrics: RunMetrics;
}

interface RunCheckpoint extends RunCheckpointState {
  committedSequence: number;
}
```

Store 只接受紧跟 `tool.completed` 的 checkpoint。保存时检查以下不变量：

- metrics 是非负整数，且 toolCalls 与 completedCallIds 数量一致。
- completedCallIds 唯一，并与 observations 顺序一致。
- 每个 observation 的 call ID、工具、版本、fingerprint 和 result 都与对应的 `tool.completed` 相同。
- `committedSequence` 由 Store 按当前事件长度分配。

验证通过后，InMemoryRunStore 在同一同步操作中写入 checkpoint state 和 `checkpoint.saved` 事件。`append` 会拒绝外部直接提交 checkpoint 事件。Runtime 不再读取事件数量，也不再直接构造 checkpoint 事件。

`load(runId)` 返回完整事件流与最新 checkpoint。所有写入值、读取结果和 load snapshot 都经过 `structuredClone`，调用者不能通过返回对象修改 Store 内部状态。未知 run 返回 `undefined`。

## Alternatives

| 方案 | 优点 | 缺点 | 拒绝原因 |
|---|---|---|---|
| 恢复时只重放全部事件 | 不增加 checkpoint schema | 每次恢复都要重新派生状态，规则容易漂移 | 当前先保存明确状态 |
| Runtime 保存任意 JSON | 接口灵活 | Store 无法验证安全点和状态一致性 | 不利于持久化迁移 |
| Store 保存版本化 checkpoint | 状态和事件边界统一 | 增加 schema 与验证代码 | 采用 |

## Consequences

### Positive

- `load(runId)` 能直接取得恢复循环所需的最小状态。
- Store 负责 committed sequence 和 checkpoint 事件。
- 最新工具结果与 checkpoint observation 的一致性可测试。
- Snapshot 隔离避免调用方篡改内存历史。
- `schemaVersion` 为后续迁移留下明确入口。

### Negative

- Checkpoint 会复制 observations，内存占用随结果数量增加。
- 当前只保留最新 checkpoint state，事件中仍保留所有 checkpoint 标记。
- `structuredClone` 只适合当前 JSON 型事件与状态。
- Runtime 尚未使用 checkpoint 恢复执行。

### Risks and mitigations

- 风险：调用 `load` 后误以为已经支持崩溃恢复。缓解：README 明确区分 load 与 resume，Issue 保留恢复场景待办。
- 风险：checkpoint 与工具结果不一致。缓解：Store 在提交前核对最新 observation 和 `tool.completed`。
- 风险：未来持久化时状态和事件部分写入。缓解：当前 API 把两者归入一次 `saveCheckpoint`，SQLite 适配器必须使用事务实现。

## Validation

- happy path 的最新 checkpoint 提交 sequence 8，包含两个 observations 和 call IDs。
- `load` 返回完整 11-event trace 与最新 checkpoint。
- 修改 load 返回值不会改变 Store 中的事件或 checkpoint。
- 未知 run 返回 `undefined`。
- 非工具完成边界和结果不匹配的 checkpoint 被拒绝。
- trace doctor 拒绝 committed sequence 错误的 checkpoint 事件。
- 完整测试为 33/33，trace doctor 返回 `ok: true`。

## References

- `docs/adr/0002-store-owned-event-ordering.md`
- `03 Harness Runtime MVP：最小可运行内核`
- `07 超长任务的耐久执行与会话续接`
- GitHub Issue #2

# 历史查询

历史由 Git 保存。主线整理前快照为 `b343368`，Web 为 `b301ec7`。包含原有未提交的文档修订。按需读取当时的约束、发布记录和实验：

```sh
git show b343368:docs/status.md
git ls-tree -r --name-only b343368 docs/archive docs/plans
git show b343368:docs/plans/backend-consolidation-v3.md
git show b343368:docs/plans/r-source-and-show.md
git show b343368:docs/plans/rfrontend.md
git show b301ec7:apps/web/MAP.md
```

当前工作见[索引](../README.md)。

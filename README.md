# Openfield Web

本分支交付阅读、探索、报告、监测与公开页面。后端、运行手册与产品计划由 `main` 维护。

```sh
git worktree list
git show main:docs/README.md
cd apps/web
npm ci
npm run dev
```

- [页面与数据入口](apps/web/MAP.md)
- [视觉与交互](apps/web/DESIGN.md)
- [产品定义入口](PRODUCT.md)

在 `apps/web` 运行 `npm run check` 检查类型、未用引用、单测、构建与包体。历史交接可查 `git show b301ec7:apps/web/MAP.md`。

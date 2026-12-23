/**
 * 提示词库（配方）域的对外入口 —— 客户端能用的。域外只从这里或 `./server` 引，
 * ⛔ 直引域内文件（见 docs/design/features-migration.md）。
 */
export { type PromptTemplateListItem } from './components/PromptLibraryDesk'
export { PromptLibraryShell } from './components/PromptLibraryShell'
export {
  PromptTemplateCreatePanel,
  type PromptTemplateCreateInitialValues,
} from './components/PromptTemplateCreatePanel'
export {
  __resetRecipesCacheForTests,
  prefetchRecipes,
  refreshRecipes,
  useRecipes,
} from './hooks/use-recipes'
export { usePromptTemplateUse } from './hooks/use-prompt-template-use'

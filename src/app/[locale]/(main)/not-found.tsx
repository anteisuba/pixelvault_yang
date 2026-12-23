import { NotFoundState } from '@/components/business/NotFoundState'

/** 应用里找不到的东西（作品、素材、主页、设置的分区）：导航留着，只换主区。 */
export default function MainNotFound() {
  return <NotFoundState />
}

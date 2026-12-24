import type { ClipboardEvent, DragEvent, HTMLAttributes } from 'react'

import { STUDIO_GENERATION_DRAG_MIME } from '@/constants/studio'
import type { useImageUpload } from '@/hooks/use-image-upload'
import { getImageFileFromDataTransfer } from '@/lib/image-input'

type CardImageUpload = Pick<
  ReturnType<typeof useImageUpload>,
  | 'handleDragEnter'
  | 'handleDragOver'
  | 'handleDragLeave'
  | 'handleDrop'
  | 'handleFileChange'
>

type CardImageDropProps = Pick<
  HTMLAttributes<HTMLDivElement>,
  'onDragEnter' | 'onDragOver' | 'onDragLeave' | 'onDrop' | 'onPaste'
>

const carriesImage = (event: DragEvent<Element>) =>
  event.dataTransfer.types.includes('Files') ||
  event.dataTransfer.types.includes(STUDIO_GENERATION_DRAG_MIME)

/**
 * 整张输入卡都是参考图的落点：拖进来、在卡里任何一处粘贴都算挂一张（标签台与 LoRA 台同一份）。
 *
 * ⚠ 卡里弹出来的挑图层挂在 `body` 上，但 React 事件照样沿组件树冒到这张卡 —— 它自己已经收下
 *   那张图了，⛔ 再收一遍就挂了两张。只认真正落在卡里的那一下。
 * ⚠ 拖的是文字就不拦：在提示词里拖动选中的几个词照旧由浏览器管。
 */
export function cardImageDropProps(
  imageUpload: CardImageUpload,
  enabled: boolean,
): CardImageDropProps {
  if (!enabled) return {}
  const onCard =
    (handle: (event: DragEvent<HTMLDivElement>) => void) =>
    (event: DragEvent<HTMLDivElement>) => {
      if (!event.currentTarget.contains(event.target as Node)) return
      if (carriesImage(event)) handle(event)
    }
  return {
    onDragEnter: onCard(imageUpload.handleDragEnter),
    onDragOver: onCard(imageUpload.handleDragOver),
    onDragLeave: onCard(imageUpload.handleDragLeave),
    onDrop: onCard((event) => void imageUpload.handleDrop(event)),
    onPaste: (event: ClipboardEvent<HTMLDivElement>) => {
      if (!event.currentTarget.contains(event.target as Node)) return
      const file = getImageFileFromDataTransfer(event.clipboardData)
      if (!file) return
      event.preventDefault()
      void imageUpload.handleFileChange(file)
    },
  }
}

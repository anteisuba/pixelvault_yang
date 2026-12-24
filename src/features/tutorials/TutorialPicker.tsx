import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'

/** Radix 的选项值不许是空串：「全部」那一项用它垫着，进出都换成 ''。 */
const ALL = 'all'

/** 教程页的下拉（练习的模型、案例的模型 / 主题 / 类型共用）：灰底药丸，值 `''` = 全部。 */
export function TutorialPicker({
  label,
  value,
  options,
  onChange,
}: {
  label: string
  value: string
  options: readonly { value: string; label: string }[]
  onChange(value: string): void
}) {
  return (
    <Select
      value={value || ALL}
      onValueChange={(next) => onChange(next === ALL ? '' : next)}
    >
      <SelectTrigger aria-label={label} className="max-w-full min-w-0">
        <SelectValue />
      </SelectTrigger>
      <SelectContent position="popper" align="start">
        {options.map((option) => (
          <SelectItem key={option.value || ALL} value={option.value || ALL}>
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

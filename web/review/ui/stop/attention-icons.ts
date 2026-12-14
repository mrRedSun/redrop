import { AccessibilityIcon, FileCheckIcon, ScaleIcon, ShieldAlertIcon, SparklesIcon, type LucideIcon } from 'lucide-react'
import type { AttentionKind } from '../../contract/guide.ts'

export const ATTENTION_ICONS: Readonly<Record<AttentionKind, LucideIcon>> = {
  tradeoff: ScaleIcon,
  contract: FileCheckIcon,
  product: SparklesIcon,
  risk: ShieldAlertIcon,
  accessibility: AccessibilityIcon,
}

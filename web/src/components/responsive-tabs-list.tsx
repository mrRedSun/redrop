import { useId } from 'react'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { TabsList, TabsTrigger } from '@/components/ui/tabs'

type Tab = { readonly value: string; readonly label: string }

type Props = {
  tabs: ReadonlyArray<Tab>
  value: string
  onValueChange: (value: string) => void
  /** Names the select that stands in for the tabs on narrow pages. */
  label: string
}

/**
 * Tabs that become a select when the page is too narrow for the strip, as in
 * shadcn's dashboard-01. Render inside a Tabs controlled by the same value.
 */
export function ResponsiveTabsList({ tabs, value, onValueChange, label }: Props) {
  const id = useId()
  return (
    <>
      <Label htmlFor={id} className="sr-only">{label}</Label>
      <Select value={value} onValueChange={onValueChange}>
        <SelectTrigger id={id} size="sm" className="@3xl/main:hidden">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {tabs.map((tab) => <SelectItem key={tab.value} value={tab.value}>{tab.label}</SelectItem>)}
        </SelectContent>
      </Select>
      <TabsList className="hidden @3xl/main:inline-flex">
        {tabs.map((tab) => <TabsTrigger key={tab.value} value={tab.value}>{tab.label}</TabsTrigger>)}
      </TabsList>
    </>
  )
}

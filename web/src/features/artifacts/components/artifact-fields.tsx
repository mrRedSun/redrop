import type { ReactNode } from 'react'
import type { Control, FieldPath, FieldValues } from 'react-hook-form'
import { PasswordInput } from '@/components/password-input'
import { FieldContent } from '@/components/ui/field'
import { FormControl, FormDescription, FormField, FormItem, FormLabel, FormMessage } from '@/components/ui/form'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'

/** Artifact form fields shared by the settings form and the publish forms. Each binds one field by name. */

interface FieldProps<T extends FieldValues, Out> {
  readonly control: Control<T, unknown, Out>
  readonly name: FieldPath<T>
  readonly description?: ReactNode
}

export function TitleField<T extends FieldValues, Out>({ control, name, description, placeholder }: FieldProps<T, Out> & { placeholder?: string }) {
  return (
    <FormField control={control} name={name} render={({ field }) => (
      <FormItem>
        <FormLabel>Title</FormLabel>
        <FormControl><Input {...field} placeholder={placeholder} /></FormControl>
        {description && <FormDescription>{description}</FormDescription>}
        <FormMessage />
      </FormItem>
    )} />
  )
}

/** A labelled select over fixed choices (expiry, password action). */
export function ChoiceField<T extends FieldValues, Out>({ control, name, description, label, choices }: FieldProps<T, Out> & { label: string; choices: Record<string, string> }) {
  return (
    <FormField control={control} name={name} render={({ field }) => (
      <FormItem>
        <FormLabel>{label}</FormLabel>
        <Select value={field.value} onValueChange={field.onChange}>
          <FormControl><SelectTrigger className="w-full"><SelectValue /></SelectTrigger></FormControl>
          <SelectContent>
            {Object.entries(choices).map(([v, text]) => <SelectItem key={v} value={v}>{text}</SelectItem>)}
          </SelectContent>
        </Select>
        {description && <FormDescription>{description}</FormDescription>}
        <FormMessage />
      </FormItem>
    )} />
  )
}

export function PasswordField<T extends FieldValues, Out>({ control, name, description, label, onGenerate }: FieldProps<T, Out> & { label: string; onGenerate: (password: string) => void }) {
  return (
    <FormField control={control} name={name} render={({ field }) => (
      <FormItem>
        <FormLabel>{label}</FormLabel>
        <FormControl><PasswordInput autoComplete="new-password" onGenerate={onGenerate} {...field} /></FormControl>
        {description && <FormDescription>{description}</FormDescription>}
        <FormMessage />
      </FormItem>
    )} />
  )
}

export function ViewLimitField<T extends FieldValues, Out>({ control, name, description }: FieldProps<T, Out>) {
  return (
    <FormField control={control} name={name} render={({ field }) => (
      <FormItem>
        <FormLabel>View limit</FormLabel>
        <FormControl><Input inputMode="numeric" {...field} /></FormControl>
        {description && <FormDescription>{description}</FormDescription>}
        <FormMessage />
      </FormItem>
    )} />
  )
}

/** A switch with its label and description beside it, one row of a settings list. */
export function SwitchField<T extends FieldValues, Out>({ control, name, description, label, disabled }: FieldProps<T, Out> & { label: string; disabled?: boolean }) {
  return (
    <FormField control={control} name={name} render={({ field }) => (
      <FormItem className="flex items-start justify-between gap-4">
        <FieldContent>
          <FormLabel>{label}</FormLabel>
          {description && <FormDescription>{description}</FormDescription>}
        </FieldContent>
        <FormControl><Switch checked={field.value} disabled={disabled} onCheckedChange={field.onChange} /></FormControl>
      </FormItem>
    )} />
  )
}

export function NoteField<T extends FieldValues, Out>({ control, name }: FieldProps<T, Out>) {
  return (
    <FormField control={control} name={name} render={({ field }) => (
      <FormItem>
        <FormLabel>Change note <span className="text-muted-foreground font-normal">(optional)</span></FormLabel>
        <FormControl><Textarea rows={2} {...field} /></FormControl>
        <FormDescription>Stored with this version. Viewers see it in the info panel's version list.</FormDescription>
        <FormMessage />
      </FormItem>
    )} />
  )
}

/** Select value standing for "no start page"; no bundle path can be "/". */
const LISTING = '/'

/** Start page of a folder without index.html: one of its HTML files, or a file listing (what the CLI does without --entry). */
export function EntryField<T extends FieldValues, Out>({ control, name, pages }: FieldProps<T, Out> & { pages: ReadonlyArray<string> }) {
  return (
    <FormField control={control} name={name} render={({ field }) => (
      <FormItem>
        <FormLabel>Start page</FormLabel>
        <Select value={field.value || LISTING} onValueChange={(v) => field.onChange(v === LISTING ? '' : v)}>
          <FormControl><SelectTrigger className="w-full"><SelectValue /></SelectTrigger></FormControl>
          <SelectContent>
            <SelectItem value={LISTING}>None: show a list of the files</SelectItem>
            {pages.map((p) => <SelectItem key={p} value={p}>{p}</SelectItem>)}
          </SelectContent>
        </Select>
        <FormDescription>There is no index.html at the top of the folder. Pick the page the link opens, or show a file listing.</FormDescription>
        <FormMessage />
      </FormItem>
    )} />
  )
}

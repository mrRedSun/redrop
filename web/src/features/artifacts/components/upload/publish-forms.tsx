import type { ReactNode } from 'react'
import { useForm } from 'react-hook-form'
import { Button } from '@/components/ui/button'
import { Form } from '@/components/ui/form'
import { schemaResolver } from '@/lib/forms'
import { PublishForm, VersionForm, newTtlLabels, publishDefaults, versionDefaults, type PublishValues, type VersionValues } from '../../schemas'
import type { Plan } from '../../upload/selection'
import { ChoiceField, EntryField, NoteField, PasswordField, TitleField, ViewLimitField } from '../artifact-fields'

interface Props<V> {
  readonly plan: Plan
  readonly running: boolean
  readonly onSubmit: (values: V) => void
  readonly onDiscard: () => void
  /** Shown in place of the buttons while publishing. */
  readonly progress: ReactNode
}

/** A folder without index.html but with pages: the owner picks the start page (or none). */
const pagesToChoose = (plan: Plan) => (plan.kind === 'bundle' && !plan.hasIndex ? plan.pages : [])

function Actions({ running, progress, submit, onDiscard }: { running: boolean; progress: ReactNode; submit: string; onDiscard: () => void }) {
  if (running) return progress
  return (
    <div className="flex flex-wrap gap-2">
      <Button type="submit">{submit}</Button>
      <Button type="button" variant="ghost" onClick={onDiscard}>Choose something else</Button>
    </div>
  )
}

/**
 * The `redrop share` options that make sense on the web. Values stay in the
 * form while it publishes, so a failed attempt can be retried as is.
 */
export function NewArtifactForm({ plan, running, onSubmit, onDiscard, progress }: Props<PublishValues>) {
  const form = useForm({ resolver: schemaResolver(PublishForm), defaultValues: publishDefaults })
  const pages = pagesToChoose(plan)
  return (
    <Form {...form}>
      <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-6">
        <fieldset disabled={running} className="grid items-start gap-6 sm:grid-cols-2">
          <div className="sm:col-span-2">
            <TitleField control={form.control} name="title" placeholder={plan.kind === 'file' ? plan.filename : 'The page title, or the name'} />
          </div>
          {pages.length > 0 && <div className="sm:col-span-2"><EntryField control={form.control} name="entry" pages={pages} /></div>}
          <ChoiceField control={form.control} name="ttl" label="Expiry" choices={newTtlLabels} />
          <ViewLimitField control={form.control} name="maxViews" description="0 = unlimited, 1 = one-time link." />
          <div className="sm:col-span-2">
            <PasswordField
              control={form.control}
              name="password"
              label="Password (optional)"
              description="Empty: anyone with the link can open it."
              onGenerate={(pw) => form.setValue('password', pw, { shouldDirty: true })}
            />
          </div>
          <div className="sm:col-span-2"><NoteField control={form.control} name="note" /></div>
        </fieldset>
        <Actions running={running} progress={progress} submit="Publish" onDiscard={onDiscard} />
      </form>
    </Form>
  )
}

/** A new version keeps the link and its settings; `redrop update` takes the same note and start page. */
export function NewVersionForm({ plan, running, onSubmit, onDiscard, progress }: Props<VersionValues>) {
  const form = useForm({ resolver: schemaResolver(VersionForm), defaultValues: versionDefaults })
  const pages = pagesToChoose(plan)
  return (
    <Form {...form}>
      <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-6">
        <fieldset disabled={running} className="space-y-6">
          {pages.length > 0 && <EntryField control={form.control} name="entry" pages={pages} />}
          <NoteField control={form.control} name="note" />
        </fieldset>
        <Actions running={running} progress={progress} submit="Publish new version" onDiscard={onDiscard} />
      </form>
    </Form>
  )
}

import { useForm, useWatch } from 'react-hook-form'
import { FormRootError } from '@/components/form-root-error'
import { Button } from '@/components/ui/button'
import { FieldGroup, FieldLegend, FieldSeparator, FieldSet } from '@/components/ui/field'
import { Form } from '@/components/ui/form'
import { formatDate } from '@/lib/format'
import { schemaResolver, useFormSubmit } from '@/lib/forms'
import * as artifacts from '../atoms'
import { ArtifactSettingsForm, settingsDefaults, settingsTtlLabels, type Artifact } from '../schemas'
import { ChoiceField, PasswordField, SwitchField, TitleField, ViewLimitField } from './artifact-fields'

const passwordLabels = { keep: 'Keep current setting', set: 'Set a new password', remove: 'Remove password' } as const

/**
 * Title, expiry, password, view limit, SPA, and the viewer settings (info button, older
 * versions, feedback, browsing files). No request shape here: the atom
 * maps form values to the PATCH body (toUpdateRequest) and declares the toast
 * and refresh; server failures render on the form.
 */
export function SettingsForm({ artifact, spa }: { artifact: Artifact; spa: boolean }) {
  const form = useForm({ resolver: schemaResolver(ArtifactSettingsForm), defaultValues: settingsDefaults(artifact, spa) })
  const onSubmit = useFormSubmit(form, artifacts.saveSettings(artifact.id), {
    toArg: (values) => ({ values, kind: artifact.kind }),
    onSuccess: (saved, values) => form.reset(settingsDefaults(saved, values.spa)),
  })
  const passwordAction = useWatch({ control: form.control, name: 'passwordAction' })
  const infoButton = useWatch({ control: form.control, name: 'infoButton' })
  const tunnel = artifact.kind === 'tunnel'
  return (
    <Form {...form}>
      <form onSubmit={onSubmit} className="flex max-w-2xl flex-col gap-6">
        <FieldSet>
          <FieldLegend>Link</FieldLegend>
          <FieldGroup>
            <TitleField control={form.control} name="title" />
            <ChoiceField
              control={form.control}
              name="ttl"
              label="Expiry"
              choices={settingsTtlLabels}
              description={`Currently ${artifact.expires_at ? `expires ${formatDate(artifact.expires_at)}` : 'never expires'}.`}
            />
            <ChoiceField
              control={form.control}
              name="passwordAction"
              label="Password"
              choices={Object.fromEntries(Object.entries(passwordLabels).filter(([v]) => v !== 'remove' || artifact.has_password))}
              description={`${artifact.has_password ? 'This link is password protected.' : 'Anyone with the link can open it.'} Changing the password signs out current visitors.`}
            />
            {passwordAction === 'set' && (
              <PasswordField control={form.control} name="password" label="New password" onGenerate={(pw) => form.setValue('password', pw, { shouldDirty: true })} />
            )}
            {!tunnel && (
              <ViewLimitField control={form.control} name="maxViews" description={`0 = unlimited, 1 = one-time link. ${artifact.views} view(s) so far.`} />
            )}
            {!tunnel && (
              <SwitchField control={form.control} name="resetViews" label="Reset view count" description="Start counting from zero again (revives a used-up link)." />
            )}
          </FieldGroup>
        </FieldSet>
        <FieldSeparator />
        <FieldSet>
          <FieldLegend>Viewing</FieldLegend>
          <FieldGroup>
            {artifact.kind === 'bundle' && !artifact.e2e && (
              <SwitchField control={form.control} name="spa" label="Single-page app" description="Serve the entry page for unknown paths without a file extension." />
            )}
            <SwitchField
              control={form.control}
              name="infoButton"
              label="Show info button"
              description={<>
                {tunnel
                  ? 'A small "i" in the corner shows viewers the title, expiry, and that this is a live app. Never who shared it.'
                  : 'A small "i" in the corner shows viewers the title, version, expiry, remaining views, size, and the version list with the change notes of new versions. Never who shared it.'}
                {artifact.kind !== 'file' && ' Pages open in redrop\'s viewer, with the content in a frame; off serves them directly.'}
              </>}
            />
            {!tunnel && (
              <SwitchField
                control={form.control}
                name="oldVersions"
                label="Viewers can open older versions"
                disabled={!infoButton}
                description={infoButton ? 'The info panel links each kept version. Off: viewers see the list only.' : 'Needs the info button.'}
              />
            )}
            <SwitchField
              control={form.control}
              name="feedback"
              label="Viewer feedback"
              disabled={!infoButton}
              description={infoButton
                ? 'The info panel gets a comment form; viewers can quote selected text. Only you read comments (Feedback tab, or redrop feedback). Off keeps existing comments.'
                : 'Needs the info button.'}
            />
            {/* Single files and HTML artifacts always show their files, so the switch has no effect there. */}
            {artifact.kind === 'bundle' && (
              <SwitchField
                control={form.control}
                name="browseFiles"
                label="Allow browsing files"
                description="Viewers of a site (a bundle with a start page) can open Browse files and see every file name and its source, in every version, including files no page links to. Off keeps those unlisted. A bundle without a start page always shows its files."
              />
            )}
          </FieldGroup>
        </FieldSet>
        <FormRootError control={form.control} />
        <div className="flex gap-2">
          <Button type="submit" disabled={form.formState.isSubmitting || !form.formState.isDirty}>Save changes</Button>
          <Button type="button" variant="ghost" disabled={!form.formState.isDirty} onClick={() => form.reset()}>Discard</Button>
        </div>
      </form>
    </Form>
  )
}

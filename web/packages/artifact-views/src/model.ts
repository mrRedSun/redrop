// Pure helpers over the artifact read model, with no Effect Schema or API
// code: the presentational components import these, so the content apex's
// landing page can render them from fixtures (web/marketing). schemas.ts
// re-exports them for the dashboard.

export const ARTIFACT_STATUSES = ['active', 'expired', 'exhausted', 'revoked'] as const
export type ArtifactStatus = (typeof ARTIFACT_STATUSES)[number]
export const ARTIFACT_KINDS = ['html', 'file', 'bundle', 'tunnel', 'review'] as const
export type ArtifactKind = (typeof ARTIFACT_KINDS)[number]

/** The link people open: an end-to-end encrypted artifact's goes through this server's key intake page. */
export const shareLink = (a: { readonly url: string; readonly e2e: boolean; readonly e2e_link?: string }): string =>
  a.e2e && a.e2e_link ? a.e2e_link : a.url

/** A tunnel's connection, for labels: online while its `redrop tunnel` runs. */
export const tunnelState = (a: { readonly online: boolean }): string => (a.online ? 'online' : 'offline')

/** The status as shown to people: an administrator's revocation is named as such. */
export const statusLabel = (a: { readonly status: ArtifactStatus; readonly revoked_by_admin: boolean }): string =>
  a.revoked_by_admin ? 'revoked by an administrator' : a.status

/** Comments grouped by version, newest version first; oldest comment first inside a group. Pure. */
export const groupByVersion = <C extends { readonly version: number; readonly created_at: Date }>(
  comments: ReadonlyArray<C>,
): Array<{ version: number; comments: C[] }> => {
  const groups = new Map<number, C[]>()
  for (const c of comments) {
    const list = groups.get(c.version) ?? []
    list.push(c)
    groups.set(c.version, list)
  }
  return [...groups.entries()]
    .sort(([a], [b]) => b - a)
    .map(([version, list]) => ({ version, comments: list.sort((x, y) => x.created_at.getTime() - y.created_at.getTime()) }))
}

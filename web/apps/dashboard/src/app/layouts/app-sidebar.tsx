import { FileStack, KeyRound, type LucideIcon, Shield, UserRound } from 'lucide-react'
import { Link, NavLink, useMatch } from 'react-router'
import { BrandMark } from '@redrop/ui/components/brand-mark'
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarRail,
  useSidebar,
} from '@redrop/ui/ui/sidebar'
import type { Me } from '@/features/auth/schemas'
import { paths } from '../paths'
import { UserMenu } from './user-menu'

type NavEntry = { to: string; label: string; icon: LucideIcon }

const nav: NavEntry[] = [
  { to: paths.artifacts, label: 'Artifacts', icon: FileStack },
  { to: paths.tokens, label: 'API tokens', icon: KeyRound },
  { to: paths.account, label: 'Account', icon: UserRound },
]
const adminNav: NavEntry = { to: paths.admin, label: 'Admin', icon: Shield }

function NavItem({ to, label, icon: Icon }: NavEntry) {
  const active = useMatch({ path: to, end: false }) !== null
  // On phones the sidebar is a sheet; following a link closes it.
  const { setOpenMobile } = useSidebar()
  return (
    <SidebarMenuItem>
      <SidebarMenuButton asChild isActive={active} tooltip={label}>
        <NavLink to={to} onClick={() => setOpenMobile(false)}>
          <Icon />
          <span>{label}</span>
        </NavLink>
      </SidebarMenuButton>
    </SidebarMenuItem>
  )
}

/** The signed-in navigation: collapses to icons on desktop, a sheet on phones. */
export function AppSidebar({ me }: { me: Me | undefined }) {
  const items = me?.can_admin ? [...nav, adminNav] : nav
  return (
    <Sidebar collapsible="icon">
      <SidebarHeader>
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton asChild size="lg">
              <Link to={paths.artifacts}>
                <span className="flex size-8 shrink-0 items-center justify-center">
                  <BrandMark className="size-8" />
                </span>
                <span className="truncate text-base font-semibold tracking-[-0.01em]">redrop</span>
              </Link>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarHeader>
      <SidebarContent>
        <SidebarGroup>
          <SidebarMenu>
            {items.map((item) => <NavItem key={item.to} {...item} />)}
          </SidebarMenu>
        </SidebarGroup>
      </SidebarContent>
      <SidebarFooter>{me && <UserMenu me={me} />}</SidebarFooter>
      <SidebarRail />
    </Sidebar>
  )
}

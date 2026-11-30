import type { CSSProperties, ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation } from 'react-router-dom';
import { ChevronRight, Layers3, LayoutDashboard, ListChecks, Radio } from 'lucide-react';
import { Separator } from '@/components/ui/separator';
import LanguageSwitcher from '@/components/reusables/LanguageSwitcher';
import NotificationBell from '@/components/notifications/NotificationBell';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarInset,
  SidebarMenu,
  SidebarMenuItem,
  SidebarMenuButton,
  SidebarProvider,
  SidebarTrigger,
} from '@/components/ui/sidebar';

interface AppShellProps {
  title: string;
  children: ReactNode;
}

const NAV_ITEMS = [
  { to: '/', label: 'nav.dashboard', icon: LayoutDashboard },
  { to: '/test-runs', label: 'nav.testRuns', icon: ListChecks },
];

const QUEUE_NAV_ITEMS = [
  { to: '/live', label: 'nav.live', icon: Radio },
  { to: '/queue', label: 'nav.queue', icon: Layers3 },
];

// The app frame: a shadcn Sidebar (brand + navigation menu) + inset content area with a
// topbar breadcrumb. The sidebar is stable navigation, not a live data feed -- the
// filterable run list lives on its own Test Runs page (click a row to open it), separate
// from the Dashboard's minimal summary. "New run" isn't its own nav item either -- it's an
// action on the Test Runs page, since that's already where you'd go to find/create one.
export default function AppShell({ title, children }: AppShellProps) {
  const { t, i18n } = useTranslation();
  // Right-to-left languages (Arabic) dock the sidebar on the right, mirroring the layout.
  const rtl = i18n.dir(i18n.language) === 'rtl';
  const location = useLocation();

  return (
    <SidebarProvider style={{ '--header-height': 'calc(var(--spacing) * 14)' } as CSSProperties}>
      <Sidebar side={rtl ? 'right' : 'left'}>
        <SidebarHeader className="border-b h-(--header-height) justify-center">
          <SidebarMenu>
            <SidebarMenuItem>
              <SidebarMenuButton size="lg" className="data-[slot=sidebar-menu-button]:p-1.5!" render={<Link to="/" />}>
                <div className="min-w-0">
                  <div className="truncate text-sm font-semibold leading-tight">{t('app.name')}</div>
                  <div className="truncate text-xs leading-tight text-muted-foreground">{t('app.tagline')}</div>
                </div>
              </SidebarMenuButton>
            </SidebarMenuItem>
          </SidebarMenu>
        </SidebarHeader>
        <SidebarContent>
          <SidebarGroup>
            <SidebarGroupLabel>{t('nav.menu')}</SidebarGroupLabel>
            <SidebarGroupContent>
              <SidebarMenu>
                {NAV_ITEMS.map((item) => (
                  <SidebarMenuItem key={item.to}>
                    <SidebarMenuButton isActive={location.pathname === item.to} render={<Link to={item.to} />}>
                      <item.icon />
                      <span>{t(item.label)}</span>
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                ))}
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
          <SidebarGroup>
            <SidebarGroupLabel>{t('nav.queueGroup')}</SidebarGroupLabel>
            <SidebarGroupContent>
              <SidebarMenu>
                {QUEUE_NAV_ITEMS.map((item) => (
                  <SidebarMenuItem key={item.to}>
                    <SidebarMenuButton isActive={location.pathname === item.to} render={<Link to={item.to} />}>
                      <item.icon />
                      <span>{t(item.label)}</span>
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                ))}
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        </SidebarContent>
        <SidebarFooter className="border-t text-xs text-muted-foreground">{t('app.footer')}</SidebarFooter>
      </Sidebar>
      <SidebarInset>
        <header className="flex h-(--header-height) shrink-0 items-center gap-2 border-b px-4">
          <Tooltip>
            <TooltipTrigger render={<SidebarTrigger className="-ml-1" />} />
            <TooltipContent>Toggle sidebar</TooltipContent>
          </Tooltip>
          <Separator orientation="vertical" className="h-4" />
          <nav aria-label="Breadcrumb" className="flex items-center gap-2 text-sm text-muted-foreground">
            <span>{t('app.name')}</span>
            <ChevronRight className="size-3.5" />
            <strong className="font-semibold text-foreground" aria-current="page">
              {t(title)}
            </strong>
          </nav>
          <div className="ml-auto flex items-center gap-2">
            <LanguageSwitcher />
            <NotificationBell />
          </div>
        </header>
        <main className="flex min-w-0 flex-1 flex-col gap-5 p-6">{children}</main>
      </SidebarInset>
    </SidebarProvider>
  );
}

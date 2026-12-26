"use client";

import * as React from "react";
import { usePathname, useRouter } from "next/navigation";
import {
  BookOpenCheck,
  FolderKanban,
  GraduationCap,
  History,
  LayoutDashboard,
  Loader2,
  Settings,
  ShieldAlert,
  ShieldCheck,
  User,
  UserCheck,
  Users,
} from "lucide-react";
import { useAuth } from "@/components/providers/auth-provider";
import { HelpSupportButton } from "@/components/shared/help-support-button";
import { NotificationBell } from "@/components/shared/notification-bell";
import {
  PortalShellChrome,
  type PortalNavItem,
} from "@/components/shared/portal-shell-chrome";
import { SetupBanner } from "@/components/shared/setup-banner";
import { ThemeToggle } from "@/components/ui/theme-toggle";

export interface AdminBreadcrumbItem {
  label: string;
  href?: string;
}

const ADMIN_NAV_ITEMS: PortalNavItem[] = [
  { href: "/admin", label: "Dashboard", shortLabel: "Dashboard", icon: LayoutDashboard },
  { href: "/admin/teachers", label: "Teachers", shortLabel: "Teachers", icon: UserCheck },
  { href: "/admin/students", label: "Students", shortLabel: "Students", icon: Users },
  { href: "/admin/classes", label: "Classes", shortLabel: "Classes", icon: GraduationCap },
  { href: "/admin/exams", label: "Exams", shortLabel: "Exams", icon: BookOpenCheck },
  { href: "/admin/violations", label: "Violations", shortLabel: "Violations", icon: ShieldAlert },
  { href: "/admin/records", label: "Records", shortLabel: "Records", icon: FolderKanban },
  { href: "/admin/audit-logs", label: "Audit Logs", shortLabel: "Logs", icon: History },
  { href: "/admin/settings", label: "Settings", shortLabel: "Settings", icon: Settings },
];

export function AdminShell({
  title,
  subtitle,
  breadcrumbs,
  actions,
  hasStickyFooter = false,
  children,
}: {
  title: string;
  subtitle?: string;
  breadcrumbs?: AdminBreadcrumbItem[];
  actions?: React.ReactNode;
  hasStickyFooter?: boolean;
  hideBottomNav?: boolean;
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const { profile, loading, isConfigured, signOut } = useAuth();

  const [collapsed, setCollapsed] = React.useState(false);
  const [activeOverlay, setActiveOverlay] = React.useState<{
    kind: "none"| "help"| "drawer";
    path: string;
  }>({ kind: "none", path: pathname });
  const [isSigningOut, setIsSigningOut] = React.useState(false);

  const mobileMenuOpen = activeOverlay.kind === "drawer" && activeOverlay.path === pathname;
  const helpOpen = activeOverlay.kind === "help" && activeOverlay.path === pathname;

  const setMobileMenuOpen = React.useCallback(
    (next: boolean) =>
      setActiveOverlay((prev) =>
        next
          ? { kind: "drawer", path: pathname }
          : prev.kind === "drawer" ? { kind: "none", path: pathname }
            : prev
      ),
    [pathname]
  );

  const setHelpOpen = React.useCallback(
    (next: boolean) =>
      setActiveOverlay((prev) =>
        next
          ? { kind: "help", path: pathname }
          : prev.kind === "help" ? { kind: "none", path: pathname }
            : prev
      ),
    [pathname]
  );

  const menuButtonRef = React.useRef<HTMLButtonElement | null>(null);
  const closeDrawerButtonRef = React.useRef<HTMLButtonElement | null>(null);

  React.useEffect(() => {
    if (!loading && isConfigured) {
      if (!profile) {
        router.replace("/");
      } else if (profile.role === "teacher") {
        if (profile.approvalStatus && profile.approvalStatus !== "approved") {
          router.replace("/pending-approval");
        } else if (profile.mustChangePassword) {
          router.replace("/force-password-change");
        } else {
          router.replace("/teacher");
        }
      } else if (profile.role === "student") {
        router.replace("/student");
      } else if (profile.role !== "admin") {
        router.replace("/");
      }
    }
  }, [loading, isConfigured, profile, router]);

  React.useEffect(() => {
    if (!mobileMenuOpen) return;
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setMobileMenuOpen(false);
        window.requestAnimationFrame(() => menuButtonRef.current?.focus());
      }
    };
    document.addEventListener("keydown", handleEscape);
    return () => document.removeEventListener("keydown", handleEscape);
  }, [mobileMenuOpen, setMobileMenuOpen]);

  React.useEffect(() => {
    if (!mobileMenuOpen) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const t = window.setTimeout(() => closeDrawerButtonRef.current?.focus(), 40);
    return () => {
      window.clearTimeout(t);
      document.body.style.overflow = prevOverflow;
    };
  }, [mobileMenuOpen]);

  const closeDrawer = React.useCallback(() => {
    setMobileMenuOpen(false);
    window.requestAnimationFrame(() => menuButtonRef.current?.focus());
  }, [setMobileMenuOpen]);

  const handleMobileNav = React.useCallback(
    (e: React.MouseEvent<HTMLButtonElement>, href: string) => {
      e.stopPropagation();
      setMobileMenuOpen(false);
      router.push(href);
    },
    [router, setMobileMenuOpen]
  );

  const handleSignOut = React.useCallback(
    async (e?: React.MouseEvent<HTMLButtonElement>) => {
      e?.stopPropagation();
      if (isSigningOut) return;
      setIsSigningOut(true);
      setMobileMenuOpen(false);
      try {
        await Promise.race([
          signOut(),
          new Promise<void>((resolve) => window.setTimeout(resolve, 1800)),
        ]);
      } catch (err) {
        console.warn("[AdminShell] Sign out fallback triggered:", err);
      } finally {
        setIsSigningOut(false);
        router.replace("/");
        if (typeof window !== "undefined") {
          window.setTimeout(() => {
            if (window.location.pathname !== "/") {
              window.location.assign("/");
            }
          }, 250);
        }
      }
    },
    [isSigningOut, router, setMobileMenuOpen, signOut]
  );

  if (isConfigured && (loading || !profile || profile.role !== "admin")) {
    return (
      <div className="min-h-screen min-h-[100dvh] flex items-center justify-center bg-background">
        <Loader2 className="h-8 w-8 animate-spin text-primary"/>
      </div>
    );
  }

  const isNavActive = (href: string) =>
    href === "/admin" ? pathname === "/admin" : href === "/admin/exams" ? pathname.startsWith("/admin/exams") || pathname.startsWith("/admin/publish")
        : pathname.startsWith(href);

  return (
    <PortalShellChrome
      portalLabel="Administrator" homeHref="/admin" navItems={ADMIN_NAV_ITEMS}
      navAriaLabel="Administrator portal navigation" drawerAriaLabel="Administrator navigation menu" isNavActive={isNavActive}
      title={title}
      subtitle={subtitle}
      breadcrumbs={breadcrumbs}
      actions={actions}
      banner={!isConfigured ? <SetupBanner /> : undefined}
      collapsed={collapsed}
      onToggleCollapse={() => setCollapsed((c) => !c)}
      mobileMenuOpen={mobileMenuOpen}
      onOpenMobileMenu={() => setMobileMenuOpen(true)}
      onCloseMobileMenu={closeDrawer}
      menuButtonRef={menuButtonRef}
      closeDrawerButtonRef={closeDrawerButtonRef}
      onMobileNav={handleMobileNav}
      onSignOut={(e) => void handleSignOut(e)}
      isSigningOut={isSigningOut}
      showBottomNav={false}
      hasStickyFooter={hasStickyFooter}
      sidebarUserCard={
        profile ? (
          <div className="rounded-[10px] border border-nav-border bg-nav-hover/50 px-3 py-2.5">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-accent">
              <ShieldCheck className="h-3.5 w-3.5 shrink-0"/>
              <span>Admin</span>
            </div>
            <p className="mt-1 truncate text-xs font-semibold text-white">
              {profile.name}
            </p>
            <p className="truncate text-xs text-nav-muted">{profile.email}</p>
          </div>
        ) : undefined
      }
      drawerUserCard={
        <div className="flex items-center gap-3 rounded-[10px] border border-nav-border bg-nav-hover/50 px-3 py-2.5">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[8px] bg-accent/20 text-accent">
            <User className="h-4 w-4"/>
          </span>
          <div className="min-w-0">
            <p className="truncate text-xs font-semibold text-white">
              {profile?.name || "Administrator"}
            </p>
            <p className="truncate text-xs text-nav-muted">
              {profile?.email || "Authenticated Admin"}
            </p>
          </div>
        </div>
      }
      headerExtras={
        <>
          <NotificationBell uid={profile?.uid} role="admin" />
          <HelpSupportButton open={helpOpen} onOpenChange={(next) => setHelpOpen(next)} />
          <ThemeToggle className="h-11 w-11 min-h-[44px] min-w-[44px] sm:h-9 sm:w-9 sm:min-h-[36px] sm:min-w-[36px] rounded-[10px] shrink-0"/>
          <div className="hidden sm:flex items-center gap-1.5 rounded-[10px] border border-border bg-muted/60 px-3 py-1.5 text-xs font-medium text-foreground shrink-0">
            <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-accent"/>
            <span className="max-w-[120px] truncate">{profile?.name || "Admin"}</span>
          </div>
        </>
      }
    >
      {children}
    </PortalShellChrome>
  );
}

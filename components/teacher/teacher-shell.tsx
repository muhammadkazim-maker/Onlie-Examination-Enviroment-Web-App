"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  Bell,
  BookOpenCheck,
  CheckCheck,
  ChevronDown,
  FolderKanban,
  LayoutDashboard,
  Loader2,
  LogOut,
  Radio,
  User,
  Users,
  X,
} from "lucide-react";
import { useAuth } from "@/components/providers/auth-provider";
import { AnchoredPortalOverlay } from "@/components/shared/anchored-portal-overlay";
import { HelpSupportButton } from "@/components/shared/help-support-button";
import {
  PortalShellChrome,
  type PortalNavItem,
} from "@/components/shared/portal-shell-chrome";
import { SetupBanner } from "@/components/shared/setup-banner";
import { ThemeToggle } from "@/components/ui/theme-toggle";
import {
  markAllNotificationsRead,
  markNotificationRead,
  readLocalDevStore,
  subscribeLocalDevStore,
} from "@/lib/teacher-portal-repo";
import { cn, formatDateTime } from "@/lib/utils";
import type { PortalNotification } from "@/types/teacher-portal";

export interface BreadcrumbItem {
  label: string;
  href?: string;
}

const NAV_ITEMS: PortalNavItem[] = [
  { href: "/teacher", label: "Dashboard", shortLabel: "Dashboard", icon: LayoutDashboard },
  { href: "/teacher/exams", label: "Exams", shortLabel: "Exams", icon: BookOpenCheck },
  { href: "/teacher/students", label: "Students", shortLabel: "Students", icon: Users },
  { href: "/teacher/records", label: "Records", shortLabel: "Records", icon: FolderKanban },
  { href: "/teacher/war-room", label: "War Room", shortLabel: "War Room", icon: Radio },
];

export function TeacherShell({
  title,
  subtitle,
  breadcrumbs,
  actions,
  hasStickyFooter = false,
  hideBottomNav = false,
  children,
}: {
  title: string;
  subtitle?: string;
  breadcrumbs?: BreadcrumbItem[];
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
    kind: "none"| "notif"| "help"| "profile"| "drawer";
    path: string;
  }>({ kind: "none", path: pathname });
  const [notifications, setNotifications] = React.useState<PortalNotification[]>([]);
  const [isSigningOut, setIsSigningOut] = React.useState(false);

  const mobileMenuOpen = activeOverlay.kind === "drawer" && activeOverlay.path === pathname;
  const notifOpen = activeOverlay.kind === "notif" && activeOverlay.path === pathname;
  const helpOpen = activeOverlay.kind === "help" && activeOverlay.path === pathname;
  const profileOpen = activeOverlay.kind === "profile" && activeOverlay.path === pathname;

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
  const setNotifOpen = React.useCallback(
    (next: boolean) =>
      setActiveOverlay((prev) =>
        next
          ? { kind: "notif", path: pathname }
          : prev.kind === "notif" ? { kind: "none", path: pathname }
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
  const setProfileOpen = React.useCallback(
    (next: boolean) =>
      setActiveOverlay((prev) =>
        next
          ? { kind: "profile", path: pathname }
          : prev.kind === "profile" ? { kind: "none", path: pathname }
            : prev
      ),
    [pathname]
  );

  const notifButtonRef = React.useRef<HTMLButtonElement | null>(null);
  const profileRef = React.useRef<HTMLDivElement | null>(null);
  const menuButtonRef = React.useRef<HTMLButtonElement | null>(null);
  const closeDrawerButtonRef = React.useRef<HTMLButtonElement | null>(null);

  React.useEffect(() => {
    const sync = () => {
      const store = readLocalDevStore();
      setNotifications(store.notifications);
    };
    sync();
    return subscribeLocalDevStore(sync);
  }, []);

  React.useEffect(() => {
    if (!profileOpen) return;
    const handleOutside = (e: PointerEvent) => {
      if (profileRef.current && !profileRef.current.contains(e.target as Node)) {
        setProfileOpen(false);
      }
    };
    document.addEventListener("pointerdown", handleOutside);
    return () => document.removeEventListener("pointerdown", handleOutside);
  }, [profileOpen, setProfileOpen]);

  React.useEffect(() => {
    if (!profileOpen && !mobileMenuOpen) return;
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setProfileOpen(false);
        if (mobileMenuOpen) {
          setMobileMenuOpen(false);
          window.requestAnimationFrame(() => menuButtonRef.current?.focus());
        }
      }
    };
    document.addEventListener("keydown", handleEscape);
    return () => document.removeEventListener("keydown", handleEscape);
  }, [profileOpen, mobileMenuOpen, setMobileMenuOpen, setProfileOpen]);

  React.useEffect(() => {
    document.body.style.overflow = "";
    document.body.style.pointerEvents = "";
  }, [pathname]);

  React.useEffect(() => {
    if (!mobileMenuOpen) {
      document.body.style.overflow = "";
      document.body.style.pointerEvents = "";
      return;
    }
    document.body.style.overflow = "hidden";
    const raf = window.requestAnimationFrame(() => {
      closeDrawerButtonRef.current?.focus();
    });
    return () => {
      window.cancelAnimationFrame(raf);
      document.body.style.overflow = "";
      document.body.style.pointerEvents = "";
    };
  }, [mobileMenuOpen]);

  const closeDrawer = React.useCallback(() => {
    setMobileMenuOpen(false);
    document.body.style.overflow = "";
    document.body.style.pointerEvents = "";
    window.requestAnimationFrame(() => menuButtonRef.current?.focus());
  }, [setMobileMenuOpen]);

  const handleMobileNav = React.useCallback(
    (e: React.MouseEvent<HTMLButtonElement>, href: string) => {
      e.stopPropagation();
      setMobileMenuOpen(false);
      document.body.style.overflow = "";
      document.body.style.pointerEvents = "";
      if (pathname !== href) {
        router.push(href);
      }
    },
    [pathname, router, setMobileMenuOpen]
  );

  const handleSignOut = React.useCallback(
    async (e?: React.MouseEvent<HTMLButtonElement>) => {
      e?.stopPropagation();
      if (isSigningOut) return;
      setMobileMenuOpen(false);
      setProfileOpen(false);
      document.body.style.overflow = "";
      document.body.style.pointerEvents = "";
      setIsSigningOut(true);
      try {
        await signOut();
      } catch (err) {
        console.warn("[TeacherShell] Sign out fallback triggered:", err);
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
    [isSigningOut, router, setMobileMenuOpen, setProfileOpen, signOut]
  );

  const isApprovedTeacher =
    profile?.role === "teacher" &&
    (profile.approvalStatus ?? "approved") === "approved" &&
    !profile.mustChangePassword;

  React.useEffect(() => {
    if (!loading && isConfigured) {
      if (!profile) {
        router.replace("/");
      } else if (profile.role === "admin") {
        router.replace("/admin");
      } else if (profile.role !== "teacher") {
        router.replace("/student");
      } else if (
        profile.approvalStatus === "pending_approval" ||
        profile.approvalStatus === "rejected" ||
        profile.approvalStatus === "suspended") {
        router.replace("/pending-approval");
      } else if (profile.mustChangePassword) {
        router.replace("/force-password-change");
      }
    }
  }, [loading, isConfigured, profile, router]);

  if (isConfigured && (loading || !profile || !isApprovedTeacher)) {
    return (
      <div className="min-h-screen min-h-[100dvh] flex items-center justify-center bg-background">
        <Loader2 className="h-8 w-8 animate-spin text-primary"/>
      </div>
    );
  }

  const unreadCount = notifications.filter((n) => !n.read).length;

  const isNavActive = (href: string) =>
    href === "/teacher" ? pathname === "/teacher" : pathname.startsWith(href);

  return (
    <PortalShellChrome
      portalLabel="Teacher" homeHref="/teacher" navItems={NAV_ITEMS}
      navAriaLabel="Teacher portal navigation" drawerAriaLabel="Teacher navigation menu" bottomNavAriaLabel="Mobile quick navigation" isNavActive={isNavActive}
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
      showBottomNav={!hideBottomNav}
      hasStickyFooter={hasStickyFooter}
      sidebarUserCard={
        profile ? (
          <div className="rounded-[10px] border border-nav-border bg-nav-hover/50 px-3 py-2.5">
            <p className="truncate text-xs font-semibold text-white">{profile.name}</p>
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
              {profile?.name || "Teacher"}
            </p>
            <p className="truncate text-xs text-nav-muted">
              {profile?.email || "Authenticated Faculty"}
            </p>
          </div>
        </div>
      }
      headerExtras={
        <>
          <div className="relative">
            <button
              ref={notifButtonRef}
              type="button" onClick={() => setNotifOpen(!notifOpen)}
              aria-label={`Notifications${unreadCount > 0 ? ` (${unreadCount} unread)` : ""}`}
              aria-expanded={notifOpen}
              aria-haspopup="dialog" className="relative flex h-11 w-11 min-h-[44px] min-w-[44px] sm:h-9 sm:w-9 sm:min-h-[36px] sm:min-w-[36px] items-center justify-center rounded-[10px] border border-border bg-card text-foreground hover:bg-muted transition-[transform,background-color] duration-[160ms] active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring cursor-pointer touch-manipulation">
              <Bell className="h-4 w-4"/>
              {unreadCount > 0 && (
                <span className="absolute -right-1 -top-1 flex h-4.5 min-w-[18px] items-center justify-center rounded-full bg-danger px-1 text-xs font-bold leading-none text-danger-foreground tabular-nums">
                  {unreadCount > 9 ? "9+" : unreadCount}
                </span>
              )}
            </button>

            <AnchoredPortalOverlay
              open={notifOpen}
              onClose={() => setNotifOpen(false)}
              triggerRef={notifButtonRef}
              align="right" ariaLabel="Notifications" desktopWidthPx={336}
            >
              <div className="flex shrink-0 items-center justify-between border-b border-border px-4 py-3">
                <span className="text-sm font-semibold text-foreground">
                  Notifications
                </span>
                <div className="flex items-center gap-1.5">
                  {unreadCount > 0 && (
                    <button
                      type="button" onClick={() => markAllNotificationsRead()}
                      className="inline-flex min-h-[44px] sm:min-h-[32px] items-center gap-1 rounded-[8px] px-2.5 text-xs font-semibold text-primary hover:bg-primary-soft cursor-pointer touch-manipulation">
                      <CheckCheck className="h-3.5 w-3.5"/>
                      Mark read
                    </button>
                  )}
                  <button
                    type="button" onClick={() => setNotifOpen(false)}
                    aria-label="Close notifications" className="flex h-11 w-11 sm:h-8 sm:w-8 -mr-2 sm:-mr-1 items-center justify-center rounded-[8px] text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring cursor-pointer touch-manipulation">
                    <X className="h-4 w-4"/>
                  </button>
                </div>
              </div>
              <div className="flex-1 overflow-y-auto overscroll-y-contain sm:max-h-[22rem] divide-y divide-border">
                {notifications.length === 0 ? (
                  <div className="px-4 py-10 text-center text-xs text-muted-foreground">
                    No notifications yet. Pending grading alerts and result releases will appear here.
                  </div>
                ) : (
                  notifications.slice(0, 15).map((n) => (
                    <div
                      key={n.id}
                      className={cn(
                      "px-4 py-3 text-left transition-colors",
                        !n.read && "bg-primary-soft/60")}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <p className="text-xs font-semibold text-foreground">
                          {n.title}
                        </p>
                        {!n.read && (
                          <button
                            type="button" onClick={() => markNotificationRead(n.id)}
                            className="shrink-0 inline-flex min-h-[44px] sm:min-h-0 items-center rounded-[6px] px-2 text-xs font-semibold text-primary hover:underline cursor-pointer touch-manipulation">
                            Read
                          </button>
                        )}
                      </div>
                      <p className="mt-0.5 text-xs text-muted-foreground leading-relaxed break-words">
                        {n.message}
                      </p>
                      <div className="mt-1.5 flex items-center justify-between gap-2 text-xs text-muted-foreground tabular-nums">
                        <span className="truncate">{formatDateTime(n.createdAt)}</span>
                        {n.href && (
                          <Link
                            href={n.href}
                            onClick={() => {
                              markNotificationRead(n.id);
                              setNotifOpen(false);
                            }}
                            className="shrink-0 inline-flex min-h-[44px] sm:min-h-0 items-center px-2 font-semibold text-primary hover:underline touch-manipulation">
                            Open
                          </Link>
                        )}
                      </div>
                    </div>
                  ))
                )}
              </div>
            </AnchoredPortalOverlay>
          </div>

          <HelpSupportButton open={helpOpen} onOpenChange={(next) => setHelpOpen(next)} />

          <ThemeToggle className="h-11 w-11 min-h-[44px] min-w-[44px] sm:h-9 sm:w-9 sm:min-h-[36px] sm:min-w-[36px] rounded-[10px] shrink-0"/>

          <div className="relative hidden sm:block" ref={profileRef}>
            <button
              type="button" onClick={() => setProfileOpen(!profileOpen)}
              aria-label="Teacher profile menu" aria-expanded={profileOpen}
              className="flex min-h-[36px] items-center gap-2 rounded-[10px] border border-border bg-card px-2.5 py-1 text-xs font-semibold text-foreground hover:bg-muted transition-[transform,background-color] duration-[160ms] active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring cursor-pointer whitespace-nowrap touch-manipulation">
              <span className="flex h-6 w-6 items-center justify-center rounded-[6px] bg-primary-soft text-primary">
                <User className="h-3.5 w-3.5"/>
              </span>
              <span className="max-w-[120px] truncate">{profile?.name || "Teacher"}</span>
              <ChevronDown className="h-3.5 w-3.5 text-muted-foreground"/>
            </button>

            {profileOpen && (
              <div className="popover-enter absolute right-0 mt-2 w-60 max-w-[calc(100vw-1.5rem)] rounded-[14px] border border-border bg-popover p-2 shadow-[var(--shadow-floating)] z-[70]">
                <div className="px-3 py-2 border-b border-border">
                  <p className="truncate text-sm font-semibold text-foreground">
                    {profile?.name || "Teacher"}
                  </p>
                  <p className="truncate text-xs text-muted-foreground">
                    {profile?.email || "Authenticated Faculty"}
                  </p>
                </div>
                <button
                  type="button" disabled={isSigningOut}
                  onClick={(e) => void handleSignOut(e)}
                  className="mt-1 flex min-h-[44px] w-full items-center gap-2 rounded-[10px] px-3 py-2 text-xs font-semibold text-danger-text hover:bg-danger-soft transition-colors cursor-pointer touch-manipulation disabled:opacity-55">
                  {isSigningOut ? (
                    <Loader2 className="h-4 w-4 animate-spin"/>
                  ) : (
                    <LogOut className="h-4 w-4"/>
                  )}
                  {isSigningOut ? "Signing Out..." : "Sign Out"}
                </button>
              </div>
            )}
          </div>
        </>
      }
    >
      {children}
    </PortalShellChrome>
  );
}

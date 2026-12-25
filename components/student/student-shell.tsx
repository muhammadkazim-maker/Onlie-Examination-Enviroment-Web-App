"use client";

import * as React from "react";
import Image from "next/image";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  BarChart3,
  Bell,
  BookOpenCheck,
  ChevronDown,
  LayoutDashboard,
  Loader2,
  LogOut,
  ScanFace,
  User,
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
import { cn, formatDateTime } from "@/lib/utils";
import type { PortalNotification } from "@/types/teacher-portal";

export interface StudentBreadcrumbItem {
  label: string;
  href?: string;
}

const STUDENT_NAV_ITEMS: PortalNavItem[] = [
  { href: "/student", label: "Dashboard", shortLabel: "Dashboard", icon: LayoutDashboard },
  { href: "/student/exams", label: "Exams", shortLabel: "Exams", icon: BookOpenCheck },
  { href: "/student/records", label: "Records", shortLabel: "Records", icon: BarChart3 },
  { href: "/student/profile", label: "Profile", shortLabel: "Profile", icon: User },
];

export function StudentShell({
  title,
  subtitle,
  breadcrumbs,
  actions,
  notifications = [],
  hideBottomNav = false,
  children,
}: {
  title: string;
  subtitle?: string;
  breadcrumbs?: StudentBreadcrumbItem[];
  actions?: React.ReactNode;
  notifications?: PortalNotification[];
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
  const [dismissedIds, setDismissedIds] = React.useState<Set<string>>(() => new Set());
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
    if (!loading && isConfigured) {
      if (!profile) {
        router.replace("/");
      } else if (profile.role === "admin") {
        router.replace("/admin");
      } else if (profile.role === "teacher") {
        if (profile.approvalStatus && profile.approvalStatus !== "approved") {
          router.replace("/pending-approval");
        } else if (profile.mustChangePassword) {
          router.replace("/force-password-change");
        } else {
          router.replace("/teacher");
        }
      } else if (profile.role !== "student") {
        router.replace("/");
      }
    }
  }, [loading, isConfigured, profile, router]);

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
        console.warn("[StudentShell] Sign out fallback triggered:", err);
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

  if (isConfigured && (loading || !profile || profile.role !== "student")) {
    return (
      <div className="min-h-screen min-h-[100dvh] flex items-center justify-center bg-background">
        <Loader2 className="h-8 w-8 animate-spin text-primary"/>
      </div>
    );
  }

  const unreadCount = notifications.filter(
    (n) => !n.read && !dismissedIds.has(n.id)
  ).length;

  const isNavActive = (href: string) =>
    href === "/student" ? pathname === "/student" : pathname.startsWith(href);

  return (
    <PortalShellChrome
      portalLabel="Student" homeHref="/student" navItems={STUDENT_NAV_ITEMS}
      navAriaLabel="Student portal navigation" drawerAriaLabel="Student navigation menu" bottomNavAriaLabel="Primary student mobile navigation" isNavActive={isNavActive}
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
      showMobileBackButton
      sidebarUserCard={
        profile ? (
          <div className="flex items-center gap-2.5 rounded-[10px] border border-nav-border bg-nav-hover/50 px-3 py-2.5">
            {profile.photoUrl ? (
              <Image
                src={profile.photoUrl}
                alt={profile.name}
                width={32}
                height={32}
                unoptimized
                className="h-8 w-8 shrink-0 rounded-full object-cover ring-1 ring-nav-border"/>
            ) : (
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-accent/20 text-accent">
                <ScanFace className="h-4 w-4"/>
              </span>
            )}
            <div className="min-w-0">
              <p className="truncate text-xs font-semibold text-white">{profile.name}</p>
              <p className="truncate text-xs text-nav-muted">{profile.email}</p>
            </div>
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
              {profile?.name || "Student"}
            </p>
            <p className="truncate text-xs text-nav-muted">
              {profile?.email || "Authenticated Student"}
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
              aria-label={`Notifications${unreadCount > 0 ? ` (${unreadCount} new)` : ""}`}
              aria-expanded={notifOpen}
              aria-haspopup="dialog" className="relative flex h-11 w-11 min-h-[44px] min-w-[44px] sm:h-9 sm:w-9 sm:min-h-[36px] sm:min-w-[36px] items-center justify-center rounded-[10px] border border-border bg-card text-foreground hover:bg-muted transition-[transform,background-color] duration-[160ms] active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring cursor-pointer touch-manipulation">
              <Bell className="h-4 w-4"/>
              {unreadCount > 0 && (
                <span className="absolute -right-1 -top-1 flex h-4.5 min-w-[18px] items-center justify-center rounded-full bg-primary px-1 text-xs font-bold leading-none text-primary-foreground tabular-nums">
                  {unreadCount > 9 ? "9+" : unreadCount}
                </span>
              )}
            </button>

            <AnchoredPortalOverlay
              open={notifOpen}
              onClose={() => setNotifOpen(false)}
              triggerRef={notifButtonRef}
              align="right" ariaLabel="Notifications" desktopWidthPx={340}
            >
              <div className="flex shrink-0 items-center justify-between border-b border-border px-4 py-3">
                <p className="text-sm font-semibold text-foreground">Notifications</p>
                <div className="flex items-center gap-1.5">
                  {unreadCount > 0 && (
                    <button
                      type="button" onClick={() =>
                        setDismissedIds(new Set(notifications.map((n) => n.id)))
                      }
                      className="min-h-[44px] sm:min-h-[32px] rounded-[8px] px-2.5 text-xs font-semibold text-primary hover:bg-primary-soft cursor-pointer touch-manipulation">
                      Mark seen
                    </button>
                  )}
                  <button
                    type="button" onClick={() => setNotifOpen(false)}
                    aria-label="Close notifications" className="flex h-11 w-11 sm:h-8 sm:w-8 -mr-2 sm:-mr-1 items-center justify-center rounded-[8px] text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring cursor-pointer touch-manipulation">
                    <X className="h-4 w-4"/>
                  </button>
                </div>
              </div>
              <div className="flex-1 overflow-y-auto overscroll-y-contain sm:max-h-72 divide-y divide-border">
                {notifications.length === 0 ? (
                  <p className="px-4 py-10 text-center text-xs text-muted-foreground">
                    No new notifications right now.
                  </p>
                ) : (
                  notifications.map((n) => {
                    const isUnread = !n.read && !dismissedIds.has(n.id);
                    const inner = (
                      <div
                        className={cn(
                        "px-4 py-3 transition-colors hover:bg-muted/60",
                          isUnread && "bg-primary-soft/60")}
                      >
                        <p className="text-xs font-semibold text-foreground">
                          {n.title}
                        </p>
                        <p className="mt-0.5 text-xs text-muted-foreground leading-relaxed">
                          {n.message}
                        </p>
                        <p className="mt-1 text-xs text-muted-foreground tabular-nums">
                          {formatDateTime(n.createdAt)}
                        </p>
                      </div>
                    );
                    return n.href ? (
                      <Link
                        key={n.id}
                        href={n.href}
                        onClick={() => setNotifOpen(false)}
                        className="block">
                        {inner}
                      </Link>
                    ) : (
                      <div key={n.id}>{inner}</div>
                    );
                  })
                )}
              </div>
            </AnchoredPortalOverlay>
          </div>

          <HelpSupportButton open={helpOpen} onOpenChange={(next) => setHelpOpen(next)} />

          <ThemeToggle className="h-11 w-11 min-h-[44px] min-w-[44px] sm:h-9 sm:w-9 sm:min-h-[36px] sm:min-w-[36px] rounded-[10px] shrink-0"/>

          <div className="relative hidden sm:block" ref={profileRef}>
            <button
              type="button" onClick={() => setProfileOpen(!profileOpen)}
              aria-label="Account menu" aria-expanded={profileOpen}
              className="flex min-h-[36px] items-center gap-2 rounded-[10px] border border-border bg-card px-2.5 py-1 text-xs font-semibold text-foreground transition-[transform,background-color] duration-[160ms] hover:bg-muted active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring cursor-pointer touch-manipulation">
              {profile?.photoUrl ? (
                <Image
                  src={profile.photoUrl}
                  alt={profile.name}
                  width={24}
                  height={24}
                  unoptimized
                  className="h-6 w-6 rounded-full object-cover"/>
              ) : (
                <User className="h-4 w-4 text-muted-foreground"/>
              )}
              <span className="hidden md:inline max-w-[110px] truncate">
                {profile?.name || "Student"}
              </span>
              <ChevronDown className="hidden sm:inline h-3.5 w-3.5 text-muted-foreground"/>
            </button>

            {profileOpen && (
              <div className="popover-enter absolute right-0 mt-2 w-56 rounded-[14px] border border-border bg-popover p-2 shadow-[var(--shadow-floating)] z-[70]">
                <div className="border-b border-border px-3 py-2">
                  <p className="truncate text-sm font-semibold text-foreground">
                    {profile?.name || "Student"}
                  </p>
                  <p className="truncate text-xs text-muted-foreground">
                    {profile?.email}
                  </p>
                </div>
                <div className="mt-1 space-y-1">
                  <Link
                    href="/student/profile" onClick={() => setProfileOpen(false)}
                    className="flex min-h-[44px] sm:min-h-[38px] w-full items-center gap-2 rounded-[10px] px-3 py-2 text-xs font-medium text-foreground hover:bg-muted touch-manipulation">
                    <User className="h-4 w-4 text-primary"/>
                    Profile
                  </Link>
                  <Link
                    href="/student/records" onClick={() => setProfileOpen(false)}
                    className="flex min-h-[44px] sm:min-h-[38px] w-full items-center gap-2 rounded-[10px] px-3 py-2 text-xs font-medium text-foreground hover:bg-muted touch-manipulation">
                    <BarChart3 className="h-4 w-4 text-primary"/>
                    Records
                  </Link>
                  <button
                    type="button" disabled={isSigningOut}
                    onClick={(e) => void handleSignOut(e)}
                    className="flex min-h-[44px] w-full items-center gap-2 rounded-[10px] px-3 py-2 text-xs font-semibold text-danger-text hover:bg-danger-soft cursor-pointer touch-manipulation disabled:opacity-55">
                    {isSigningOut ? (
                      <Loader2 className="h-4 w-4 animate-spin"/>
                    ) : (
                      <LogOut className="h-4 w-4"/>
                    )}
                    {isSigningOut ? "Signing Out..." : "Sign Out"}
                  </button>
                </div>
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

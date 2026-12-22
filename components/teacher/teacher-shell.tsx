"use client";

import * as React from "react";
import { createPortal } from "react-dom";
import Image from "next/image";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  ArrowLeft,
  Bell,
  BookOpenCheck,
  CheckCheck,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  FolderKanban,
  LayoutDashboard,
  Loader2,
  LogOut,
  Menu,
  Radio,
  User,
  X,
} from "lucide-react";
import { useAuth } from "@/components/providers/auth-provider";
import { AnchoredPortalOverlay } from "@/components/shared/anchored-portal-overlay";
import { HelpSupportButton } from "@/components/shared/help-support-button";
import { SetupBanner } from "@/components/shared/setup-banner";
import { Button } from "@/components/ui/button";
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

const emptySubscribe = () => () => {};

const NAV_ITEMS = [
  { href: "/teacher", label: "Dashboard", shortLabel: "Home", icon: LayoutDashboard },
  { href: "/teacher/exams", label: "Published Exams", shortLabel: "Exams", icon: BookOpenCheck },
  { href: "/teacher/records", label: "Grand Records", shortLabel: "Records", icon: FolderKanban },
  { href: "/teacher/war-room", label: "Live War Room", shortLabel: "War Room", icon: Radio },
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
    kind: "none" | "notif" | "help" | "profile" | "drawer";
    path: string;
  }>({ kind: "none", path: pathname });
  const [notifications, setNotifications] = React.useState<PortalNotification[]>([]);

  const portalReady = React.useSyncExternalStore(
    emptySubscribe,
    () => true,
    () => false
  );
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
          : prev.kind === "drawer"
            ? { kind: "none", path: pathname }
            : prev
      ),
    [pathname]
  );
  const setNotifOpen = React.useCallback(
    (next: boolean) =>
      setActiveOverlay((prev) =>
        next
          ? { kind: "notif", path: pathname }
          : prev.kind === "notif"
            ? { kind: "none", path: pathname }
            : prev
      ),
    [pathname]
  );
  const setHelpOpen = React.useCallback(
    (next: boolean) =>
      setActiveOverlay((prev) =>
        next
          ? { kind: "help", path: pathname }
          : prev.kind === "help"
            ? { kind: "none", path: pathname }
            : prev
      ),
    [pathname]
  );
  const setProfileOpen = React.useCallback(
    (next: boolean) =>
      setActiveOverlay((prev) =>
        next
          ? { kind: "profile", path: pathname }
          : prev.kind === "profile"
            ? { kind: "none", path: pathname }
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

  // Only watch outside pointerdown when the profile menu itself is open so taps inside
  // the portaled mobile drawer, Notifications, or Help never unmount active overlays.
  React.useEffect(() => {
    if (!profileOpen) return;
    const handleOutside = (e: PointerEvent) => {
      if (profileRef.current && !profileRef.current.contains(e.target as Node)) {
        setProfileOpen(false);
      }
    };
    document.addEventListener("pointerdown", handleOutside);
    return () => {
      document.removeEventListener("pointerdown", handleOutside);
    };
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
    return () => {
      document.removeEventListener("keydown", handleEscape);
    };
  }, [profileOpen, mobileMenuOpen, setMobileMenuOpen, setProfileOpen]);

  // Guarantee body scroll & pointer locks reset on route changes or drawer close
  React.useEffect(() => {
    document.body.style.overflow = "";
    document.body.style.pointerEvents = "";
  }, [pathname]);

  // Body scroll lock & focus management when mobile drawer is open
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
        profile.approvalStatus === "suspended"
      ) {
        router.replace("/pending-approval");
      } else if (profile.mustChangePassword) {
        router.replace("/force-password-change");
      }
    }
  }, [loading, isConfigured, profile, router]);

  if (isConfigured && (loading || !profile || !isApprovedTeacher)) {
    return (
      <div className="min-h-[100dvh] flex items-center justify-center bg-slate-50 dark:bg-black">
        <Loader2 className="h-8 w-8 animate-spin text-indigo-600 dark:text-indigo-400" />
      </div>
    );
  }

  const unreadCount = notifications.filter((n) => !n.read).length;

  const isNavActive = (href: string) =>
    href === "/teacher" ? pathname === "/teacher" : pathname.startsWith(href);

  // Determine compact parent back link for narrow mobile screens
  const parentCrumb =
    breadcrumbs && breadcrumbs.length >= 2
      ? [...breadcrumbs].slice(0, -1).reverse().find((b) => Boolean(b.href))
      : undefined;

  return (
    <div className="portal-shell min-h-[100dvh] flex bg-[#f8fafc] text-slate-900 dark:bg-black dark:text-zinc-50">
      {/* Desktop Midnight Navy / OLED Obsidian Sidebar */}
      <aside
        className={cn(
          "print-hide hidden lg:flex flex-col shrink-0 bg-gradient-to-b from-[#0b1224] via-[#0f172a] to-[#111936] text-slate-200 border-r border-slate-800/80 dark:from-[#06060A] dark:via-[#09090F] dark:to-[#0A0A12] dark:border-white/[0.08] transition-[width] duration-200 ease-out sticky top-0 h-[100dvh]",
          collapsed ? "w-[76px]" : "w-[256px]"
        )}
      >
        <div className="flex h-16 items-center justify-between border-b border-slate-800/80 dark:border-white/[0.08] px-4">
          <Link
            href="/teacher"
            className="flex items-center gap-3 min-w-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400 rounded-lg"
          >
            <div className="flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-xl bg-white p-0.5 shadow-sm">
              <Image
                src="/assets/exam-logo.jpg"
                alt="Online Examination System logo"
                width={36}
                height={36}
                unoptimized
                priority
                className="h-full w-full object-contain"
              />
            </div>
            {!collapsed && (
              <div className="min-w-0">
                <p className="portal-display text-[13px] font-bold leading-tight tracking-tight text-white">
                  Online Examination System
                </p>
                <p className="truncate text-[11px] text-slate-400">
                  Teacher Portal
                </p>
              </div>
            )}
          </Link>
          <button
            type="button"
            onClick={() => setCollapsed((c) => !c)}
            aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
            className="flex h-9 w-9 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-800 hover:text-white transition-[transform,colors] duration-150 active:scale-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400 cursor-pointer shrink-0 touch-manipulation"
          >
            {collapsed ? (
              <ChevronRight className="h-4 w-4" />
            ) : (
              <ChevronLeft className="h-4 w-4" />
            )}
          </button>
        </div>

        <nav
          aria-label="Teacher portal navigation"
          className="flex-1 space-y-1 p-3 overflow-y-auto overscroll-y-contain"
        >
          {NAV_ITEMS.map((item) => {
            const active = isNavActive(item.href);
            return (
              <Link
                key={item.href}
                href={item.href}
                prefetch={true}
                title={collapsed ? item.label : undefined}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "flex min-h-[42px] items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium transition-[transform,background-color,border-color,box-shadow,color] duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] active:scale-[0.97] whitespace-nowrap touch-manipulation focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400",
                  active
                    ? "bg-gradient-to-r from-indigo-500/30 to-violet-500/20 text-white border border-indigo-400/35 shadow-[inset_0_1px_0_rgba(255,255,255,0.12),0_4px_14px_-6px_rgba(99,102,241,0.5)]"
                    : "text-slate-300 border border-transparent hover:bg-slate-800/75 hover:text-white",
                  collapsed && "justify-center px-2"
                )}
              >
                <item.icon
                  className={cn(
                    "h-[18px] w-[18px] shrink-0",
                    active ? "text-indigo-300" : "text-slate-400"
                  )}
                />
                {!collapsed && <span className="truncate">{item.label}</span>}
              </Link>
            );
          })}
        </nav>

        <div className="border-t border-slate-800/80 dark:border-white/[0.08] p-3 space-y-2.5">
          {!collapsed && profile && (
            <div className="rounded-xl bg-slate-900/90 border border-slate-800 dark:bg-[#0E0E14] dark:border-white/[0.08] px-3 py-2.5">
              <p className="truncate text-xs font-semibold text-white">
                {profile.name}
              </p>
              <p className="truncate text-[11px] text-slate-400">
                {profile.email}
              </p>
            </div>
          )}
          <button
            type="button"
            disabled={isSigningOut}
            onClick={(e) => void handleSignOut(e)}
            className={cn(
              "flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl border border-slate-700/80 bg-slate-800/50 px-3 py-2 text-xs font-medium text-slate-200 hover:bg-slate-800 hover:text-white transition-[transform,colors] duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] active:scale-[0.97] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400 cursor-pointer touch-manipulation disabled:opacity-60",
              collapsed && "px-2"
            )}
            title="Sign out"
          >
            {isSigningOut ? (
              <Loader2 className="h-4 w-4 shrink-0 animate-spin" />
            ) : (
              <LogOut className="h-4 w-4 shrink-0" />
            )}
            {!collapsed && <span>{isSigningOut ? "Signing Out..." : "Sign Out"}</span>}
          </button>
        </div>
      </aside>

      {/* Mobile Slide-In Drawer rendered directly in document.body to bypass backdrop-blur stacking contexts */}
      {portalReady &&
        mobileMenuOpen &&
        createPortal(
          <>
            <div
              aria-hidden="true"
              className="backdrop-fade print-hide fixed inset-0 z-[90] bg-black/70 backdrop-blur-[2px] lg:hidden"
              onClick={closeDrawer}
            />
            <aside
              role="dialog"
              aria-modal="true"
              aria-label="Teacher navigation menu"
              onClick={(e) => e.stopPropagation()}
              className="drawer-enter print-hide fixed inset-y-0 left-0 z-[100] flex h-[100dvh] w-[280px] max-w-[85vw] flex-col bg-gradient-to-b from-[#0b1224] via-[#0f172a] to-[#111936] dark:from-[#06060A] dark:via-[#09090F] dark:to-[#0A0A12] dark:border-r dark:border-white/[0.08] text-slate-100 shadow-2xl pointer-events-auto portal-safe-top lg:hidden"
            >
              <div className="flex h-14 shrink-0 items-center justify-between border-b border-slate-800 dark:border-white/[0.08] px-4">
                <div className="flex items-center gap-2.5 min-w-0">
                  <div className="flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-xl bg-white p-0.5 shadow-sm">
                    <Image
                      src="/assets/exam-logo.jpg"
                      alt="Online Examination System logo"
                      width={36}
                      height={36}
                      unoptimized
                      className="h-full w-full object-contain"
                    />
                  </div>
                  <div className="min-w-0">
                    <p className="portal-display text-[13px] font-bold leading-tight text-white">
                      Online Examination System
                    </p>
                    <p className="truncate text-[11px] text-slate-400">
                      Teacher Portal
                    </p>
                  </div>
                </div>
                <button
                  ref={closeDrawerButtonRef}
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    closeDrawer();
                  }}
                  aria-label="Close navigation menu"
                  className="flex h-12 w-12 min-h-[48px] min-w-[48px] -mr-2 shrink-0 items-center justify-center rounded-xl text-slate-300 transition-[transform,colors] duration-150 active:scale-90 hover:bg-slate-800 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400 cursor-pointer touch-manipulation"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>

              <nav
                aria-label="Mobile drawer navigation"
                className="flex-1 overflow-y-auto overscroll-contain space-y-1.5 p-3"
              >
                {NAV_ITEMS.map((item) => {
                  const active = isNavActive(item.href);
                  return (
                    <button
                      key={item.href}
                      type="button"
                      onClick={(e) => handleMobileNav(e, item.href)}
                      aria-current={active ? "page" : undefined}
                      className={cn(
                        "min-h-[48px] w-full flex items-center gap-3 rounded-xl px-3.5 py-3 text-left text-sm font-medium transition-[transform,colors] duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] active:scale-[0.97] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400 cursor-pointer touch-manipulation",
                        active
                          ? "bg-indigo-600/25 text-white border border-indigo-400/30"
                          : "text-slate-300 border border-transparent hover:bg-slate-800 active:bg-slate-800"
                      )}
                    >
                      <item.icon
                        className={cn(
                          "h-[18px] w-[18px] shrink-0",
                          active ? "text-indigo-300" : "text-slate-400"
                        )}
                      />
                      <span className="truncate">{item.label}</span>
                    </button>
                  );
                })}
              </nav>

              <div className="shrink-0 border-t border-slate-800 dark:border-white/[0.08] p-4 pb-[max(1rem,env(safe-area-inset-bottom))] space-y-3">
                <div className="flex items-center gap-3 rounded-xl border border-slate-800 bg-slate-900/90 dark:border-white/[0.08] dark:bg-[#0E0E14] px-3 py-2.5">
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-indigo-500/20 text-indigo-300">
                    <User className="h-4 w-4" />
                  </span>
                  <div className="min-w-0">
                    <p className="truncate text-xs font-semibold text-white">
                      {profile?.name || "Teacher"}
                    </p>
                    <p className="truncate text-[11px] text-slate-400">
                      {profile?.email || "Authenticated Faculty"}
                    </p>
                  </div>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  disabled={isSigningOut}
                  onClick={(e) => void handleSignOut(e)}
                  className="w-full min-h-[48px] border-slate-700 bg-slate-800 text-white hover:bg-slate-700 touch-manipulation cursor-pointer"
                >
                  {isSigningOut ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <LogOut className="h-4 w-4" />
                  )}
                  {isSigningOut ? "Signing Out..." : "Sign Out"}
                </Button>
              </div>
            </aside>
          </>,
          document.body
        )}

      {/* Main Content Area */}
      <div
        className={cn(
          "flex min-w-0 flex-1 flex-col lg:pb-0",
          hideBottomNav
            ? hasStickyFooter
              ? "pb-[calc(6.5rem+env(safe-area-inset-bottom,0px))]"
              : "pb-[env(safe-area-inset-bottom,0px)]"
            : hasStickyFooter
              ? "pb-[calc(11rem+env(safe-area-inset-bottom,0px))]"
              : "pb-[calc(6rem+env(safe-area-inset-bottom,0px))]"
        )}
      >
        {/* Floating Curved Frosted-Glass Navbar */}
        <div className="print-hide pointer-events-none sticky top-0 z-40 px-3 pt-3 sm:px-6 sm:pt-4 portal-safe-top">
          <header className="pointer-events-auto floating-nav-glass mx-auto flex min-h-[56px] max-w-7xl items-center justify-between gap-2 rounded-2xl border border-slate-200/80 bg-white/85 px-3 py-2 shadow-[0_12px_32px_-14px_rgba(15,23,42,0.16),0_1px_2px_rgba(15,23,42,0.04)] transition-[box-shadow,border-color,background-color] duration-200 sm:min-h-[62px] sm:gap-3 sm:px-5 lg:rounded-full lg:px-6 dark:border-zinc-800 dark:bg-zinc-950/85 dark:shadow-[0_16px_40px_-16px_rgba(0,0,0,0.92),inset_0_1px_0_rgba(255,255,255,0.06)]">
            <div className="flex min-w-0 flex-1 items-center gap-2 sm:gap-3">
              <button
                ref={menuButtonRef}
                type="button"
                onClick={() => setMobileMenuOpen(true)}
                className="flex h-10 w-10 min-h-[40px] min-w-[40px] shrink-0 items-center justify-center rounded-full border border-slate-200/90 bg-white/90 text-slate-700 transition-[transform,colors,border-color] duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] hover:border-slate-300 hover:bg-slate-100 active:scale-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 dark:border-zinc-700/80 dark:bg-zinc-900/90 dark:text-zinc-200 dark:hover:bg-zinc-800 lg:hidden cursor-pointer touch-manipulation"
                aria-label="Open navigation menu"
                aria-expanded={mobileMenuOpen}
              >
                <Menu className="h-5 w-5" />
              </button>

              <div className="min-w-0 flex-1">
                {breadcrumbs && breadcrumbs.length > 0 && (
                  <nav
                    aria-label="Breadcrumb"
                    className="mb-0.5 hidden lg:flex flex-wrap items-center gap-1.5 text-[11px] text-slate-500 dark:text-zinc-400"
                  >
                    {breadcrumbs.map((crumb, idx) => (
                      <React.Fragment key={`${crumb.label}-${idx}`}>
                        {idx > 0 && (
                          <span aria-hidden="true" className="text-slate-300 dark:text-zinc-600">
                            /
                          </span>
                        )}
                        {crumb.href ? (
                          <Link
                            href={crumb.href}
                            className="hover:text-indigo-600 dark:hover:text-indigo-400 transition-colors whitespace-nowrap"
                          >
                            {crumb.label}
                          </Link>
                        ) : (
                          <span className="truncate max-w-[260px] font-medium text-slate-700 dark:text-zinc-200">
                            {crumb.label}
                          </span>
                        )}
                      </React.Fragment>
                    ))}
                  </nav>
                )}
                <h1 className="portal-display truncate text-[15px] font-bold tracking-tight text-slate-900 dark:text-white sm:text-lg lg:text-[19px] leading-tight">
                  {title}
                </h1>
                {subtitle && (
                  <p className="hidden xl:block truncate text-[11px] text-slate-500 dark:text-zinc-400">
                    {subtitle}
                  </p>
                )}
              </div>
            </div>

            <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
              {/* Desktop inline page actions */}
              {actions && (
                <div className="hidden lg:flex items-center gap-2 shrink-0">
                  {actions}
                </div>
              )}

              {/* Notifications Portal Overlay */}
              <div className="relative">
                <button
                  ref={notifButtonRef}
                  type="button"
                  onClick={() => setNotifOpen(!notifOpen)}
                  aria-label={`Notifications${unreadCount > 0 ? ` (${unreadCount} unread)` : ""}`}
                  aria-expanded={notifOpen}
                  aria-haspopup="dialog"
                  className="relative flex h-10 w-10 min-h-[40px] min-w-[40px] sm:h-9 sm:w-9 sm:min-h-[36px] sm:min-w-[36px] items-center justify-center rounded-full border border-slate-200/90 bg-white/90 text-slate-600 hover:bg-slate-50 hover:text-slate-900 dark:border-zinc-700/80 dark:bg-zinc-900/90 dark:text-zinc-300 dark:hover:bg-zinc-800 transition-[transform,colors,border-color] duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] active:scale-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 cursor-pointer touch-manipulation"
                >
                  <Bell className="h-[18px] w-[18px] sm:h-4 sm:w-4" />
                  {unreadCount > 0 && (
                    <span className="absolute -right-1 -top-1 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-rose-500 px-1 text-[10px] font-bold text-white tabular-nums">
                      {unreadCount > 9 ? "9+" : unreadCount}
                    </span>
                  )}
                </button>

                <AnchoredPortalOverlay
                  open={notifOpen}
                  onClose={() => setNotifOpen(false)}
                  triggerRef={notifButtonRef}
                  align="right"
                  ariaLabel="Notifications"
                  desktopWidthPx={336}
                >
                  <div className="flex shrink-0 items-center justify-between border-b border-slate-100 px-4 py-3 dark:border-white/[0.08]">
                    <span className="text-sm font-semibold text-slate-900 dark:text-white">
                      Notifications
                    </span>
                    <div className="flex items-center gap-1.5">
                      {unreadCount > 0 && (
                        <button
                          type="button"
                          onClick={() => markAllNotificationsRead()}
                          className="inline-flex min-h-[44px] sm:min-h-[36px] items-center gap-1 rounded-lg px-2.5 text-xs font-medium text-indigo-600 hover:bg-indigo-50 dark:text-indigo-400 dark:hover:bg-indigo-950/40 cursor-pointer touch-manipulation"
                        >
                          <CheckCheck className="h-3.5 w-3.5" />
                          Mark read
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setNotifOpen(false)}
                        aria-label="Close notifications"
                        className="flex h-11 w-11 sm:h-8 sm:w-8 -mr-2 sm:-mr-1 items-center justify-center rounded-xl text-slate-400 hover:bg-slate-100 hover:text-slate-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 dark:hover:bg-white/10 dark:hover:text-zinc-100 cursor-pointer touch-manipulation"
                      >
                        <X className="h-5 w-5 sm:h-4 sm:w-4" />
                      </button>
                    </div>
                  </div>
                  <div className="flex-1 overflow-y-auto overscroll-y-contain sm:max-h-[22rem] divide-y divide-slate-100 dark:divide-white/[0.08]">
                    {notifications.length === 0 ? (
                      <div className="px-4 py-10 text-center text-xs text-slate-500 dark:text-slate-400">
                        No notifications yet. Pending grading alerts and result releases will appear here.
                      </div>
                    ) : (
                      notifications.slice(0, 15).map((n) => (
                        <div
                          key={n.id}
                          className={cn(
                            "px-4 py-3 text-left transition-colors",
                            !n.read && "bg-indigo-50/50 dark:bg-indigo-950/25"
                          )}
                        >
                          <div className="flex items-start justify-between gap-2">
                            <p className="text-xs font-semibold text-slate-900 dark:text-white">
                              {n.title}
                            </p>
                            {!n.read && (
                              <button
                                type="button"
                                onClick={() => markNotificationRead(n.id)}
                                className="shrink-0 inline-flex min-h-[44px] sm:min-h-0 items-center rounded-md px-2 text-[11px] font-medium text-indigo-600 hover:underline dark:text-indigo-400 cursor-pointer touch-manipulation"
                              >
                                Read
                              </button>
                            )}
                          </div>
                          <p className="mt-0.5 text-xs text-slate-600 dark:text-slate-300 leading-relaxed break-words">
                            {n.message}
                          </p>
                          <div className="mt-1.5 flex items-center justify-between gap-2 text-[11px] text-slate-400 tabular-nums">
                            <span className="truncate">
                              {formatDateTime(n.createdAt)}
                            </span>
                            {n.href && (
                              <Link
                                href={n.href}
                                onClick={() => {
                                  markNotificationRead(n.id);
                                  setNotifOpen(false);
                                }}
                                className="shrink-0 inline-flex min-h-[44px] sm:min-h-0 items-center px-2 font-medium text-indigo-600 hover:underline dark:text-indigo-400 touch-manipulation"
                              >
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

              <HelpSupportButton
                open={helpOpen}
                onOpenChange={(next) => setHelpOpen(next)}
              />

              <ThemeToggle className="h-10 w-10 min-h-[40px] min-w-[40px] sm:h-9 sm:w-9 sm:min-h-[36px] sm:min-w-[36px] rounded-full shrink-0" />

              {/* Desktop / Tablet Profile Menu (Phones access account & sign out via Drawer) */}
              <div className="relative hidden sm:block" ref={profileRef}>
                <button
                  type="button"
                  onClick={() => setProfileOpen(!profileOpen)}
                  aria-label="Teacher profile menu"
                  aria-expanded={profileOpen}
                  className="flex min-h-[36px] items-center gap-2 rounded-full border border-slate-200/90 bg-white/90 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-zinc-700/80 dark:bg-zinc-900/90 dark:text-zinc-200 dark:hover:bg-zinc-800 transition-[transform,colors,border-color] duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] active:scale-[0.96] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 cursor-pointer whitespace-nowrap touch-manipulation"
                >
                  <span className="flex h-6 w-6 items-center justify-center rounded-full bg-indigo-100 text-indigo-700 dark:bg-indigo-500/20 dark:text-indigo-300">
                    <User className="h-3.5 w-3.5" />
                  </span>
                  <span className="max-w-[120px] truncate">
                    {profile?.name || "Teacher"}
                  </span>
                  <ChevronDown className="h-3.5 w-3.5 text-slate-400" />
                </button>

                {profileOpen && (
                  <div className="popover-enter absolute right-0 mt-2 w-60 max-w-[calc(100vw-1.5rem)] rounded-2xl border border-slate-200 bg-white p-2 shadow-xl dark:border-white/[0.12] dark:bg-[#0E0E14] dark:shadow-[0_24px_60px_-16px_rgba(0,0,0,0.95)] z-[70]">
                    <div className="px-3 py-2 border-b border-slate-100 dark:border-white/[0.08]">
                      <p className="truncate text-sm font-semibold text-slate-900 dark:text-white">
                        {profile?.name || "Teacher"}
                      </p>
                      <p className="truncate text-xs text-slate-500 dark:text-slate-400">
                        {profile?.email || "Authenticated Faculty"}
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={isSigningOut}
                      onClick={(e) => void handleSignOut(e)}
                      className="mt-1 flex min-h-[48px] w-full items-center gap-2 rounded-xl px-3 py-2 text-xs font-medium text-rose-600 hover:bg-rose-50 dark:text-rose-400 dark:hover:bg-rose-950/40 transition-colors cursor-pointer touch-manipulation disabled:opacity-60"
                    >
                      {isSigningOut ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <LogOut className="h-3.5 w-3.5" />
                      )}
                      {isSigningOut ? "Signing Out..." : "Sign Out"}
                    </button>
                  </div>
                )}
              </div>
            </div>
          </header>
        </div>

        <main className="page-enter mx-auto w-full min-w-0 max-w-7xl flex-1 space-y-5 sm:space-y-6 px-3.5 pt-5 pb-6 sm:px-6 sm:pt-6 sm:pb-8 lg:px-8 lg:pt-7">
          {!isConfigured && <SetupBanner />}

          {/* Mobile/Tablet compact context row (parent back link + subtitle + page actions) */}
          {(parentCrumb || subtitle || actions) && (
            <div className="print-hide flex flex-col gap-3 lg:hidden">
              {(parentCrumb || subtitle) && (
                <div className="space-y-1">
                  {parentCrumb?.href && (
                    <Link
                      href={parentCrumb.href}
                      className="inline-flex min-h-[44px] sm:min-h-[36px] items-center gap-1.5 text-xs font-semibold text-indigo-600 hover:text-indigo-700 dark:text-indigo-400 touch-manipulation"
                    >
                      <ArrowLeft className="h-3.5 w-3.5" />
                      <span>Back to {parentCrumb.label}</span>
                    </Link>
                  )}
                  {subtitle && (
                    <p className="text-xs leading-relaxed text-slate-500 dark:text-slate-400 break-words">
                      {subtitle}
                    </p>
                  )}
                </div>
              )}
              {actions && (
                <div className="flex flex-wrap items-center gap-2 [&>*]:max-w-full">
                  {actions}
                </div>
              )}
            </div>
          )}

          {children}
        </main>
      </div>

      {/* Mobile Bottom Quick Navigation */}
      {!hideBottomNav && (
        <nav
          aria-label="Mobile quick navigation"
          className="print-hide fixed inset-x-0 bottom-0 z-30 grid grid-cols-4 border-t border-slate-200/85 bg-white/90 glass-chrome portal-safe-bottom dark:border-white/[0.10] dark:bg-[#0A0A0E]/95 lg:hidden"
        >
          {NAV_ITEMS.map((item) => {
            const active = isNavActive(item.href);
            return (
              <Link
                key={item.href}
                href={item.href}
                prefetch={true}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "relative min-h-[56px] flex flex-col items-center justify-center gap-1 px-1 py-2 text-[11px] font-medium transition-[transform,colors] duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] active:scale-[0.95] touch-manipulation focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-indigo-500",
                  active
                    ? "text-indigo-600 dark:text-indigo-400 font-semibold"
                    : "text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200"
                )}
              >
                {active && (
                  <span
                    aria-hidden="true"
                    className="absolute top-0 h-0.5 w-8 rounded-full bg-indigo-600 dark:bg-indigo-400"
                  />
                )}
                <item.icon className="h-[19px] w-[19px] shrink-0" />
                <span className="truncate max-w-full">{item.shortLabel}</span>
              </Link>
            );
          })}
        </nav>
      )}
    </div>
  );
}

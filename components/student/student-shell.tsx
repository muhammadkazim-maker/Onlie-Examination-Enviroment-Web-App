"use client";

import * as React from "react";
import { createPortal } from "react-dom";
import Image from "next/image";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  ArrowLeft,
  BarChart3,
  Bell,
  BookOpenCheck,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  LayoutDashboard,
  Loader2,
  LogOut,
  Menu,
  ScanFace,
  User,
  X,
} from "lucide-react";
import { useAuth } from "@/components/providers/auth-provider";
import { AnchoredPortalOverlay } from "@/components/shared/anchored-portal-overlay";
import { HelpSupportButton } from "@/components/shared/help-support-button";
import { SetupBanner } from "@/components/shared/setup-banner";
import { Button } from "@/components/ui/button";
import { ThemeToggle } from "@/components/ui/theme-toggle";
import { cn, formatDateTime } from "@/lib/utils";
import type { PortalNotification } from "@/types/teacher-portal";

export interface StudentBreadcrumbItem {
  label: string;
  href?: string;
}

const emptySubscribe = () => () => {};

const STUDENT_NAV_ITEMS = [
  { href: "/student", label: "Dashboard", shortLabel: "Home", icon: LayoutDashboard },
  { href: "/student/exams", label: "New Exam Available", shortLabel: "Exams", icon: BookOpenCheck },
  { href: "/student/records", label: "Grand Previous Record", shortLabel: "Records", icon: BarChart3 },
  { href: "/student/profile", label: "My Profile", shortLabel: "Profile", icon: User },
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
    kind: "none" | "notif" | "help" | "profile" | "drawer";
    path: string;
  }>({ kind: "none", path: pathname });
  const [dismissedIds, setDismissedIds] = React.useState<Set<string>>(() => new Set());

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
      <div className="min-h-[100dvh] flex items-center justify-center bg-slate-50 dark:bg-black">
        <Loader2 className="h-8 w-8 animate-spin text-indigo-600 dark:text-indigo-400" />
      </div>
    );
  }

  const unreadCount = notifications.filter(
    (n) => !n.read && !dismissedIds.has(n.id)
  ).length;

  const isNavActive = (href: string) =>
    href === "/student" ? pathname === "/student" : pathname.startsWith(href);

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
            href="/student"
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
                  Student Portal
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
          aria-label="Student portal navigation"
          className="flex-1 space-y-1 p-3 overflow-y-auto overscroll-y-contain"
        >
          {STUDENT_NAV_ITEMS.map((item) => {
            const active = isNavActive(item.href);
            return (
              <Link
                key={item.href}
                href={item.href}
                prefetch={true}
                title={collapsed ? item.label : undefined}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "flex min-h-[44px] items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium transition-[transform,background-color,border-color,box-shadow,color] duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] active:scale-[0.97] whitespace-nowrap touch-manipulation focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400",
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
            <div className="flex items-center gap-2.5 rounded-xl bg-slate-900/90 border border-slate-800 dark:bg-[#0E0E14] dark:border-white/[0.08] px-3 py-2.5">
              {profile.photoUrl ? (
                <Image
                  src={profile.photoUrl}
                  alt={profile.name}
                  width={32}
                  height={32}
                  unoptimized
                  className="h-8 w-8 shrink-0 rounded-full object-cover ring-1 ring-slate-700"
                />
              ) : (
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-indigo-500/20 text-indigo-300">
                  <ScanFace className="h-4 w-4" />
                </span>
              )}
              <div className="min-w-0">
                <p className="truncate text-xs font-semibold text-white">
                  {profile.name}
                </p>
                <p className="truncate text-[11px] text-slate-400">
                  {profile.email}
                </p>
              </div>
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
              aria-label="Student navigation menu"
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
                      Student Portal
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
                {STUDENT_NAV_ITEMS.map((item) => {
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
                      {profile?.name || "Student"}
                    </p>
                    <p className="truncate text-[11px] text-slate-400">
                      {profile?.email || "Authenticated Student"}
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
            ? "pb-[env(safe-area-inset-bottom,0px)]"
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

              {parentCrumb?.href && (
                <Link
                  href={parentCrumb.href}
                  aria-label={`Back to ${parentCrumb.label}`}
                  className="flex h-10 w-10 min-h-[40px] min-w-[40px] shrink-0 items-center justify-center rounded-full border border-slate-200/90 bg-white/90 text-slate-600 transition-[transform,colors,border-color] duration-150 hover:bg-slate-50 active:scale-90 dark:border-zinc-700/80 dark:bg-zinc-900/90 dark:text-zinc-300 dark:hover:bg-zinc-800 lg:hidden touch-manipulation"
                >
                  <ArrowLeft className="h-4 w-4" />
                </Link>
              )}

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
              {actions && (
                <div className="hidden lg:flex items-center gap-2 shrink-0">
                  {actions}
                </div>
              )}

              {/* Real Notifications Portal Overlay */}
              <div className="relative">
                <button
                  ref={notifButtonRef}
                  type="button"
                  onClick={() => setNotifOpen(!notifOpen)}
                  aria-label={`Notifications${unreadCount > 0 ? ` (${unreadCount} new)` : ""}`}
                  aria-expanded={notifOpen}
                  aria-haspopup="dialog"
                  className="relative flex h-10 w-10 min-h-[40px] min-w-[40px] sm:h-9 sm:w-9 sm:min-h-[36px] sm:min-w-[36px] items-center justify-center rounded-full border border-slate-200/90 bg-white/90 text-slate-600 hover:bg-slate-50 hover:text-slate-900 dark:border-zinc-700/80 dark:bg-zinc-900/90 dark:text-zinc-300 dark:hover:bg-zinc-800 transition-[transform,colors,border-color] duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] active:scale-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 cursor-pointer touch-manipulation"
                >
                  <Bell className="h-[18px] w-[18px] sm:h-4 sm:w-4" />
                  {unreadCount > 0 && (
                    <span className="absolute -right-1 -top-1 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-indigo-600 px-1 text-[10px] font-bold text-white tabular-nums">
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
                  desktopWidthPx={340}
                >
                  <div className="flex shrink-0 items-center justify-between border-b border-slate-100 px-4 py-3 dark:border-white/[0.08]">
                    <p className="text-sm font-bold text-slate-900 dark:text-white">
                      Notifications
                    </p>
                    <div className="flex items-center gap-1.5">
                      {unreadCount > 0 && (
                        <button
                          type="button"
                          onClick={() =>
                            setDismissedIds(new Set(notifications.map((n) => n.id)))
                          }
                          className="min-h-[44px] sm:min-h-[36px] rounded-lg px-2.5 text-xs font-medium text-indigo-600 hover:bg-indigo-50 dark:text-indigo-400 dark:hover:bg-indigo-950/40 cursor-pointer touch-manipulation"
                        >
                          Mark seen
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
                  <div className="flex-1 overflow-y-auto overscroll-y-contain sm:max-h-72 divide-y divide-slate-100 dark:divide-white/[0.08]">
                    {notifications.length === 0 ? (
                      <p className="px-4 py-10 text-center text-xs text-slate-500 dark:text-slate-400">
                        No new notifications right now.
                      </p>
                    ) : (
                      notifications.map((n) => {
                        const isUnread = !n.read && !dismissedIds.has(n.id);
                        const inner = (
                          <div
                            className={cn(
                              "px-4 py-3 transition-colors hover:bg-slate-50 dark:hover:bg-slate-800/60",
                              isUnread && "bg-indigo-50/50 dark:bg-indigo-950/20"
                            )}
                          >
                            <p className="text-xs font-semibold text-slate-900 dark:text-white">
                              {n.title}
                            </p>
                            <p className="mt-0.5 text-xs text-slate-600 dark:text-slate-400">
                              {n.message}
                            </p>
                            <p className="mt-1 text-[10px] text-slate-400 tabular-nums">
                              {formatDateTime(n.createdAt)}
                            </p>
                          </div>
                        );
                        return n.href ? (
                          <Link
                            key={n.id}
                            href={n.href}
                            onClick={() => setNotifOpen(false)}
                            className="block"
                          >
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

              <HelpSupportButton
                open={helpOpen}
                onOpenChange={(next) => setHelpOpen(next)}
              />

              <ThemeToggle className="h-10 w-10 min-h-[40px] min-w-[40px] sm:h-9 sm:w-9 sm:min-h-[36px] sm:min-w-[36px] rounded-full shrink-0" />

              {/* Account Menu (Phones access full account & sign out via Drawer too) */}
              <div className="relative hidden sm:block" ref={profileRef}>
                <button
                  type="button"
                  onClick={() => setProfileOpen(!profileOpen)}
                  aria-label="Account menu"
                  aria-expanded={profileOpen}
                  className="flex min-h-[36px] items-center gap-2 rounded-full border border-slate-200/90 bg-white/90 px-2.5 py-1 text-xs font-semibold text-slate-700 transition-[transform,colors,border-color] duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] hover:bg-slate-50 active:scale-[0.96] dark:border-zinc-700/80 dark:bg-zinc-900/90 dark:text-zinc-200 dark:hover:bg-zinc-800 cursor-pointer touch-manipulation"
                >
                  {profile?.photoUrl ? (
                    <Image
                      src={profile.photoUrl}
                      alt={profile.name}
                      width={24}
                      height={24}
                      unoptimized
                      className="h-6 w-6 rounded-full object-cover"
                    />
                  ) : (
                    <User className="h-4 w-4 text-slate-500 dark:text-zinc-400" />
                  )}
                  <span className="hidden md:inline max-w-[110px] truncate">
                    {profile?.name || "Student"}
                  </span>
                  <ChevronDown className="hidden sm:inline h-3.5 w-3.5 text-slate-400" />
                </button>

                {profileOpen && (
                  <div className="popover-enter absolute right-0 mt-2 w-56 rounded-2xl border border-slate-200 bg-white p-2 shadow-xl dark:border-white/[0.12] dark:bg-[#0E0E14] dark:shadow-[0_24px_60px_-16px_rgba(0,0,0,0.95)] z-[70]">
                    <div className="border-b border-slate-100 px-3 py-2 dark:border-white/[0.08]">
                      <p className="truncate text-xs font-bold text-slate-900 dark:text-white">
                        {profile?.name || "Student"}
                      </p>
                      <p className="truncate text-[11px] text-slate-500 dark:text-zinc-400">
                        {profile?.email}
                      </p>
                    </div>
                    <div className="mt-1 space-y-1">
                      <Link
                        href="/student/profile"
                        onClick={() => setProfileOpen(false)}
                        className="flex min-h-[44px] sm:min-h-0 w-full items-center gap-2 rounded-xl px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:text-zinc-200 dark:hover:bg-[#1C1C26] touch-manipulation"
                      >
                        <User className="h-4 w-4 text-indigo-600" />
                        My Profile & Class
                      </Link>
                      <Link
                        href="/student/records"
                        onClick={() => setProfileOpen(false)}
                        className="flex min-h-[44px] sm:min-h-0 w-full items-center gap-2 rounded-xl px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:text-zinc-200 dark:hover:bg-[#1C1C26] touch-manipulation"
                      >
                        <BarChart3 className="h-4 w-4 text-teal-600" />
                        Grand Previous Record
                      </Link>
                      <button
                        type="button"
                        disabled={isSigningOut}
                        onClick={(e) => void handleSignOut(e)}
                        className="flex min-h-[48px] w-full items-center gap-2 rounded-xl px-3 py-2 text-xs font-medium text-rose-600 hover:bg-rose-50 dark:text-rose-400 dark:hover:bg-rose-950/30 cursor-pointer touch-manipulation disabled:opacity-60"
                      >
                        {isSigningOut ? (
                          <Loader2 className="h-4 w-4 animate-spin" />
                        ) : (
                          <LogOut className="h-4 w-4" />
                        )}
                        {isSigningOut ? "Signing Out..." : "Sign Out"}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          </header>
        </div>

        <main className="page-enter mx-auto w-full min-w-0 max-w-7xl flex-1 space-y-6 px-4 pt-5 pb-6 sm:px-6 sm:pt-6 sm:pb-8 lg:px-8 lg:pt-7">
          {!isConfigured && <SetupBanner />}
          {actions && (
            <div className="print-hide flex flex-wrap items-center justify-end gap-2 lg:hidden">
              {actions}
            </div>
          )}
          {children}
        </main>
      </div>

      {/* Mobile Safe-Area Bottom Navigation Bar (< 1024px) */}
      {!hideBottomNav && (
        <nav
          aria-label="Primary student mobile navigation"
          className="print-hide fixed bottom-0 left-0 right-0 z-30 border-t border-slate-200/85 bg-white/90 glass-chrome portal-safe-bottom dark:border-white/[0.10] dark:bg-[#0A0A0E]/95 lg:hidden"
        >
          <div className="grid h-16 grid-cols-4">
            {STUDENT_NAV_ITEMS.map((item) => {
              const active = isNavActive(item.href);
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  prefetch={true}
                  aria-current={active ? "page" : undefined}
                  className={cn(
                    "relative flex flex-col items-center justify-center gap-1 text-[11px] font-medium transition-[transform,colors] duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] active:scale-[0.95] touch-manipulation min-h-[44px]",
                    active
                      ? "text-indigo-600 dark:text-indigo-400 font-semibold"
                      : "text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100"
                  )}
                >
                  {active && (
                    <span
                      aria-hidden="true"
                      className="absolute top-0 h-0.5 w-8 rounded-full bg-indigo-600 dark:bg-indigo-400"
                    />
                  )}
                  <item.icon className="h-5 w-5" />
                  <span className="truncate">{item.shortLabel}</span>
                </Link>
              );
            })}
          </div>
        </nav>
      )}
    </div>
  );
}

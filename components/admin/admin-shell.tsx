"use client";

import * as React from "react";
import { createPortal } from "react-dom";
import Image from "next/image";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  ArrowLeft,
  BookOpenCheck,
  ChevronLeft,
  ChevronRight,
  FolderKanban,
  GraduationCap,
  History,
  LayoutDashboard,
  Loader2,
  LogOut,
  Menu,
  Settings,
  ShieldCheck,
  User,
  UserCheck,
  Users,
  X,
} from "lucide-react";
import { useAuth } from "@/components/providers/auth-provider";
import { HelpSupportButton } from "@/components/shared/help-support-button";
import { SetupBanner } from "@/components/shared/setup-banner";
import { Button } from "@/components/ui/button";
import { ThemeToggle } from "@/components/ui/theme-toggle";
import { cn } from "@/lib/utils";

export interface AdminBreadcrumbItem {
  label: string;
  href?: string;
}

const emptySubscribe = () => () => {};

const ADMIN_NAV_ITEMS = [
  { href: "/admin", label: "Overview", shortLabel: "Overview", icon: LayoutDashboard },
  { href: "/admin/teachers", label: "Teachers", shortLabel: "Teachers", icon: UserCheck },
  { href: "/admin/students", label: "Students", shortLabel: "Students", icon: Users },
  { href: "/admin/classes", label: "Classes", shortLabel: "Classes", icon: GraduationCap },
  { href: "/admin/exams", label: "Exams", shortLabel: "Exams", icon: BookOpenCheck },
  { href: "/admin/records", label: "Grand Records", shortLabel: "Records", icon: FolderKanban },
  { href: "/admin/audit-logs", label: "Audit Logs", shortLabel: "Logs", icon: History },
  { href: "/admin/settings", label: "Settings", shortLabel: "Settings", icon: Settings },
];

const MOBILE_BOTTOM_HREFS = new Set(["/admin", "/admin/teachers", "/admin/students", "/admin/exams"]);

export function AdminShell({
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
    kind: "none" | "help" | "drawer";
    path: string;
  }>({ kind: "none", path: pathname });
  const [isSigningOut, setIsSigningOut] = React.useState(false);

  const portalReady = React.useSyncExternalStore(
    emptySubscribe,
    () => true,
    () => false
  );

  const mobileMenuOpen = activeOverlay.kind === "drawer" && activeOverlay.path === pathname;
  const helpOpen = activeOverlay.kind === "help" && activeOverlay.path === pathname;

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
    (e: React.MouseEvent, href: string) => {
      e.stopPropagation();
      setMobileMenuOpen(false);
      router.push(href);
    },
    [router, setMobileMenuOpen]
  );

  const handleSignOut = React.useCallback(
    async (e?: React.MouseEvent) => {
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
      <div className="min-h-[100dvh] flex items-center justify-center bg-slate-50 dark:bg-black">
        <Loader2 className="h-8 w-8 animate-spin text-indigo-600 dark:text-indigo-400" />
      </div>
    );
  }

  const isNavActive = (href: string) =>
    href === "/admin"
      ? pathname === "/admin"
      : href === "/admin/exams"
        ? pathname.startsWith("/admin/exams") || pathname.startsWith("/admin/publish")
        : pathname.startsWith(href);

  const parentCrumb =
    breadcrumbs && breadcrumbs.length >= 2
      ? [...breadcrumbs].slice(0, -1).reverse().find((b) => Boolean(b.href))
      : undefined;

  return (
    <div className="portal-shell min-h-[100dvh] flex bg-[#f8fafc] text-slate-900 dark:bg-black dark:text-zinc-50">
      {/* Desktop Obsidian Governance Sidebar */}
      <aside
        className={cn(
          "print-hide hidden lg:flex flex-col shrink-0 bg-gradient-to-b from-[#090d16] via-[#0d1322] to-[#111936] text-slate-200 border-r border-slate-800/80 dark:from-[#06060A] dark:via-[#09090F] dark:to-[#0A0A12] dark:border-white/[0.08] transition-[width] duration-200 ease-out sticky top-0 h-[100dvh]",
          collapsed ? "w-[76px]" : "w-[258px]"
        )}
      >
        <div className="flex h-16 items-center justify-between border-b border-slate-800/80 dark:border-white/[0.08] px-4">
          <Link
            href="/admin"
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
                <p className="truncate text-[11px] text-amber-300 font-medium">
                  Administrator Console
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
          aria-label="Administrator portal navigation"
          className="flex-1 space-y-1 p-3 overflow-y-auto overscroll-y-contain"
        >
          {ADMIN_NAV_ITEMS.map((item) => {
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
              <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-amber-300">
                <ShieldCheck className="h-3 w-3" />
                System Admin
              </div>
              <p className="mt-0.5 truncate text-xs font-semibold text-white">
                {profile.name}
              </p>
              <p className="truncate text-[11px] text-slate-400">{profile.email}</p>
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

      {/* Mobile Slide-In Drawer */}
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
              aria-label="Administrator navigation menu"
              onClick={(e) => e.stopPropagation()}
              className="drawer-enter print-hide fixed inset-y-0 left-0 z-[100] flex h-[100dvh] w-[285px] max-w-[85vw] flex-col bg-gradient-to-b from-[#090d16] via-[#0d1322] to-[#111936] dark:from-[#06060A] dark:via-[#09090F] dark:to-[#0A0A12] dark:border-r dark:border-white/[0.08] text-slate-100 shadow-2xl pointer-events-auto portal-safe-top lg:hidden"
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
                    <p className="truncate text-[11px] text-amber-300">
                      Administrator Console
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
                {ADMIN_NAV_ITEMS.map((item) => {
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
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-amber-500/20 text-amber-300">
                    <User className="h-4 w-4" />
                  </span>
                  <div className="min-w-0">
                    <p className="truncate text-xs font-semibold text-white">
                      {profile?.name || "Administrator"}
                    </p>
                    <p className="truncate text-[11px] text-slate-400">
                      {profile?.email || "Authenticated Admin"}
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

      {/* Main Content */}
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

                {parentCrumb?.href && (
                  <Link
                    href={parentCrumb.href}
                    className="inline-flex items-center gap-1 text-[11px] font-medium text-indigo-600 dark:text-indigo-400 lg:hidden leading-none"
                  >
                    <ArrowLeft className="h-3 w-3 shrink-0" />
                    <span className="truncate max-w-[140px]">{parentCrumb.label}</span>
                  </Link>
                )}

                <h1 className="portal-display truncate text-[15px] sm:text-lg lg:text-[19px] font-bold tracking-tight text-slate-900 dark:text-white leading-tight">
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
              <HelpSupportButton open={helpOpen} onOpenChange={(next) => setHelpOpen(next)} />
              <ThemeToggle className="h-10 w-10 min-h-[40px] min-w-[40px] sm:h-9 sm:w-9 sm:min-h-[36px] sm:min-w-[36px] rounded-full shrink-0" />
              <div className="hidden sm:flex items-center gap-1.5 rounded-full border border-slate-200/90 bg-white/90 px-3 py-1.5 text-xs font-medium text-slate-700 dark:border-zinc-700/80 dark:bg-zinc-900/90 dark:text-zinc-200 shrink-0">
                <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-amber-500" />
                <span className="max-w-[110px] truncate">{profile?.name || "Admin"}</span>
              </div>
            </div>
          </header>
        </div>

        <main className="page-enter mx-auto w-full min-w-0 max-w-7xl flex-1 px-4 pt-5 pb-6 sm:px-6 sm:pt-6 sm:pb-8 lg:px-8 lg:pt-7 space-y-6">
          {!isConfigured && <SetupBanner />}
          {actions && (
            <div className="print-hide flex flex-wrap items-center justify-end gap-2 lg:hidden">
              {actions}
            </div>
          )}
          {children}
        </main>
      </div>

      {/* Mobile Bottom Navigation */}
      {!hideBottomNav && !mobileMenuOpen && (
        <nav
          aria-label="Administrator quick navigation"
          className="print-hide fixed bottom-0 inset-x-0 z-40 border-t border-slate-200/85 bg-white/94 glass-chrome portal-safe-bottom lg:hidden dark:border-white/[0.10] dark:bg-[#0A0A0E]/96"
        >
          <div className="grid grid-cols-4 h-16 max-w-md mx-auto">
            {ADMIN_NAV_ITEMS.filter((i) => MOBILE_BOTTOM_HREFS.has(i.href)).map((item) => {
              const active = isNavActive(item.href);
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  prefetch={true}
                  aria-current={active ? "page" : undefined}
                  className={cn(
                    "flex flex-col items-center justify-center gap-1 min-h-[48px] text-[11px] font-medium transition-[transform,colors] duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] active:scale-[0.95] touch-manipulation",
                    active
                      ? "text-indigo-600 dark:text-indigo-400"
                      : "text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200"
                  )}
                >
                  <item.icon className="h-5 w-5" />
                  <span>{item.shortLabel}</span>
                </Link>
              );
            })}
          </div>
        </nav>
      )}
    </div>
  );
}

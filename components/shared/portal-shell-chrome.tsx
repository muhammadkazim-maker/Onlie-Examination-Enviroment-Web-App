"use client";

import * as React from "react";
import { createPortal } from "react-dom";
import Image from "next/image";
import Link from "next/link";
import {
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  Loader2,
  LogOut,
  Menu,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export interface PortalBreadcrumbItem {
  label: string;
  href?: string;
}

export interface PortalNavItem {
  href: string;
  label: string;
  shortLabel: string;
  icon: React.ComponentType<{ className?: string }>;
}

const emptySubscribe = () => () => {};

/**
 * Shared HES Examination System portal presentation chrome:
 * - Midnight navy (#0B1528 light / #050A14 dark) collapsible desktop sidebar with cobalt/sky active highlight
 * - Mobile slide-in drawer with enter/exit transition
 * - Curved frosted floating pill top navbar across all portals
 * - Optional mobile bottom navigation bar (4 tabs max)
 */
export function PortalShellChrome({
  portalLabel,
  homeHref,
  navItems,
  navAriaLabel,
  drawerAriaLabel,
  bottomNavAriaLabel,
  isNavActive,
  title,
  subtitle,
  breadcrumbs,
  actions,
  headerExtras,
  banner,
  sidebarUserCard,
  drawerUserCard,
  collapsed,
  onToggleCollapse,
  mobileMenuOpen,
  onOpenMobileMenu,
  onCloseMobileMenu,
  menuButtonRef,
  closeDrawerButtonRef,
  onMobileNav,
  onSignOut,
  isSigningOut,
  showBottomNav = false,
  hasStickyFooter = false,
  showMobileBackButton = false,
  children,
}: {
  portalLabel: string;
  homeHref: string;
  navItems: PortalNavItem[];
  navAriaLabel: string;
  drawerAriaLabel: string;
  bottomNavAriaLabel?: string;
  isNavActive: (href: string) => boolean;
  title: string;
  subtitle?: string;
  breadcrumbs?: PortalBreadcrumbItem[];
  actions?: React.ReactNode;
  headerExtras?: React.ReactNode;
  banner?: React.ReactNode;
  sidebarUserCard?: React.ReactNode;
  drawerUserCard?: React.ReactNode;
  collapsed: boolean;
  onToggleCollapse: () => void;
  mobileMenuOpen: boolean;
  onOpenMobileMenu: () => void;
  onCloseMobileMenu: () => void;
  menuButtonRef: React.RefObject<HTMLButtonElement | null>;
  closeDrawerButtonRef: React.RefObject<HTMLButtonElement | null>;
  onMobileNav: (e: React.MouseEvent<HTMLButtonElement>, href: string) => void;
  onSignOut: (e?: React.MouseEvent<HTMLButtonElement>) => void;
  isSigningOut: boolean;
  showBottomNav?: boolean;
  hasStickyFooter?: boolean;
  showMobileBackButton?: boolean;
  children: React.ReactNode;
}) {
  const portalReady = React.useSyncExternalStore(
    emptySubscribe,
    () => true,
    () => false
  );

  // Brief exit animation window when closing the mobile drawer
  const [drawerRendered, setDrawerRendered] = React.useState(mobileMenuOpen);
  const [drawerExiting, setDrawerExiting] = React.useState(false);

  React.useEffect(() => {
    if (mobileMenuOpen) {
      setDrawerRendered(true);
      setDrawerExiting(false);
      return;
    }
    if (!drawerRendered) return;
    setDrawerExiting(true);
    const timer = window.setTimeout(() => {
      setDrawerRendered(false);
      setDrawerExiting(false);
    }, 200);
    return () => window.clearTimeout(timer);
  }, [mobileMenuOpen, drawerRendered]);

  const parentCrumb =
    breadcrumbs && breadcrumbs.length >= 2
      ? [...breadcrumbs].slice(0, -1).reverse().find((b) => Boolean(b.href))
      : undefined;

  const bottomPaddingClass = showBottomNav
    ? hasStickyFooter
      ? "pb-[calc(10.5rem+env(safe-area-inset-bottom,0px))]"
      : "pb-[calc(5.5rem+env(safe-area-inset-bottom,0px))]"
    : hasStickyFooter
      ? "pb-[calc(6rem+env(safe-area-inset-bottom,0px))]"
      : "pb-[env(safe-area-inset-bottom,0px)]";

  return (
    <div className="portal-shell min-h-screen min-h-[100dvh] flex bg-background text-foreground">
      {/* Desktop Ink Sidebar */}
      <aside
        className={cn(
          "print-hide hidden lg:flex flex-col shrink-0 bg-nav text-nav-foreground border-r border-nav-border transition-[width] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] sticky top-0 h-screen h-[100dvh]",
          collapsed ? "w-[76px]" : "w-[248px]"
        )}
      >
        <div className="flex h-16 items-center justify-between border-b border-nav-border px-4">
          <Link
            href={homeHref}
            className="flex items-center gap-3 min-w-0 rounded-[8px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          >
            <div className="flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-[10px] bg-white p-0.5 ring-1 ring-blue-400/30">
              <Image
                src="/assets/exam-logo.jpg"
                alt="HES Examination System logo"
                width={36}
                height={36}
                unoptimized
                priority
                className="h-full w-full object-contain"
              />
            </div>
            {!collapsed && (
              <div className="min-w-0">
                <p className="portal-display truncate text-sm font-bold leading-tight tracking-[-0.015em] text-white">
                  HES Exam
                </p>
                <p className="truncate text-xs font-medium text-sky-300">
                  {portalLabel}
                </p>
              </div>
            )}
          </Link>
          <button
            type="button"
            onClick={onToggleCollapse}
            aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[8px] text-nav-muted hover:bg-nav-hover hover:text-white transition-[transform,background-color,color] duration-[160ms] active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent cursor-pointer touch-manipulation"
          >
            {collapsed ? (
              <ChevronRight className="h-4 w-4" />
            ) : (
              <ChevronLeft className="h-4 w-4" />
            )}
          </button>
        </div>

        <nav
          aria-label={navAriaLabel}
          className="flex-1 space-y-1 p-3 overflow-y-auto overscroll-y-contain"
        >
          {navItems.map((item) => {
            const active = isNavActive(item.href);
            return (
              <Link
                key={item.href}
                href={item.href}
                prefetch={true}
                title={collapsed ? item.label : undefined}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "relative flex min-h-[44px] items-center gap-3 rounded-[10px] border px-3 py-2 text-sm font-medium transition-[transform,background-color,border-color,color] duration-[160ms] ease-[cubic-bezier(0.22,1,0.36,1)] active:scale-[0.98] whitespace-nowrap touch-manipulation focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400",
                  active
                    ? "border-blue-500/40 bg-blue-600/20 text-sky-300"
                    : "border-transparent text-nav-foreground/85 hover:bg-nav-hover hover:text-white",
                  collapsed && "justify-center px-2"
                )}
              >
                {active && (
                  <span
                    aria-hidden="true"
                    className="absolute left-0 top-2 bottom-2 w-[3px] rounded-r-full bg-gradient-to-b from-blue-400 to-sky-300"
                  />
                )}
                <item.icon
                  className={cn(
                    "h-[18px] w-[18px] shrink-0",
                    active ? "text-sky-300" : "text-nav-muted"
                  )}
                />
                {!collapsed && <span className="truncate">{item.label}</span>}
              </Link>
            );
          })}
        </nav>

        <div className="border-t border-nav-border p-3 space-y-2.5">
          {!collapsed && sidebarUserCard}
          <button
            type="button"
            disabled={isSigningOut}
            onClick={(e) => onSignOut(e)}
            className={cn(
              "flex min-h-[44px] w-full items-center justify-center gap-2 rounded-[10px] border border-nav-border bg-nav-hover/60 px-3 py-2 text-xs font-semibold text-nav-foreground hover:bg-nav-hover hover:text-white transition-[transform,background-color,color] duration-[160ms] active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent cursor-pointer touch-manipulation disabled:opacity-55",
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
        drawerRendered &&
        createPortal(
          <>
            <div
              aria-hidden="true"
              data-state={drawerExiting ? "closed" : "open"}
              className="backdrop-fade print-hide fixed inset-0 z-[90] bg-black/60 lg:hidden"
              onClick={onCloseMobileMenu}
            />
            <aside
              role="dialog"
              aria-modal="true"
              aria-label={drawerAriaLabel}
              onClick={(e) => e.stopPropagation()}
              className={cn(
                "print-hide fixed inset-y-0 left-0 z-[100] flex h-screen h-[100dvh] w-[280px] max-w-[85vw] flex-col bg-nav text-nav-foreground border-r border-nav-border shadow-[var(--shadow-floating)] pointer-events-auto portal-safe-top lg:hidden",
                drawerExiting ? "drawer-exit" : "drawer-enter"
              )}
            >
              <div className="flex h-16 shrink-0 items-center justify-between border-b border-nav-border px-4">
                <div className="flex items-center gap-2.5 min-w-0">
                  <div className="flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-[10px] bg-white p-0.5 ring-1 ring-blue-400/30">
                    <Image
                      src="/assets/exam-logo.jpg"
                      alt="HES Examination System logo"
                      width={36}
                      height={36}
                      unoptimized
                      className="h-full w-full object-contain"
                    />
                  </div>
                  <div className="min-w-0">
                    <p className="portal-display truncate text-sm font-bold leading-tight text-white">
                      HES Exam
                    </p>
                    <p className="truncate text-xs font-medium text-sky-300">
                      {portalLabel}
                    </p>
                  </div>
                </div>
                <button
                  ref={closeDrawerButtonRef}
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onCloseMobileMenu();
                  }}
                  aria-label="Close navigation menu"
                  className="flex h-11 w-11 min-h-[44px] min-w-[44px] -mr-2 shrink-0 items-center justify-center rounded-[10px] text-nav-foreground transition-[transform,background-color,color] duration-[160ms] active:scale-95 hover:bg-nav-hover hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent cursor-pointer touch-manipulation"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>

              <nav
                aria-label="Mobile drawer navigation"
                className="flex-1 overflow-y-auto overscroll-contain space-y-1 p-3"
              >
                {navItems.map((item) => {
                  const active = isNavActive(item.href);
                  return (
                    <button
                      key={item.href}
                      type="button"
                      onClick={(e) => onMobileNav(e, item.href)}
                      aria-current={active ? "page" : undefined}
                      className={cn(
                        "relative min-h-[48px] w-full flex items-center gap-3 rounded-[10px] border px-3.5 py-2.5 text-left text-sm font-medium transition-[transform,background-color,border-color,color] duration-[160ms] active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 cursor-pointer touch-manipulation",
                        active
                          ? "border-blue-500/40 bg-blue-600/20 text-sky-300"
                          : "border-transparent text-nav-foreground/85 hover:bg-nav-hover hover:text-white"
                      )}
                    >
                      {active && (
                        <span
                          aria-hidden="true"
                          className="absolute left-0 top-2.5 bottom-2.5 w-[3px] rounded-r-full bg-gradient-to-b from-blue-400 to-sky-300"
                        />
                      )}
                      <item.icon
                        className={cn(
                          "h-[18px] w-[18px] shrink-0",
                          active ? "text-sky-300" : "text-nav-muted"
                        )}
                      />
                      <span className="truncate">{item.label}</span>
                    </button>
                  );
                })}
              </nav>

              <div className="shrink-0 border-t border-nav-border p-4 pb-[max(1rem,env(safe-area-inset-bottom))] space-y-3">
                {drawerUserCard}
                <Button
                  type="button"
                  variant="outline"
                  disabled={isSigningOut}
                  onClick={(e) => onSignOut(e)}
                  className="w-full min-h-[44px] border-nav-border bg-nav-hover text-white hover:bg-white/15 hover:text-white cursor-pointer"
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

      {/* Main Column */}
      <div className={cn("flex min-w-0 flex-1 flex-col pt-3 sm:pt-4 lg:pb-0", bottomPaddingClass)}>
        {/* Curved Frosted Floating Pill Navbar */}
        <header className="print-hide pointer-events-none sticky top-[calc(env(safe-area-inset-top,0px)+0.75rem)] sm:top-[calc(env(safe-area-inset-top,0px)+1rem)] z-40 px-3 sm:px-6 lg:px-8 before:pointer-events-none before:absolute before:inset-x-0 before:top-[calc(-1*(env(safe-area-inset-top,0px)+1.5rem))] before:bottom-1/2 before:bg-gradient-to-b before:from-background before:via-background/92 before:to-transparent">
          <div className="pointer-events-auto relative mx-auto flex min-h-[58px] max-w-7xl items-center justify-between gap-2 rounded-2xl border border-slate-200/80 bg-white/85 px-3.5 py-2 shadow-[var(--shadow-floating)] floating-nav-glass dark:border-slate-800/80 dark:bg-[#0A101D]/85 sm:min-h-[62px] sm:gap-3 sm:px-5">
            <div className="flex min-w-0 flex-1 items-center gap-2 sm:gap-3">
              <button
                ref={menuButtonRef}
                type="button"
                onClick={onOpenMobileMenu}
                className="flex h-11 w-11 min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-[10px] border border-border bg-card text-foreground transition-[transform,background-color] duration-[160ms] hover:bg-muted active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring lg:hidden cursor-pointer touch-manipulation"
                aria-label="Open navigation menu"
                aria-expanded={mobileMenuOpen}
              >
                <Menu className="h-5 w-5" />
              </button>

              {showMobileBackButton && parentCrumb?.href && (
                <Link
                  href={parentCrumb.href}
                  aria-label={`Back to ${parentCrumb.label}`}
                  className="flex h-11 w-11 min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-[10px] border border-border bg-card text-foreground transition-[transform,background-color] duration-[160ms] hover:bg-muted active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring lg:hidden touch-manipulation"
                >
                  <ArrowLeft className="h-4 w-4" />
                </Link>
              )}

              <div className="min-w-0 flex-1">
                {breadcrumbs && breadcrumbs.length > 0 && (
                  <nav
                    aria-label="Breadcrumb"
                    className="mb-0.5 hidden lg:flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground"
                  >
                    {breadcrumbs.map((crumb, idx) => (
                      <React.Fragment key={`${crumb.label}-${idx}`}>
                        {idx > 0 && (
                          <span aria-hidden="true" className="text-border">
                            /
                          </span>
                        )}
                        {crumb.href ? (
                          <Link
                            href={crumb.href}
                            className="hover:text-primary transition-colors whitespace-nowrap"
                          >
                            {crumb.label}
                          </Link>
                        ) : (
                          <span className="truncate max-w-[260px] font-medium text-foreground">
                            {crumb.label}
                          </span>
                        )}
                      </React.Fragment>
                    ))}
                  </nav>
                )}

                {!showMobileBackButton && parentCrumb?.href && (
                  <Link
                    href={parentCrumb.href}
                    className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline lg:hidden leading-tight"
                  >
                    <ArrowLeft className="h-3.5 w-3.5 shrink-0" />
                    <span className="truncate max-w-[160px]">{parentCrumb.label}</span>
                  </Link>
                )}

                <h1 className="portal-display truncate text-base sm:text-lg font-bold tracking-[-0.015em] text-foreground leading-tight">
                  {title}
                </h1>
                {subtitle && (
                  <p className="hidden xl:block truncate text-xs text-muted-foreground">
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
              {headerExtras}
            </div>
          </div>
        </header>

        <main className="page-enter mx-auto w-full min-w-0 max-w-7xl flex-1 space-y-6 px-4 pt-5 pb-8 sm:px-6 sm:pt-6 lg:px-8">
          {banner}
          {(subtitle || actions) && (
            <div className="print-hide flex flex-col gap-3 lg:hidden">
              {subtitle && (
                <p className="text-xs leading-relaxed text-muted-foreground break-words">
                  {subtitle}
                </p>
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

      {/* Mobile Bottom Navigation (Student & Teacher; Admin uses drawer for 8 routes) */}
      {showBottomNav && !mobileMenuOpen && (
        <nav
          aria-label={bottomNavAriaLabel ?? navAriaLabel}
          className="print-hide fixed inset-x-0 bottom-0 z-30 border-t border-slate-200/80 bg-white/90 floating-nav-glass portal-safe-bottom dark:border-slate-800/80 dark:bg-[#0A101D]/90 lg:hidden"
        >
          <div
            className={cn(
              "mx-auto grid h-16 max-w-lg",
              navItems.length >= 5 ? "grid-cols-5" : "grid-cols-4"
            )}
          >
            {navItems.slice(0, navItems.length >= 5 ? 5 : 4).map((item) => {
              const active = isNavActive(item.href);
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  prefetch={true}
                  aria-current={active ? "page" : undefined}
                  className={cn(
                    "relative flex min-h-[48px] flex-col items-center justify-center gap-1 px-1 text-[11px] sm:text-xs font-medium transition-[transform,color] duration-[160ms] active:scale-95 touch-manipulation focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                    active
                      ? "text-primary font-semibold"
                      : "text-muted-foreground hover:text-foreground"
                  )}
                >
                  {active && (
                    <span
                      aria-hidden="true"
                      className="absolute top-0 h-[3px] w-9 rounded-b-full bg-gradient-to-r from-blue-600 to-sky-500"
                    />
                  )}
                  <item.icon className="h-5 w-5 shrink-0" />
                  <span className="truncate max-w-full">{item.shortLabel}</span>
                </Link>
              );
            })}
          </div>
        </nav>
      )}
    </div>
  );
}

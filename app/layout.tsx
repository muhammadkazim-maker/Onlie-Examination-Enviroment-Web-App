import type { Metadata, Viewport } from "next";
import { DM_Sans, Geist_Mono, Plus_Jakarta_Sans } from "next/font/google";
import { AuthProvider } from "@/components/providers/auth-provider";
import { ThemeProvider } from "@/components/providers/theme-provider";
import { AppSplashScreen } from "@/components/shared/app-splash-screen";
import { AutoHttpsUpgrade } from "@/components/shared/auto-https-upgrade";
import { RouteBodyLockReset } from "@/components/shared/route-body-lock-reset";
import { TactileRippleLayer } from "@/components/shared/tactile-ripple";
import { SafeErrorBoundary } from "@/components/ui/safe-error-boundary";
import "./globals.css";

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

const plusJakarta = Plus_Jakarta_Sans({
  variable: "--font-plus-jakarta",
  subsets: ["latin"],
  weight: ["500", "600", "700", "800"],
});

const dmSans = DM_Sans({
  variable: "--font-dm-sans",
  subsets: ["latin"],
  weight: ["400", "500", "600", "700"],
});

export const dynamic = "force-dynamic";

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: [
    { media: "(prefers-color-scheme: dark)", color: "#061024" },
    { media: "(prefers-color-scheme: light)", color: "#061024" },
  ],
};

export const metadata: Metadata = {
  title: {
    default: "HES Examination System",
    template: "%s | HES Examination System",
  },
  description:
    "HES Examination System — proctored institutional examination platform with automated PDF-to-MCQ generation, facial verification, gaze tracking, object detection, and live faculty monitoring.",
  appleWebApp: {
    capable: true,
    title: "HES Exam",
    statusBarStyle: "black-translucent",
    startupImage: [
      {
        url: "/icons/ios-splash-750x1334.png",
        media:
          "(device-width: 375px) and (device-height: 667px) and (-webkit-device-pixel-ratio: 2) and (orientation: portrait)",
      },
      {
        url: "/icons/ios-splash-1170x2532.png",
        media:
          "(device-width: 390px) and (device-height: 844px) and (-webkit-device-pixel-ratio: 3) and (orientation: portrait)",
      },
      {
        url: "/icons/ios-splash-1179x2556.png",
        media:
          "(device-width: 393px) and (device-height: 852px) and (-webkit-device-pixel-ratio: 3) and (orientation: portrait)",
      },
      {
        url: "/icons/ios-splash-1290x2796.png",
        media:
          "(device-width: 430px) and (device-height: 932px) and (-webkit-device-pixel-ratio: 3) and (orientation: portrait)",
      },
      {
        url: "/icons/ios-splash-1536x2048.png",
        media:
          "(device-width: 768px) and (device-height: 1024px) and (-webkit-device-pixel-ratio: 2) and (orientation: portrait)",
      },
      {
        url: "/icons/ios-splash-2048x2732.png",
        media:
          "(device-width: 1024px) and (device-height: 1366px) and (-webkit-device-pixel-ratio: 2) and (orientation: portrait)",
      },
    ],
  },
  icons: {
    icon: [
      { url: "/icons/hes-icon-192-v2.png", sizes: "192x192", type: "image/png" },
      { url: "/icons/hes-icon-512-v2.png", sizes: "512x512", type: "image/png" },
    ],
    shortcut: [{ url: "/icons/hes-icon-192-v2.png", type: "image/png" }],
    apple: [
      { url: "/icons/hes-apple-touch-v2.png", sizes: "180x180", type: "image/png" },
    ],
  },
};

const THEME_INIT_SCRIPT = `(function(){try{var s=localStorage.getItem("proctor-theme");var d=s==="dark"||(s!=="light"&&window.matchMedia&&window.matchMedia("(prefers-color-scheme: dark)").matches);if(d){document.documentElement.classList.add("dark");}else{document.documentElement.classList.remove("dark");}}catch(e){}})();`;

const SPLASH_CRITICAL_CSS = `html:not([data-hes-splash="skip"]):not([data-hes-splash="exiting"]){background-color:#061024!important;}html[data-hes-splash="skip"] #hes-app-splash{display:none!important;}`;

const SPLASH_INIT_SCRIPT = `(function(){try{var p=window.location.pathname||"";var s=false;try{s=window.sessionStorage.getItem("hes_splash_shown")==="1";}catch(e){}if(s||p.indexOf("/student/exams/")===0){document.documentElement.dataset.hesSplash="skip";}}catch(e){}})();`;

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="en"
      suppressHydrationWarning
      className={`${geistMono.variable} ${plusJakarta.variable} ${dmSans.variable} h-full antialiased`}
    >
      <head>
        <style dangerouslySetInnerHTML={{ __html: SPLASH_CRITICAL_CSS }} />
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
        <script dangerouslySetInnerHTML={{ __html: SPLASH_INIT_SCRIPT }} />
      </head>
      <body className="min-h-screen min-h-[100dvh] flex flex-col overflow-x-hidden bg-background text-foreground selection:bg-primary/20 selection:text-foreground">
        <AutoHttpsUpgrade />
        <AppSplashScreen />
        <ThemeProvider>
          <AuthProvider>
            <RouteBodyLockReset />
            <TactileRippleLayer />
            <SafeErrorBoundary>{children}</SafeErrorBoundary>
          </AuthProvider>
        </ThemeProvider>
      </body>
    </html>
  );
}

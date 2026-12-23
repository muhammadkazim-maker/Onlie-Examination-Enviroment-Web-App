import type { Metadata, Viewport } from "next";
import { DM_Sans, Geist_Mono, Plus_Jakarta_Sans } from "next/font/google";
import { AuthProvider } from "@/components/providers/auth-provider";
import { ThemeProvider } from "@/components/providers/theme-provider";
import { AppSplashScreen } from "@/components/shared/app-splash-screen";
import { RouteBodyLockReset } from "@/components/shared/route-body-lock-reset";
import { TactileRippleLayer } from "@/components/shared/tactile-ripple";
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
  },
  icons: {
    icon: [
      { url: "/icons/pwa-192x192.png", sizes: "192x192", type: "image/png" },
      { url: "/icons/pwa-512x512.png", sizes: "512x512", type: "image/png" },
      { url: "/assets/exam-logo.jpg", type: "image/jpeg" },
    ],
    shortcut: [{ url: "/icons/pwa-192x192.png", type: "image/png" }],
    apple: [
      { url: "/icons/apple-touch-icon.png", sizes: "180x180", type: "image/png" },
    ],
  },
};

const THEME_INIT_SCRIPT = `(function(){try{var s=localStorage.getItem("proctor-theme");var d=s=== "dark" ||(s!== "light" &&window.matchMedia&&window.matchMedia("(prefers-color-scheme: dark)").matches);if(d){document.documentElement.classList.add("dark");}else{document.documentElement.classList.remove("dark");}}catch(e){}})();`;

const SPLASH_INIT_SCRIPT = `(function(){try{var p=window.location.pathname||"";var shown=false;try{shown=window.sessionStorage.getItem("hes_splash_shown")==="1";}catch(e){}if(!shown&&p.indexOf("/student/exams/")!==0){document.documentElement.dataset.hesSplash="active";document.documentElement.style.backgroundColor="#061024";}else{document.documentElement.dataset.hesSplash="done";}}catch(e){document.documentElement.dataset.hesSplash="active";document.documentElement.style.backgroundColor="#061024";}})();`;

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="en" suppressHydrationWarning
      className={`${geistMono.variable} ${plusJakarta.variable} ${dmSans.variable} h-full antialiased`}
    >
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
        <script dangerouslySetInnerHTML={{ __html: SPLASH_INIT_SCRIPT }} />
      </head>
      <body className="min-h-[100dvh] flex flex-col overflow-x-clip bg-background text-foreground selection:bg-primary/20 selection:text-foreground">
        <ThemeProvider>
          <AuthProvider>
            <AppSplashScreen />
            <RouteBodyLockReset />
            <TactileRippleLayer />
            {children}
          </AuthProvider>
        </ThemeProvider>
      </body>
    </html>
  );
}

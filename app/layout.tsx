import type { Metadata, Viewport } from "next";
import { DM_Sans, Geist, Geist_Mono, Plus_Jakarta_Sans } from "next/font/google";
import { AuthProvider } from "@/components/providers/auth-provider";
import { ThemeProvider } from "@/components/providers/theme-provider";
import { RouteBodyLockReset } from "@/components/shared/route-body-lock-reset";
import { TactileRippleLayer } from "@/components/shared/tactile-ripple";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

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
};

export const metadata: Metadata = {
  title: "Online Examination System",
  description:
    "Proctored online examination platform with automated PDF-to-MCQ generation, facial verification, gaze tracking, object detection, and live teacher monitoring.",
  icons: {
    icon: [{ url: "/assets/exam-logo.jpg", type: "image/jpeg" }],
    shortcut: [{ url: "/assets/exam-logo.jpg", type: "image/jpeg" }],
    apple: [{ url: "/assets/exam-logo.jpg", type: "image/jpeg" }],
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="en"
      suppressHydrationWarning
      className={`${geistSans.variable} ${geistMono.variable} ${plusJakarta.variable} ${dmSans.variable} h-full antialiased`}
    >
      <body className="min-h-[100dvh] flex flex-col overflow-x-clip bg-slate-50 text-slate-900 selection:bg-indigo-500/20 selection:text-indigo-900 dark:bg-black dark:text-zinc-50 dark:selection:bg-indigo-400/25 dark:selection:text-indigo-100">
        <ThemeProvider>
          <AuthProvider>
            <RouteBodyLockReset />
            <TactileRippleLayer />
            {children}
          </AuthProvider>
        </ThemeProvider>
      </body>
    </html>
  );
}

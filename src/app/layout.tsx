import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";
import "./globals.css";
import { ThemeProvider } from "@/components/providers/theme-provider";
import { themes } from "@/lib/themes";

const spaceGrotesk = localFont({
  src: "./fonts/space-grotesk.woff2",
  weight: "400 700",
  variable: "--font-headline",
  display: "swap",
});

const inter = localFont({
  src: "./fonts/inter.woff2",
  weight: "300 700",
  variable: "--font-body",
  display: "swap",
});

const jetbrainsMono = localFont({
  src: "./fonts/jetbrains-mono.woff2",
  weight: "400 600",
  variable: "--font-mono",
  display: "swap",
});

// slug -> { light: vars, dark: vars }, inlined into the no-flash script.
// Analytics (added 8 Dec 2026): Microsoft Clarity + Google Tag Manager.
const CLARITY_ID = "zppneo8umh";
const GTM_ID = "GTM-TS7SHKBW";

const themeBootstrapJson = JSON.stringify(
  Object.fromEntries(themes.map((t) => [t.slug, t.colors]))
).replace(/</g, "\\u003c");

export const metadata: Metadata = {
  metadataBase: new URL(
    process.env.NEXT_PUBLIC_SITE_URL ?? "https://nammainfo.in"
  ),
  title: {
    default: "Namma Info",
    template: "%s · Namma Info",
  },
  description:
    "Your digital identity. Tap, scan, or share your Namma Info card to connect instantly.",
  icons: {
    icon: [
      { url: "/favicon.ico", sizes: "any" },
      { url: "/icons/favicon-32.png", type: "image/png", sizes: "32x32" },
      { url: "/icons/icon-192.png", type: "image/png", sizes: "192x192" },
    ],
    apple: [{ url: "/icons/apple-touch-icon.png", sizes: "180x180" }],
  },
  // Google Search Console ownership: <meta name="google-site-verification">
  verification: {
    google: "jhDHO30USX4F0ePnzvH4BLSjXUevOKzkg6XK2APGVcw",
  },
};

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#FFFFFF" },
    { media: "(prefers-color-scheme: dark)", color: "#0A0A0A" },
  ],
  // Declares that the site supports both schemes natively, so mobile
  // browsers don't apply their own forced/auto dark mode on top of it.
  colorScheme: "light dark",
  width: "device-width",
  initialScale: 1,
  maximumScale: 1,
  viewportFit: "cover",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html
      lang="en"
      suppressHydrationWarning
      className={`${spaceGrotesk.variable} ${inter.variable} ${jetbrainsMono.variable}`}
    >
      <head>
        {/* Inline script: applies the saved light/dark/system choice AND
            the saved colour theme before first paint, so there's no flash
            and no half-applied theme while JS loads. */}
        <script
          dangerouslySetInnerHTML={{
            __html: `
              (function() {
                try {
                  var THEMES = ${themeBootstrapJson};
                  var pref = localStorage.getItem('theme');
                  var dark = pref === 'dark' || ((pref !== 'light') && window.matchMedia('(prefers-color-scheme: dark)').matches);
                  var root = document.documentElement;
                  if (dark) root.classList.add('dark');
                  root.style.colorScheme = dark ? 'dark' : 'light';
                  var t = THEMES[localStorage.getItem('colorTheme') || 'default'] || THEMES['default'];
                  var vars = t[dark ? 'dark' : 'light'];
                  for (var k in vars) root.style.setProperty(k, vars[k]);
                } catch(e) {}
              })();
            `,
          }}
        />

        {/* Microsoft Clarity */}
        <script
          type="text/javascript"
          dangerouslySetInnerHTML={{
            __html: `(function(c,l,a,r,i,t,y){c[a]=c[a]||function(){(c[a].q=c[a].q||[]).push(arguments)};t=l.createElement(r);t.async=1;t.src="https://www.clarity.ms/tag/"+i;y=l.getElementsByTagName(r)[0];y.parentNode.insertBefore(t,y);})(window,document,"clarity","script","${CLARITY_ID}");`,
          }}
        />

        {/* Google Tag Manager. The gtm.start event is what makes GTM's
            "All Pages" (page view) triggers fire. */}
        <script
          dangerouslySetInnerHTML={{
            __html: `window.dataLayer=window.dataLayer||[];function gtag(){dataLayer.push(arguments);}gtag('js',new Date());dataLayer.push({'gtm.start':new Date().getTime(),event:'gtm.js'});`,
          }}
        />
        <script async src={`https://www.googletagmanager.com/gtm.js?id=${GTM_ID}`} />
      </head>
      <body className="min-h-dvh bg-[var(--background)] font-body text-[var(--foreground)] antialiased">
        {/* Google Tag Manager (no JavaScript) */}
        <noscript>
          <iframe
            src={`https://www.googletagmanager.com/ns.html?id=${GTM_ID}`}
            height="0"
            width="0"
            style={{ display: "none", visibility: "hidden" }}
          />
        </noscript>
        <ThemeProvider>{children}</ThemeProvider>
      </body>
    </html>
  );
}

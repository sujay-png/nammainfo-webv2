import localFont from "next/font/local";
import LandingNav from "./landing-nav";
import Hero from "./hero";
import TapStory from "./tap-story";
import BusinessMarquee from "./business-marquee";
import FeatureList from "./feature-list";
import ReprintFlip from "./reprint-flip";
import Faq from "./faq";
import SiteFooter from "./site-footer";
import s from "./landing.module.css";

const bricolage = localFont({
  src: "../fonts/bricolage-grotesque.woff2",
  weight: "400 800",
  variable: "--font-lp-display",
  display: "swap",
});

const caveat = localFont({
  src: "../fonts/caveat-600.woff2",
  weight: "600",
  variable: "--font-lp-hand",
  display: "swap",
});

const kannada = localFont({
  src: "../fonts/noto-sans-kannada-800.woff2",
  weight: "800",
  variable: "--font-lp-kannada",
  display: "swap",
});

/** nammainfo.in — the public home page. */
export default function LandingPage() {
  return (
    <div className={`${s.root} ${bricolage.variable} ${caveat.variable} ${kannada.variable}`}>
      <LandingNav />
      <main>
        <Hero />
        <TapStory />
        <BusinessMarquee />
        <FeatureList />
        <ReprintFlip />
        <Faq />
      </main>
      <SiteFooter />
    </div>
  );
}

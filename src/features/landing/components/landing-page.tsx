import { Bricolage_Grotesque, Caveat, Noto_Sans_Kannada } from "next/font/google";
import LandingNav from "./landing-nav";
import Hero from "./hero";
import TapStory from "./tap-story";
import BusinessMarquee from "./business-marquee";
import FeatureList from "./feature-list";
import ReprintFlip from "./reprint-flip";
import Faq from "./faq";
import SiteFooter from "./site-footer";
import s from "./landing.module.css";

const bricolage = Bricolage_Grotesque({
  subsets: ["latin"],
  weight: ["400", "600", "700", "800"],
  variable: "--font-lp-display",
  display: "swap",
});

const caveat = Caveat({
  subsets: ["latin"],
  weight: ["600"],
  variable: "--font-lp-hand",
  display: "swap",
});

const kannada = Noto_Sans_Kannada({
  subsets: ["kannada"],
  weight: ["800"],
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

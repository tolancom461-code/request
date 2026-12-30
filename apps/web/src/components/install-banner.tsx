import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ScopeDialog } from "./foundation";
import { retryImage } from "./image-fallback";
import { resolveLocale } from "../theme";

type InstallEvent = Event & { prompt(): Promise<void>; userChoice: Promise<{ outcome: "accepted" | "dismissed" }> };
type Device = Navigator & {
  standalone?: boolean;
  getInstalledRelatedApps?: () => Promise<{ platform: string }[]>;
};

const labels = {
  ar: {
    title: "ثبّت تطبيق روم على جهازك", install: "تثبيت الآن",
    ios: "افتح الموقع في Safari واضغط على مشاركة، ثم «إضافة إلى الشاشة الرئيسية». فعّل «فتح كتطبيق ويب» إذا ظهر، ثم اضغط على «إضافة».",
    mac: "في Safari افتح قائمة «ملف» واختر «إضافة إلى Dock»، ثم «إضافة». في Chrome ابحث عن رمز التثبيت في شريط العنوان.",
    android: "افتح الموقع في Chrome. من قائمة ⋮ اختر «إضافة إلى الشاشة الرئيسية» ثم «تثبيت التطبيق» أو «تثبيت».",
    other: "افتح الموقع في Chrome أو Edge وابحث عن رمز التثبيت في شريط العنوان أو خيار تثبيت التطبيق في قائمة المتصفح. إذا لم يظهر، تحقّق من قائمة التطبيقات المثبّتة أو جرّب متصفحًا آخر.",
  },
  en: {
    title: "Install ROM on your device", install: "Install now",
    ios: "In Safari, tap Share and select Add to Home Screen. Turn on Open as Web App if shown, then tap Add.",
    mac: "In Safari choose File → Add to Dock, then Add. In Chrome look for the install icon in the address bar.",
    android: "Open this site in Chrome. Tap ⋮, then Add to Home screen and Install app or Install.",
    other: "Open this site in Chrome or Edge. Look for the install icon in the address bar or Install app in the browser menu. If unavailable, check installed apps or try another browser.",
  },
  ur: {
    title: "اپنے آلے پر روم انسٹال کریں", install: "ابھی انسٹال کریں",
    ios: "Safari میں شیئر دبائیں اور ہوم اسکرین پر شامل کریں منتخب کریں۔ اگر Open as Web App نظر آئے تو اسے فعال کریں، پھر Add دبائیں۔",
    mac: "Safari میں File سے Add to Dock منتخب کریں اور Add دبائیں۔ Chrome میں ایڈریس بار میں انسٹال کا نشان دیکھیں۔",
    android: "Chrome میں یہ سائٹ کھولیں۔ ⋮ سے ہوم اسکرین پر شامل کریں منتخب کریں اور پھر انسٹال دبائیں۔",
    other: "Chrome یا Edge کی ایڈریس بار میں انسٹال کا نشان یا مینو میں انسٹال کا اختیار دیکھیں۔ اگر نظر نہ آئے تو انسٹال شدہ ایپس دیکھیں یا دوسرا براؤزر آزمائیں۔",
  },
};

function platform(device: Device) {
  if (/iPhone|iPad|iPod/.test(device.userAgent) || (/Mac/.test(device.userAgent) && device.maxTouchPoints > 1)) return "ios";
  if (/Mac/.test(device.userAgent)) return "mac";
  return /Android/.test(device.userAgent) ? "android" : "other";
}

export function InstallBanner() {
  const { t, i18n } = useTranslation();
  const copy = labels[resolveLocale(i18n.language)];
  const device: Device = navigator;
  const [hidden, setHidden] = useState(true);
  const [guide, setGuide] = useState(false);
  const [busy, setBusy] = useState(false);
  const bar = useRef<HTMLButtonElement>(null);
  const pending = useRef<InstallEvent | null>(null);

  useEffect(() => {
    const mode = window.matchMedia("(display-mode: standalone), (display-mode: window-controls-overlay), (display-mode: minimal-ui)");
    let revision = 0;
    const key = "rom.pwa.installed";
    let installedHere = false;
    try { installedHere = localStorage.getItem(key) === "1"; } catch { /* Storage is optional. */ }
    function remember(value: boolean) {
      installedHere = value;
      try {
        if (value) localStorage.setItem(key, "1");
        else localStorage.removeItem(key);
      } catch { /* Private browsing can block storage. */ }
    }
    const standalone = () => device.standalone || mode.matches;
    function installed() {
      revision++;
      remember(true);
      pending.current = null;
      setGuide(false);
      setHidden(true);
    }
    function available(event: Event) {
      if (standalone()) return;
      event.preventDefault();
      revision++;
      remember(false);
      pending.current = event as InstallEvent;
      setGuide(false);
      setHidden(false);
    }
    async function check() {
      const current = ++revision;
      if (standalone()) { setHidden(true); setGuide(false); return; }
      try {
        const apps = await device.getInstalledRelatedApps?.();
        if (current !== revision) return;
        const found = apps?.some(app => app.platform === "webapp") ?? installedHere;
        if (apps && installedHere !== found) remember(found);
        if (found) { pending.current = null; setGuide(false); }
        setHidden(found);
      } catch {
        if (current === revision) setHidden(installedHere);
      }
    }
    function resume() { if (!document.hidden) void check(); }
    document.addEventListener("visibilitychange", resume);
    window.addEventListener("beforeinstallprompt", available);
    window.addEventListener("appinstalled", installed);
    window.addEventListener("pageshow", check);
    window.addEventListener("focus", check);
    mode.addEventListener("change", check);
    void check();
    return () => {
      revision++;
      document.removeEventListener("visibilitychange", resume);
      window.removeEventListener("beforeinstallprompt", available);
      window.removeEventListener("appinstalled", installed);
      window.removeEventListener("pageshow", check);
      window.removeEventListener("focus", check);
      mode.removeEventListener("change", check);
    };
  }, [device]);

  useLayoutEffect(() => {
    const element = bar.current;
    if (!element) return;
    const root = document.documentElement.style;
    const resize = () => root.setProperty("--install-height", element.offsetHeight + "px");
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(element);
    return () => { observer.disconnect(); root.removeProperty("--install-height"); };
  }, [hidden]);

  async function install() {
    const event = pending.current;
    if (!event) { setGuide(true); return; }
    pending.current = null;
    setBusy(true);
    try {
      await event.prompt();
      await event.userChoice;
      // Only appinstalled or a device check confirms installation.
    } catch { setGuide(true); }
    finally { setBusy(false); }
  }

  if (hidden) return null;
  return <>
    <button className="rom-install" ref={bar} type="button" disabled={busy} onClick={install}>
      <img width="34" height="34" alt="" src="/rom-192.webp" onError={e=>retryImage(e.currentTarget,"/rom-192.png")} />
      <span>{copy.title}</span>
      <strong>{copy.install}</strong>
    </button>
    {guide && <ScopeDialog open onClose={() => setGuide(false)} closeLabel={t("close")} title={copy.title} description={copy[platform(device)]} />}
  </>;
}

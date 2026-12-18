"use client";
import { useEffect, useState } from "react";

declare global { interface Window { Telegram?: { WebApp?: { initData?: string; ready: () => void; expand: () => void } } } }
export default function LaunchPage() {
  const [message, setMessage] = useState("Loading Telegram sign-in…");
  useEffect(() => {
    let cancelled = false;
    const authenticate = async () => {
      const webApp = window.Telegram?.WebApp;
      if (!webApp?.initData) { if (!cancelled) setMessage("Open this page from the bot's Telegram Mini App button. Your Telegram identity can only be verified inside Telegram."); return; }
      webApp.ready(); webApp.expand();
      try {
        const response = await fetch("/api/telegram-auth", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ initData: webApp.initData }) });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "Sign-in failed.");
        if (!cancelled) window.location.replace("/dashboard");
      } catch (error) { if (!cancelled) setMessage(error instanceof Error ? error.message : "Unable to sign in."); }
    };
    const existing = window.Telegram?.WebApp;
    if (existing) { void authenticate(); return () => { cancelled = true; }; }
    const script = document.createElement("script");
    script.src = "https://telegram.org/js/telegram-web-app.js"; script.async = true;
    script.onload = () => { void authenticate(); };
    script.onerror = () => { if (!cancelled) setMessage("Telegram sign-in could not load. Reopen this page inside Telegram."); };
    document.head.appendChild(script);
    return () => { cancelled = true; };
  }, []);
  return <main className="auth-wrap"><div className="auth-card"><div className="mark">𓆤</div><p className="eyebrow">SECURE TELEGRAM ACCESS</p><h1>THE HELLBORN<br/><i>EMPIRE</i></h1><p className="muted">{message}</p><a className="text-link" href="/">RETURN TO HOME</a></div></main>;
}

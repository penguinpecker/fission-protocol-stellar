"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { useWallet } from "@/lib/wallet";

function shortAddr(addr: string): string {
  return addr.slice(0, 5) + "…" + addr.slice(-4);
}

export function Nav() {
  const pathname = usePathname() ?? "/";
  const { address, mode, xlmBalance, openPicker, disconnect } = useWallet();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [copiedAddr, setCopiedAddr] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);

  const isActive = (href: string) => {
    if (href === "/") return pathname === "/";
    return pathname === href || pathname.startsWith(`${href}/`);
  };

  useEffect(() => {
    setMobileOpen(false);
    setMenuOpen(false);
  }, [pathname]);

  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setMenuOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMenuOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [menuOpen]);

  const copyAccount = async () => {
    if (!address) return;
    let ok = false;
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(address);
        ok = true;
      }
    } catch {
      // fallback below
    }
    if (!ok) {
      try {
        const ta = document.createElement("textarea");
        ta.value = address;
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        document.execCommand("copy");
        document.body.removeChild(ta);
        ok = true;
      } catch {
        // ignore
      }
    }
    if (ok) {
      setCopiedAddr(true);
      setTimeout(() => setCopiedAddr(false), 1800);
    }
  };

  return (
    <nav className="sticky top-0 z-50 border-b border-border bg-black/65 backdrop-blur-[14px]">
      <div className="mx-auto flex h-[60px] max-w-[1440px] items-center justify-between gap-3 px-4 sm:gap-6 sm:px-6 md:px-7">
        <Link href="/" className="flex items-center gap-2 font-semibold tracking-[0.02em] sm:gap-3">
          <BrandOrbitLogo />
          <span className="text-[14.5px] leading-none text-text">
            FISSION
            <span className="mt-px hidden font-mono text-[10px] uppercase tracking-[0.18em] text-textDim sm:block">
              PROTOCOL · STELLAR
            </span>
          </span>
        </Link>

        <div className="hidden items-center gap-1 md:flex">
          <NavLink href="/" active={isActive("/")}>Home</NavLink>
          <NavLink href="/markets" active={isActive("/markets")}>Markets</NavLink>
          <NavLink href="/vault" active={isActive("/vault")}>Private Vault</NavLink>
          <NavLink href="/whitepaper" active={isActive("/whitepaper")}>Whitepaper</NavLink>
        </div>

        <div className="flex flex-shrink-0 items-center gap-1.5 sm:gap-2.5">
          <span className="hidden items-center gap-2 rounded-[2px] border border-border px-2.5 py-1.5 font-mono text-[11px] text-textSec sm:inline-flex">
            <span className="term-pulse-dot inline-block size-[6px] rounded-full bg-accent" />
            STELLAR · P30
          </span>

          {address ? (
            <div className="relative" ref={menuRef}>
              <button
                type="button"
                onClick={() => setMenuOpen((o) => !o)}
                className="inline-flex items-center gap-1.5 rounded-[2px] border border-borderHover bg-white/[0.04] px-3 py-2 font-mono text-[12px] text-text transition hover:bg-white/[0.07]"
              >
                <span className="size-[5px] rounded-full bg-success" />
                {shortAddr(address)}
                <span className="hidden text-textDim sm:inline">· {xlmBalance} XLM</span>
              </button>

              {menuOpen && (
                <div className="absolute right-0 top-[calc(100%+6px)] z-50 w-[250px] overflow-hidden rounded-[4px] border border-border bg-bgCard shadow-2xl">
                  <div className="border-b border-border px-3.5 py-3">
                    <div className="font-mono text-[9.5px] uppercase tracking-[1.6px] text-textDim">
                      {mode === "session" ? "Testnet Session Wallet" : "Freighter Wallet"}
                    </div>
                    <div className="mt-1.5 break-all font-mono text-[11px] leading-snug text-text">
                      {address}
                    </div>
                    <div className="mt-1.5 font-mono text-[11px] text-success">
                      {xlmBalance} XLM (Testnet)
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={copyAccount}
                    className="flex w-full items-center justify-between px-3.5 py-2.5 text-left font-mono text-[11px] text-textSec transition hover:bg-white/[0.05]"
                  >
                    <span>{copiedAddr ? "Copied address!" : "Copy Stellar address"}</span>
                  </button>
                  <a
                    href={`https://stellar.expert/explorer/testnet/account/${address}`}
                    target="_blank"
                    rel="noreferrer"
                    className="block w-full px-3.5 py-2.5 text-left font-mono text-[11px] text-textSec transition hover:bg-white/[0.05]"
                  >
                    View on Stellar Expert ↗
                  </a>
                  <button
                    type="button"
                    onClick={disconnect}
                    className="block w-full border-t border-border px-3.5 py-2.5 text-left font-mono text-[11px] text-error transition hover:bg-error/10"
                  >
                    Disconnect
                  </button>
                </div>
              )}
            </div>
          ) : (
            <button
              type="button"
              onClick={openPicker}
              className="rounded-[2px] border border-white bg-white px-3.5 py-2 font-mono text-[11.5px] font-medium text-black transition hover:bg-white/90"
            >
              Connect Wallet
            </button>
          )}

          <button
            type="button"
            onClick={() => setMobileOpen((o) => !o)}
            aria-label="Menu"
            className="inline-flex size-9 items-center justify-center rounded-[2px] border border-border text-textSec md:hidden"
          >
            <svg viewBox="0 0 20 20" className="size-4" fill="none" stroke="currentColor" strokeWidth="1.6">
              {mobileOpen ? (
                <path d="M5 5l10 10M15 5L5 15" strokeLinecap="round" />
              ) : (
                <path d="M3 6h14M3 10h14M3 14h14" strokeLinecap="round" />
              )}
            </svg>
          </button>
        </div>
      </div>

      {mobileOpen && (
        <div className="border-t border-border bg-bgCard px-4 py-3 md:hidden">
          <div className="flex flex-col gap-1">
            <MobileNavLink href="/" active={isActive("/")}>Home</MobileNavLink>
            <MobileNavLink href="/markets" active={isActive("/markets")}>Markets</MobileNavLink>
            <MobileNavLink href="/vault" active={isActive("/vault")}>Private Vault</MobileNavLink>
            <MobileNavLink href="/whitepaper" active={isActive("/whitepaper")}>Whitepaper</MobileNavLink>
          </div>
        </div>
      )}
    </nav>
  );
}

function NavLink({ href, active, children }: { href: string; active?: boolean; children: React.ReactNode }) {
  const base = "rounded-[2px] border px-3.5 py-1.5 text-[13px] transition";
  const idle = "border-transparent text-textSec hover:bg-white/[0.04] hover:text-white";
  const on = "border-borderHover bg-white/[0.06] text-white";
  return (
    <Link href={href} className={`${base} ${active ? on : idle}`}>
      {children}
    </Link>
  );
}

function MobileNavLink({ href, active, children }: { href: string; active?: boolean; children: React.ReactNode }) {
  const base = "rounded-[2px] border px-3 py-2.5 text-[14px] transition";
  const idle = "border-transparent text-textSec hover:bg-white/[0.04] hover:text-white";
  const on = "border-borderHover bg-white/[0.06] text-white";
  return (
    <Link href={href} className={`${base} ${active ? on : idle}`}>
      {children}
    </Link>
  );
}

function BrandOrbitLogo() {
  return (
    <span className="relative inline-block size-[30px] flex-shrink-0">
      <svg viewBox="0 0 64 64" className="block size-full">
        <g style={{ transformOrigin: "center", animation: "termSpin 12s linear infinite" }}>
          <ellipse cx="32" cy="32" rx="26" ry="9" fill="none" stroke="#fff" strokeWidth="1.4" />
        </g>
        <g style={{ transformOrigin: "center", animation: "termSpin 9s linear infinite" }}>
          <ellipse cx="32" cy="32" rx="26" ry="9" fill="none" stroke="#fff" strokeWidth="1.2" opacity="0.75" transform="rotate(60 32 32)" />
        </g>
        <g style={{ transformOrigin: "center", animation: "termSpin 9s linear infinite reverse" }}>
          <ellipse cx="32" cy="32" rx="26" ry="9" fill="none" stroke="#fff" strokeWidth="1.2" opacity="0.55" transform="rotate(120 32 32)" />
        </g>
        <circle cx="32" cy="32" r="3" fill="#fff" style={{ animation: "termNucleus 2.4s ease-in-out infinite" }} />
      </svg>
      <style>{`
        @keyframes termSpin { from { transform: rotate(0); } to { transform: rotate(360deg); } }
        @keyframes termNucleus { 0%, 100% { opacity: 0.85; } 50% { opacity: 1; } }
      `}</style>
    </span>
  );
}

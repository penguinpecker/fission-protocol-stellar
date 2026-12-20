"use client";

import React, { createContext, useCallback, useContext, useEffect, useState } from "react";
import * as StellarSdk from "@stellar/stellar-sdk";

const SESSION_KEY_STORAGE = "fission_stellar_testnet_session_secret_v1";
const RPC_URL = "https://soroban-testnet.stellar.org";
const HORIZON_URL = "https://horizon-testnet.stellar.org";
const FRIENDBOT_URL = "https://friendbot.stellar.org";

export type WalletMode = "freighter" | "session" | null;

interface WalletContextValue {
  address: string | null;
  mode: WalletMode;
  xlmBalance: string;
  isConnecting: boolean;
  error: string | null;
  pickerOpen: boolean;
  openPicker: () => void;
  closePicker: () => void;
  connectFreighter: () => Promise<void>;
  connectSessionWallet: () => Promise<void>;
  disconnect: () => void;
  signTx: (xdr: string) => Promise<string>;
  refreshBalance: () => Promise<void>;
}

const WalletContext = createContext<WalletContextValue | null>(null);

export function WalletProvider({ children }: { children: React.ReactNode }) {
  const [address, setAddress] = useState<string | null>(null);
  const [mode, setMode] = useState<WalletMode>(null);
  const [xlmBalance, setXlmBalance] = useState<string>("0");
  const [isConnecting, setIsConnecting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);

  const refreshBalance = useCallback(async (addrOverride?: string) => {
    const target = addrOverride ?? address;
    if (!target) {
      setXlmBalance("0");
      return;
    }
    try {
      const res = await fetch(`${HORIZON_URL}/accounts/${target}`);
      if (!res.ok) {
        setXlmBalance("0");
        return;
      }
      const data = await res.json();
      const native = (data.balances ?? []).find((b: { asset_type: string }) => b.asset_type === "native");
      setXlmBalance(native ? Number(native.balance).toFixed(2) : "0");
    } catch {
      // ignore transient rpc hiccup
    }
  }, [address]);

  // Restore saved session wallet automatically on reload
  useEffect(() => {
    if (typeof window === "undefined") return;
    const savedSecret = localStorage.getItem(SESSION_KEY_STORAGE);
    if (savedSecret) {
      try {
        const kp = StellarSdk.Keypair.fromSecret(savedSecret);
        setAddress(kp.publicKey());
        setMode("session");
        refreshBalance(kp.publicKey());
      } catch {
        localStorage.removeItem(SESSION_KEY_STORAGE);
      }
    }
  }, [refreshBalance]);

  const connectFreighter = useCallback(async () => {
    setIsConnecting(true);
    setError(null);
    try {
      const freighter = await import("@stellar/freighter-api");
      const withTimeout = <T,>(p: Promise<T>, ms: number, msg: string) =>
        Promise.race<T>([
          p,
          new Promise<T>((_, reject) => setTimeout(() => reject(new Error(msg)), ms)),
        ]);

      const conn = await withTimeout(
        freighter.isConnected(),
        2500,
        "Freighter extension not detected. Install Freighter or use Instant Testnet Wallet."
      );
      if (!conn || !conn.isConnected || conn.error) {
        throw new Error(
          "Freighter browser extension not detected. Install Freighter or use 1-Click Instant Testnet Wallet."
        );
      }

      const access = await withTimeout(
        freighter.requestAccess(),
        20000,
        "Freighter authorization timed out. Unlock Freighter and try again."
      );
      if (access.error) {
        throw new Error(typeof access.error === "string" ? access.error : "Freighter rejected access");
      }
      if (!access.address) {
        throw new Error("Freighter did not return a Stellar address. Unlock Freighter on Testnet.");
      }
      setAddress(access.address);
      setMode("freighter");
      setPickerOpen(false);
      await refreshBalance(access.address);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to connect Freighter");
    } finally {
      setIsConnecting(false);
    }
  }, [refreshBalance]);

  const connectSessionWallet = useCallback(async () => {
    setIsConnecting(true);
    setError(null);
    try {
      let secret = localStorage.getItem(SESSION_KEY_STORAGE);
      let kp: StellarSdk.Keypair;
      let isNew = false;
      if (secret) {
        kp = StellarSdk.Keypair.fromSecret(secret);
      } else {
        kp = StellarSdk.Keypair.random();
        secret = kp.secret();
        localStorage.setItem(SESSION_KEY_STORAGE, secret);
        isNew = true;
      }
      const pub = kp.publicKey();
      // Fund new keypairs directly via Friendbot (avoids browser 404 on Horizon check)
      let needsFund = isNew;
      if (!needsFund) {
        const check = await fetch(`${HORIZON_URL}/accounts/${pub}`);
        needsFund = !check.ok;
      }
      if (needsFund) {
        const fb = await fetch(`${FRIENDBOT_URL}?addr=${encodeURIComponent(pub)}`);
        if (!fb.ok) {
          const txt = await fb.text();
          if (!txt.includes("createAccountAlreadyExist")) {
            throw new Error(`Friendbot funding failed (${fb.status})`);
          }
        }
      }
      setAddress(pub);
      setMode("session");
      setPickerOpen(false);
      await refreshBalance(pub);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to initialize Testnet wallet");
    } finally {
      setIsConnecting(false);
    }
  }, [refreshBalance]);

  const disconnect = useCallback(() => {
    setAddress(null);
    setMode(null);
    setXlmBalance("0");
    localStorage.removeItem(SESSION_KEY_STORAGE);
  }, []);

  const signTx = useCallback(
    async (xdr: string): Promise<string> => {
      if (mode === "session") {
        const secret = localStorage.getItem(SESSION_KEY_STORAGE);
        if (!secret) throw new Error("Session wallet key missing");
        const kp = StellarSdk.Keypair.fromSecret(secret);
        const tx = StellarSdk.TransactionBuilder.fromXDR(xdr, StellarSdk.Networks.TESTNET);
        tx.sign(kp);
        return tx.toXDR();
      }
      if (mode === "freighter") {
        const freighter = await import("@stellar/freighter-api");
        const res = await freighter.signTransaction(xdr, {
          networkPassphrase: StellarSdk.Networks.TESTNET,
        });
        if (res.error || !res.signedTxXdr) {
          throw new Error(typeof res.error === "string" ? res.error : "Freighter signing rejected");
        }
        return res.signedTxXdr;
      }
      throw new Error("Connect a wallet first");
    },
    [mode]
  );

  return (
    <WalletContext.Provider
      value={{
        address,
        mode,
        xlmBalance,
        isConnecting,
        error,
        pickerOpen,
        openPicker: () => {
          setError(null);
          setPickerOpen(true);
        },
        closePicker: () => setPickerOpen(false),
        connectFreighter,
        connectSessionWallet,
        disconnect,
        signTx,
        refreshBalance: () => refreshBalance(),
      }}
    >
      {children}
      {pickerOpen && <WalletPickerModal />}
    </WalletContext.Provider>
  );
}

export function useWallet() {
  const ctx = useContext(WalletContext);
  if (!ctx) throw new Error("useWallet must be used inside WalletProvider");
  return ctx;
}

function WalletPickerModal() {
  const { closePicker, connectFreighter, connectSessionWallet, isConnecting, error } = useWallet();

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") closePicker();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [closePicker]);

  return (
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
      onClick={closePicker}
    >
      <div
        className="w-full max-w-[440px] rounded-2xl border border-borderHover bg-bgCard p-6 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between">
          <div>
            <div className="font-mono text-[10px] uppercase tracking-[2px] text-textDim">
              Stellar Testnet · Protocol 30
            </div>
            <h2 className="mt-1 text-[19px] font-semibold text-text">Connect wallet</h2>
          </div>
          <button
            type="button"
            onClick={closePicker}
            className="rounded-lg border border-border px-2.5 py-1 font-mono text-[11px] text-textDim hover:border-borderHover hover:text-text"
          >
            ESC
          </button>
        </div>

        <p className="mt-3 text-[13px] leading-relaxed text-textSec">
          Sign real Soroban yield swaps and BN254 Groth16 privacy proofs on Stellar Testnet.
        </p>

        <div className="mt-5 flex flex-col gap-3">
          <button
            type="button"
            disabled={isConnecting}
            onClick={connectSessionWallet}
            className="flex items-start justify-between rounded-xl border border-accent/40 bg-accent/[0.06] p-4 text-left transition hover:border-accent hover:bg-accent/[0.11] disabled:opacity-50"
          >
            <div>
              <div className="flex items-center gap-2 text-[14.5px] font-semibold text-text">
                Instant Testnet Wallet
                <span className="rounded bg-success/15 px-1.5 py-0.5 font-mono text-[9.5px] uppercase tracking-[1px] text-success">
                  1-Click · Friendbot
                </span>
              </div>
              <p className="mt-1 text-[12px] text-textSec">
                Generates a browser Ed25519 keypair and auto-funds 10,000 Testnet XLM for instant live on-chain ZK proofs.
              </p>
            </div>
          </button>

          <button
            type="button"
            disabled={isConnecting}
            onClick={connectFreighter}
            className="flex items-start justify-between rounded-xl border border-border bg-bgElevated p-4 text-left transition hover:border-borderHover hover:bg-white/[0.04] disabled:opacity-50"
          >
            <div>
              <div className="text-[14.5px] font-semibold text-text">Freighter Wallet</div>
              <p className="mt-1 text-[12px] text-textSec">
                Connect the official Stellar browser extension on Testnet.
              </p>
            </div>
          </button>
        </div>

        {isConnecting && (
          <div className="mt-4 flex items-center gap-2 font-mono text-[12px] text-accent">
            <span className="term-pulse-dot inline-block size-2 rounded-full bg-accent" />
            Connecting & funding on Stellar Testnet...
          </div>
        )}

        {error && (
          <div className="mt-4 rounded-lg border border-error/30 bg-error/10 px-3.5 py-2.5 font-mono text-[11.5px] text-error">
            {error}
          </div>
        )}

        <div className="mt-5 border-t border-border pt-3 font-mono text-[10.5px] text-textDim">
          RPC: {RPC_URL}
        </div>
      </div>
    </div>
  );
}

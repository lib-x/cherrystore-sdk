import * as React from "react";

export type PackageIdentity = {
  id: string;
  tier: number;
  label: string;
  banner?: string | null;
};
const palettes = ["jade", "ocean", "amber", "iris", "rose", "slate"];
export function packageTheme(tier: number, sku?: PackageIdentity) {
  const fallback = palettes[tier - 1] ?? "slate";
  if (!sku || sku.tier !== tier || typeof sku.id !== "string") return fallback;
  if (sku.banner && palettes.includes(sku.banner)) return sku.banner;
  if (sku.id.endsWith(`-${tier}`)) return fallback;
  let hash = 2166136261;
  for (const c of sku.id) hash = Math.imul(hash ^ c.charCodeAt(0), 16777619);
  return palettes[(hash >>> 0) % palettes.length] ?? fallback;
}
export type BannerProps = {
  tier: number;
  title: string;
  sku?: PackageIdentity;
  children?: React.ReactNode;
};
/** Presentation only. Tier and permissions always come from local verification. */
export function LicenseBanner({ tier, title, sku, children }: BannerProps) {
  const custom =
    sku?.tier === tier && typeof sku.label === "string"
      ? sku.label.split(" · ").slice(1).join(" · ")
      : "";
  return (
    <div className="cherry-banner" data-theme={packageTheme(tier, sku)}>
      <svg
        width="34"
        height="34"
        viewBox="0 0 36 36"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinejoin="round"
        strokeLinecap="round"
        aria-hidden="true"
      >
        {tier === 3 ? (
          <path d="m5 11 7 5 6-10 6 10 7-5-3 14H8zM10 29h16M18 17v3" />
        ) : tier === 2 ? (
          <path d="m18 4 12 5v8q-1 9-12 15Q7 26 6 17V9zM12 17l4 4 8-8" />
        ) : (
          <path d="M7 26C1 9 20 10 29 5c1 17-7 27-20 22M6 31l15-15" />
        )}
      </svg>
      <div>
        <b>{custom || title}</b>
        {custom && <small>{title}</small>}
      </div>
      {children && <div className="cherry-meta">{children}</div>}
    </div>
  );
}
export type UpdateActions = {
  en: boolean;
  online: boolean;
  checkUpdate?: () => Promise<unknown>;
  applyUpdate?: (ticket: string) => Promise<unknown>;
};
type Notice = {
  banner?: PackageIdentity;
  update?: {
    ticket: string;
    added: { id: number; name: string }[];
    message?: string;
  };
};
/** Key this component by installation identity; callbacks must use an authenticated host API. */
export function LicenseUpdateNotice({
  en,
  online,
  checkUpdate,
  applyUpdate,
  tier,
  title,
  children,
}: UpdateActions & Partial<BannerProps>) {
  const [notice, set] = React.useState<Notice>();
  const [state, change] = React.useState<
    "ready" | "checking" | "applying" | "error" | "done" | "current" | "later"
  >("ready");
  const actions = React.useRef({ checkUpdate, applyUpdate });
  actions.current = { checkUpdate, applyUpdate };
  const enabled = !!checkUpdate && !!applyUpdate;
  const seq = React.useRef(0);
  const t = (zh: string, us: string) => (en ? us : zh);
  async function check(automatic = false) {
    const id = ++seq.current;
    change("checking");
    try {
      const data = (await actions.current.checkUpdate?.()) as Notice;
      if (id !== seq.current) return;
      if (
        !data ||
        typeof data !== "object" ||
        (data.update?.message != null &&
          typeof data.update.message !== "string") ||
        (data.update &&
          (!Array.isArray(data.update.added) ||
            !data.update.added.every((s) => typeof s?.name === "string") ||
            !/^[a-f0-9]{64}$/.test(data.update.ticket)))
      )
        throw Error();
      set(data);
      change(data.update || automatic ? "ready" : "current");
    } catch {
      if (id === seq.current) change(automatic ? "ready" : "error");
    }
  }
  React.useEffect(() => {
    set(undefined);
    change("ready");
    const mounted = seq.current;
    const timer =
      online && enabled
        ? setTimeout(() => {
            if (mounted === seq.current) void check(true);
          }, 350)
        : undefined;
    return () => {
      clearTimeout(timer);
      ++seq.current;
    };
  }, [online, enabled, tier]);
  const update = notice?.update;
  const busy = state === "checking" || state === "applying";
  async function apply() {
    if (!update || !applyUpdate || busy) return;
    const id = ++seq.current;
    change("applying");
    try {
      await applyUpdate(update.ticket);
      if (id === seq.current) change("done");
    } catch {
      if (id === seq.current) change("error");
    }
  }
  return (
    <>
      {title && tier && (
        <LicenseBanner tier={tier} title={title} sku={notice?.banner}>
          {children}
        </LicenseBanner>
      )}
      {enabled && (
        <div className="cherry-update" aria-busy={busy}>
          <span role="status">
            {state === "done"
              ? t(
                  "授权已更新，原到期日不变。",
                  "License updated. Expiry unchanged.",
                )
              : state === "current"
                ? t("暂无可领取的功能。", "No feature updates available.")
                : state === "error"
                  ? t(
                      "更新未确认，请重新检查。",
                      "Update not confirmed. Check again.",
                    )
                  : null}
          </span>
          {update && !["later", "done", "error"].includes(state) ? (
            <>
              <b>{t("可免费更新授权", "Free license update")}</b>
              <span>
                {t("新增：", "New: ")}
                {update.added.map((s) => s.name).join(en ? ", " : "、")}
                {t(
                  "。不改变版本和到期日。",
                  ". Edition and expiry stay the same.",
                )}
              </span>
              {update.message && <span>{update.message}</span>}
              <div>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void apply()}
                >
                  {busy
                    ? t("更新中…", "Updating…")
                    : t("立即更新", "Update now")}
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => change("later")}
                >
                  {t("稍后", "Later")}
                </button>
              </div>
            </>
          ) : (
            state !== "done" && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void check()}
              >
                {busy
                  ? t("正在检查…", "Checking…")
                  : online
                    ? t("检查授权更新", "Check license updates")
                    : t("联网检查离线授权更新", "Check offline license online")}
              </button>
            )
          )}
          {!online && state !== "done" && (
            <small>
              {t(
                "检查时将向商店发送当前证书及绑定域名。",
                "Checking sends the current certificate and bound host to the store.",
              )}
            </small>
          )}
        </div>
      )}
    </>
  );
}

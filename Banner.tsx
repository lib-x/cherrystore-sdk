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
type Feature = { id: number; name: string };
export type UpdateActions = {
  en: boolean;
  online: boolean;
  /** The user can approve this single addition before an explicit check. */
  feature?: Feature;
  checkUpdate?: () => Promise<unknown>;
  applyUpdate?: (ticket: string, expected: number[]) => Promise<unknown>;
};
type Offer = { ticket: string; added: Feature[]; message?: string };
type Notice = {
  banner?: PackageIdentity;
  status?:
    | "disabled"
    | "pickup"
    | "current"
    | "available"
    | "restricted"
    | "unmatched";
  missing?: number[];
  update?: Offer;
};
const slot = (id: number) => Number.isInteger(id) && id > 0 && id <= 65535;
function readNotice(raw: unknown): Notice {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw Error();
  const data = raw as Notice;
  const offer = data.update;
  if (
    (!("banner" in data) && !data.status && !offer) ||
    (data.missing != null &&
      (!Array.isArray(data.missing) || !data.missing.every(slot))) ||
    (data.status === "available" && !offer) ||
    (offer != null &&
      ((data.status != null && data.status !== "available") ||
        typeof offer.ticket !== "string" ||
        !/^[a-f0-9]{64}$/.test(offer.ticket) ||
        !Array.isArray(offer.added) ||
        !offer.added.length ||
        !offer.added.every(
          (s) => slot(s?.id) && typeof s.name === "string" && s.name.trim(),
        ) ||
        new Set(offer.added.map((s) => s.id)).size !== offer.added.length ||
        (offer.message != null && typeof offer.message !== "string")))
  )
    throw Error();
  return data;
}

type Phase =
  | "ready"
  | "checking"
  | "applying"
  | "failedCheck"
  | "failedApply"
  | "done"
  | "result"
  | "later";
/** Key this component by installation identity; callbacks must use an authenticated host API. */
export function LicenseUpdateNotice({
  en,
  online,
  feature,
  checkUpdate,
  applyUpdate,
  tier,
  title,
  children,
}: UpdateActions & Partial<BannerProps>) {
  const [notice, set] = React.useState<Notice>();
  const [state, change] = React.useState<Phase>("ready");
  const actions = React.useRef({ checkUpdate, applyUpdate });
  actions.current = { checkUpdate, applyUpdate };
  const enabled = !!checkUpdate && !!applyUpdate;
  const seq = React.useRef(0);
  const t = (zh: string, us: string) => (en ? us : zh);
  const busy = state === "checking" || state === "applying";
  async function apply(offer: Offer) {
    if (!actions.current.applyUpdate) return;
    const id = ++seq.current;
    change("applying");
    try {
      await actions.current.applyUpdate(
        offer.ticket,
        offer.added.map((s) => s.id),
      );
      if (id === seq.current) change("done");
    } catch {
      if (id === seq.current) change("failedApply");
    }
  }
  async function check(automatic = false) {
    const id = ++seq.current;
    change("checking");
    try {
      const data = readNotice(await actions.current.checkUpdate?.());
      if (id !== seq.current) return;
      set(data);
      if (
        !automatic &&
        feature &&
        data.update?.added.length === 1 &&
        data.update.added[0]?.id === feature.id
      ) {
        await apply(data.update);
      } else change(data.update ? "ready" : "result");
    } catch {
      if (id === seq.current) change("failedCheck");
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
  }, [online, enabled, tier, feature?.id]);
  function feedback() {
    if (state === "done")
      return t(
        "授权已更新，原到期日不变。",
        "License updated. Expiry unchanged.",
      );
    if (state === "failedApply")
      return t(
        "未能确认安装结果。请刷新授权后重新检查。",
        "Could not confirm installation. Refresh the license and check again.",
      );
    if (state === "failedCheck")
      return t(
        "无法检查授权。请检查网络、服务地址和管理员权限后重试。",
        "Could not check the license. Check connectivity, the store address and admin access, then retry.",
      );
    if (state !== "result") return null;
    if (notice?.status === "unmatched")
      return t(
        "商店无法核实当前授权。请核对订单、绑定和有效期，或联系商店换发。",
        "The store could not verify this license. Check the order, binding and expiry or request a reissue.",
      );
    if (notice?.status === "disabled")
      return online
        ? t(
            "商店未开放在线授权更新。请联系商店管理员。",
            "Online license updates are disabled. Contact the store administrator.",
          )
        : t(
            "商店未开放离线授权更新。请联系商店管理员开启。",
            "Offline license updates are disabled. Contact the store administrator.",
          );
    if (feature && notice?.missing && !notice.missing.includes(feature.id))
      return t(
        `原套餐不含${feature.name}（${feature.id}），请联系商店核对。`,
        `The original plan does not include ${feature.name} (${feature.id}). Contact the store.`,
      );
    if (notice?.status === "pickup")
      return t(
        "仅可领取管理员重签的证书，目前没有待领取的更新。请联系商店重签。",
        "Only administrator reissues can be collected. None is pending. Request a reissue from the store.",
      );
    if (notice?.status === "restricted")
      return t(
        "尚未开放自助补签。请联系商店核对免费补签白名单及功能依赖。",
        "Self-service is unavailable. Ask the store to check the allowlist and feature requirements.",
      );
    if (notice?.status === "current")
      return t("授权已是最新。", "Your license is up to date.");
    return t(
      "商店未返回可领取的更新或原因。请联系商店核对授权更新策略和白名单。",
      "No update or reason was returned. Ask the store to check the update policy and allowlist.",
    );
  }
  const update =
    state === "ready" || state === "applying" ? notice?.update : undefined;
  return (
    <>
      {title && tier && (
        <LicenseBanner tier={tier} title={title} sku={notice?.banner}>
          {children}
        </LicenseBanner>
      )}
      {enabled && (
        <div className="cherry-update" aria-busy={busy}>
          <span role="status">{feedback()}</span>
          {update ? (
            <>
              <b>{t("可免费更新授权", "Free license update")}</b>
              {feature && !update.added.some((s) => s.id === feature.id) && (
                <span>
                  {t(
                    `本次更新不含${feature.name}（${feature.id}）。`,
                    `This update does not include ${feature.name} (${feature.id}).`,
                  )}
                </span>
              )}
              <span>
                {t("新增：", "New: ")}
                {update.added
                  .map((s) => (s.id === feature?.id ? feature.name : s.name))
                  .join(en ? ", " : "、")}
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
                  onClick={() => void apply(update)}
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
              <>
                {feature && (
                  <small>
                    {t(
                      `仅新增${feature.name}（${feature.id}）时直接免费安装，套餐、绑定和到期日不变。`,
                      `Installs automatically only if ${feature.name} (${feature.id}) is the only addition. No charge or change to plan, binding or expiry.`,
                    )}
                  </small>
                )}
                <button
                  type="button"
                  data-feature={feature?.id}
                  disabled={busy}
                  onClick={() => void check()}
                >
                  {busy
                    ? t("正在检查…", "Checking…")
                    : feature
                      ? t(
                          `联网更新${feature.name} 授权`,
                          `Update ${feature.name} license online`,
                        )
                      : online
                        ? t("检查授权更新", "Check license updates")
                        : t(
                            "联网检查离线授权更新",
                            "Check offline license online",
                          )}
                </button>
              </>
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

import * as React from "react";
import { useState, useEffect, useRef } from "react";
import "./purchase.css";
import { DevicePanel, validDevice, type ServerDevice } from "./Device";
export type { ServerDevice } from "./Device";
import {
  LicenseBanner,
  LicenseUpdateNotice,
  type UpdateActions,
  type PackageIdentity,
} from "./Banner";
export * from "./Banner";
type Renewal = {
  sku: string;
  mode: string;
  token: string;
  permit: string;
  domain: string;
  email: string;
  end: number;
};
type Bundle = {
  id: string;
  revision: string;
  quantity: number;
  total: number;
  giftLabel: string;
  giftDays: number;
  giftQuantity: number;
};
type Offer = {
  renewTotal?: number;
  bundles?: Bundle[];
  sku: PackageIdentity & {
    days: number;
    machine_bound?: boolean;
    device_limit?: number;
  };
  total: number;
};
type Catalog = {
  canRedeem?: boolean;
  canManageLicenses?: boolean;
  channelModes?: Record<string, string>;
  alipayQrAuto?: boolean;
  channels?: string[];
  mode: string;
  items: Offer[];
};
type Ticket = { id: string; token: string };
type PriceRow = { id: string; label: string; days: number; total: number };
type Order = {
  renewal?: boolean;
  bundle?: Bundle;
  end?: number;
  editions?: PriceRow[];
  sku: string;
  days: number;
  qrVersion?: string;
  reconciliation?: {
    memo: string;
    discount: number;
    payUntil: number;
    reviewAfter: number;
  } | null;
  channel?: string;
  deadline?: number;
  state: string;
  mode: string;
  label: string;
  total: number;
  domain: string;
  vk?: object;
};
const money = (n: number) => "¥" + (n / 100).toFixed(2);
function PaymentDeadline({ cutoff, en }: { cutoff: number; en: boolean }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    // Use wall time, not ticks: a background tab may miss many intervals.
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  const left = Math.max(0, cutoff - Math.floor(now / 1000));
  return (
    <span>
      {en ? "Pay before" : "付款截止"} ·{" "}
      {new Date(cutoff * 1000).toLocaleString()}{" "}
      <b
        role="timer"
        style={{ fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap" }}
      >
        {en ? "Time left" : "剩余"} {Math.floor(left / 60)}:
        {String(left % 60).padStart(2, "0")}
      </b>
    </span>
  );
}
function PaymentNote({ memo, en }: { memo: string; en: boolean }) {
  const text = useRef<HTMLElement>(null);
  const [message, setMessage] = useState("");
  async function copy() {
    try {
      await navigator.clipboard.writeText(memo);
      setMessage(en ? "Payment note copied" : "已复制转账备注");
    } catch {
      // Embedded webviews may not grant clipboard access.
      if (text.current) window.getSelection()?.selectAllChildren(text.current);
      setMessage(
        en ? "Copy the full request ID manually" : "请手动复制完整申请编号",
      );
    }
  }
  return (
    <>
      <span>
        {en
          ? "Use only this request ID as the payment note: "
          : "转账备注只填完整申请编号："}
        <code ref={text} style={{ userSelect: "all" }}>
          {memo}
        </code>
      </span>
      <button type="button" onClick={copy}>
        {en ? "Copy payment note" : "复制转账备注"}
      </button>
      {message && <small role="status">{message}</small>}
    </>
  );
}
export type ConfirmationProps = {
  title: string;
  message: string;
  back: string;
  accept: () => void;
  dismiss: () => void;
};
function InlineConfirmation({
  title,
  message,
  back,
  accept,
  dismiss,
}: ConfirmationProps) {
  return (
    <div
      role="group"
      aria-label={title}
      className="cherry-confirm"
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          dismiss();
        }
      }}
    >
      <p>{message}</p>
      <button type="button" autoFocus onClick={dismiss}>
        {back}
      </button>
      <button type="button" onClick={accept}>
        {title}
      </button>
    </div>
  );
}
export function PurchasePanel({
  updates,
  Confirmation = InlineConfirmation,
  deviceId,
  releaseId,
  releaseDevice,
  gateway,
  product,
  en,
  usage,
  support,
  brand,
  install,
  renew,
  host = location.hostname,
  email = "",
  owner = "",
}: {
  updates?: Omit<UpdateActions, "en">;
  Confirmation?: React.ComponentType<ConfirmationProps>;
  gateway: string;
  product: string;
  en: boolean;
  usage: string;
  support: string;
  brand: readonly [string, string];
  renew?: () => Promise<unknown>;
  install: (file: string) => Promise<void>;
  host?: string;
  email?: string;
  owner?: string;
} & ServerDevice) {
  const [unavailable, setUnavailable] = useState(false);
  async function request<T>(
    path: string,
    data?: object,
    background = false,
  ): Promise<T> {
    let r: Response;
    let v;
    try {
      r = await fetch(gateway + "/api" + path, {
        credentials: "omit",
        referrerPolicy: "no-referrer",
        redirect: "error",
        signal: AbortSignal.timeout(
          path.startsWith("/products/") ? 8000 : 30000,
        ),
        ...(data && {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(data),
        }),
      });
      if (r.status >= 500 || [404, 408, 429].includes(r.status))
        throw new Error("Store unavailable");
      v = await r.json();
      if (path.startsWith("/products/") && !Array.isArray(v?.items))
        throw new Error("Invalid catalog");
    } catch {
      if (!background) {
        showQr(undefined);
        setUnavailable(true);
      }
      throw new TypeError("Store unavailable");
    }
    if (!background) setUnavailable(false);
    if (path === "/quote" && !r.ok)
      throw new Error(
        "Invalid or expired discount code / 折扣码无效、过期或不适用",
      );
    if (!r.ok)
      throw Error(
        path.startsWith("/transfer/") && en
          ? "Transfer or import failed. Check the email, code, host and mail service."
          : v.error || r.statusText,
      );
    return v;
  }

  const t = (zh: string, us: string) => (en ? us : zh);
  const contact = /^[a-zA-Z0-9._+-]+@[a-zA-Z0-9.-]+$/.test(support)
    ? "mailto:" +
      support +
      "?subject=" +
      encodeURIComponent(
        t(brand[0] + " 授权申请", brand[1] + " license request"),
      )
    : undefined;
  const edition = (name: string) =>
    en
      ? name
          .replace(brand[0], brand[1])
          .replace("专业版", "Pro")
          .replace("旗舰版", "Ultimate")
      : name;
  const key = "cherry:" + gateway + ":" + product + ":" + owner;
  const [open, show] = useState(false),
    [catalog, set] = useState<Catalog>(),
    [index, pick] = useState(0);
  const [ticket, save] = useState<Ticket | undefined>(
    () =>
      JSON.parse(
        sessionStorage.getItem(key) || localStorage.getItem(key) || "null",
      ) || undefined,
  );
  const [order, update] = useState<Order>(),
    [error, report] = useState(""),
    [processing, lock] = useState(false),
    [releasing, setReleasing] = useState(false);
  const busy = processing || releasing;
  const retry = useRef({ body: "", token: "" });
  // A renewal permit is valid only for the installed grant it was read for.
  const [renewal, extend] = useState<{
    value: Renewal;
    grant?: string | null;
  }>();
  const extension =
    renew && renewal?.grant === releaseId ? renewal?.value : undefined;
  useEffect(() => {
    if (renewal && !extension) resetOffer();
  }, [renewal, extension]);
  const offers = catalog?.items.map((o) =>
    extension ? { ...o, total: o.renewTotal ?? o.total } : o,
  );
  const offer = extension
    ? offers?.find((o) => o.sku.id === extension.sku)
    : offers?.[index];
  // Never silently switch a buyer to a revised bundle or one on another SKU.
  const [bundleChoice, pickBundle] = useState("");
  const bundles =
    !extension && Array.isArray(offer?.bundles) ? offer.bundles : [];
  const bundleKey = (b: Bundle) =>
    JSON.stringify([offer?.sku.id, b.id, b.revision]);
  const bundle = bundles.find((b) => bundleKey(b) === bundleChoice);
  function changeBundle(value: string) {
    pickBundle(value);
    setQuote(undefined);
    setSentTo("");
    setCode("");
    report("");
  }
  // Renewals always inherit the original order, not the live offer's policy.
  const binding = !extension && offer?.sku.machine_bound === true;
  const limit = offer?.sku.device_limit ?? 1;
  const missingDevice =
    binding &&
    (!validDevice(deviceId) ||
      !Number.isInteger(limit) ||
      limit < 1 ||
      limit > 32);
  function resetOffer(value?: Renewal) {
    extend(value ? { value, grant: releaseId } : undefined);
    pick(0);
    changeBundle("");
    chooseChannel("");
  }
  const names: Record<string, string> = {
    alipay: t("支付宝自动收款", "Alipay checkout"),
    wechat: t("微信扫码 · 人工确认", "WeChat Pay · manual review"),
    alipay_qr: t("支付宝扫码 · 人工确认", "Alipay QR · manual review"),
    email: t("邮件协商付款", "Arrange payment by email"),
  };
  const modeOf = (id: string) => catalog?.channelModes?.[id] ?? catalog?.mode;
  const channels = (
    catalog?.channelModes
      ? Object.keys(catalog.channelModes)
          .filter((c) => ["sandbox", "production"].includes(modeOf(c) ?? ""))
          .sort(
            (a, b) =>
              Number(modeOf(a) === "sandbox") - Number(modeOf(b) === "sandbox"),
          )
      : (catalog?.channels ?? ["alipay"])
  )
    .filter(
      (c) =>
        c === "alipay" ||
        (Boolean(contact) && ["wechat", "alipay_qr", "email"].includes(c)),
    )
    .filter((c) => !extension || extension.mode === modeOf(c));
  const [choice, chooseChannel] = useState("");
  const channel = channels.includes(choice) ? choice : channels[0];
  const mode = modeOf(channel);
  const canRedeem = !ticket && !extension && catalog?.canRedeem === true;
  const manageLicenses = catalog?.canManageLicenses === true && (
    <a
      href={gateway + "/api/licenses"}
      target="_blank"
      rel="noopener noreferrer"
      referrerPolicy="no-referrer"
    >
      {t("授权管理与领取赠品", "Manage licenses and claim gifts")}
      <span aria-hidden="true"> ↗</span>
    </a>
  );
  function bundleLabel(b: Bundle, days: number) {
    return t(
      `买 ${b.quantity} 份 × ${days} 天，送 ${b.giftLabel} ${b.giftQuantity} 份 × ${b.giftDays} 天`,
      `Buy ${b.quantity} × ${days} days, get ${b.giftQuantity} × ${b.giftDays} days of ${edition(b.giftLabel)}`,
    );
  }
  const bundleTerms = t(
    "每份授权独立，期限均自支付日起算。首份用于本机，其余授权和赠品请用购买邮箱在「授权管理与领取赠品」中领取。",
    "Each license starts on the payment date. The first is for this server. Use your purchase email under Manage licenses and claim gifts to collect the rest and your gifts.",
  );
  const autoQrLabel = t(
    "支付宝扫码 · 自动查账",
    "Alipay QR · automatic verification",
  );
  const autoQr =
    channel === "alipay_qr" && mode === "production"
      ? catalog?.alipayQrAuto
      : undefined;
  const manual = channel !== "alipay";
  const [prompt, ask] = useState<{
    title: string;
    message: string;
    perform: () => Promise<void>;
  }>();
  const promptTrigger = useRef<HTMLButtonElement>(null);
  const restoreTrigger = useRef(false);
  useEffect(() => {
    if (restoreTrigger.current) {
      restoreTrigger.current = false;
      promptTrigger.current?.focus();
    }
  }, [prompt]);
  function confirmation() {
    if (!prompt) return null;
    return (
      <Confirmation
        title={prompt.title}
        message={prompt.message}
        back={t("返回", "Go back")}
        dismiss={() => {
          restoreTrigger.current = true;
          ask(undefined);
        }}
        accept={() => {
          ask(undefined);
          void run(prompt.perform);
        }}
      />
    );
  }
  const [qr, showQr] = useState<{
    id: string;
    version: string;
    image: string;
  }>();
  const manualOrder = order?.channel && order.channel !== "alipay";
  // The order snapshot, not today's catalog, controls a resumed request.
  const scan =
    order?.channel === "alipay_qr" && order.mode === "production"
      ? order.reconciliation
      : undefined;
  const cutoff = scan?.payUntil;
  const [elapsed, setElapsed] = useState<number>();
  useEffect(() => {
    if (!cutoff || !order?.qrVersion) return;
    // Clear an already-displayed code even if status polling stalls.
    const timer = window.setTimeout(
      () => {
        setElapsed(cutoff);
        showQr(undefined);
      },
      Math.max(0, cutoff * 1000 - Date.now()),
    );
    return () => window.clearTimeout(timer);
  }, [cutoff, order?.qrVersion]);
  const expired =
    !!scan && (elapsed === cutoff || Date.now() >= scan.payUntil * 1000);
  const stopPayment =
    expired ||
    (order?.mode === "production" &&
      (order.channel === "wechat" || order.channel === "alipay_qr") &&
      !order.qrVersion);
  function hidePaymentCode() {
    showQr(undefined);
    update((previous) =>
      previous?.qrVersion ? { ...previous, qrVersion: undefined } : previous,
    );
  }
  const orderChannel = scan ? autoQrLabel : names[order?.channel ?? ""];
  function transferPrices(
    rows: PriceRow[],
    selected: string,
    total: number,
    sandbox: boolean,
    { preview = false, qrDiscount = 0, stopped = false } = {},
    packageDeal?: Bundle,
  ) {
    const current = rows.find((r) => r.id === selected);
    return (
      <div className="cherry-prices">
        {packageDeal ? (
          <div className="cherry-price-row">
            <b>{t("买赠套餐总价", "Bundle price")}</b>
            <span>{money(packageDeal.total)}</span>
          </div>
        ) : (
          <>
            <b>
              {preview
                ? t("各版本售价", "Edition prices")
                : t("申请时各版本售价", "Edition prices at submission")}
            </b>
            {rows.map((r) => (
              <div
                key={r.id}
                className="cherry-price-row"
                aria-current={r.id === selected ? "true" : undefined}
              >
                <span>
                  {r.id === selected ? t("已选 · ", "Selected · ") : ""}
                  {edition(r.label)} · {r.days}
                  {t(" 天", " days")}
                </span>
                <span>{money(r.total)}</span>
              </div>
            ))}
          </>
        )}
        {!packageDeal && current && current.total > total + qrDiscount && (
          <div className="cherry-price-row">
            <span>{t("折扣码减免", "Coupon discount")}</span>
            <span>−{money(current.total - total - qrDiscount)}</span>
          </div>
        )}
        {qrDiscount > 0 && (
          <div className="cherry-price-row">
            <span>{t("扫码优惠", "QR discount")}</span>
            <span>−{money(qrDiscount)}</span>
          </div>
        )}
        <div className="cherry-price-row cherry-due">
          <b>
            {sandbox
              ? t("模拟金额 · 请勿付款", "Test amount · do not pay")
              : stopped
                ? t("订单金额 · 请勿付款", "Order amount · do not pay")
                : preview && autoQr
                  ? t("预计金额", "Estimated amount")
                  : t("本次应转", "Transfer amount")}
          </b>
          <b>{money(total)}</b>
        </div>
        {!sandbox && !stopped && (
          <small>
            {preview && autoQr
              ? t(
                  "同额订单可能有额外优惠。请在提交后核对最终应付金额。",
                  "A small QR discount may apply. Check the final amount after submitting.",
                )
              : packageDeal
                ? t(
                    "静态收款码不会自动填写金额。请只转本次应转金额。",
                    "Enter only the transfer amount shown above. Static QR codes do not fill it in.",
                  )
                : t(
                    "静态收款码不会自动填写金额。请只转本次应转金额，其他版本价格仅供对照。",
                    "Enter only the transfer amount shown above. Static QR codes do not fill it in. Other editions are for comparison.",
                  )}
          </small>
        )}
      </div>
    );
  }
  const afterPay = t(
    "付款后请邮件联系 {contact}，附上申请编号。核实到账后人工发放授权，请勿重复付款。",
    "After payment, email {contact} with your request ID. Your license will be issued manually after payment is verified. Do not pay twice.",
  ).replace("{contact}", support);
  const emailRequest =
    ticket && contact
      ? contact +
        "%20" +
        encodeURIComponent(ticket.id) +
        "&body=" +
        encodeURIComponent(
          t("授权申请编号：", "License request ID: ") + ticket.id,
        )
      : undefined;
  function clearTicket() {
    sessionStorage.removeItem(key);
    if (localStorage.getItem(key) === JSON.stringify(ticket))
      localStorage.removeItem(key);
    showQr(undefined);
  }
  const [sentTo, setSentTo] = useState("");
  const [code, setCode] = useState("");
  const [quote, setQuote] = useState<{
    sku: string;
    code: string;
    verify_email?: boolean;
    total: number;
  }>();
  const applied =
    !bundle &&
    quote &&
    quote.sku === offer?.sku.id &&
    quote.code === code.trim()
      ? quote
      : undefined;
  const needsQuote = !bundle && !!code.trim() && !applied;
  const due = bundle?.total ?? applied?.total ?? offer?.total ?? 0;

  const states: Record<string, string> = {
    renewed: t("已续期", "Renewed"),
    pending: t("等待付款", "Awaiting payment"),
    closing: t("取消中", "Closing"),
    closed: t("已取消", "Closed"),
    paid: t("已支付，签发中", "Issuing license"),
    active: t("授权已签发", "License ready"),
    expired: t("已过期", "Expired"),
    refunding: t("退款中", "Refunding"),
    revoked_refunding: t("已撤销，退款中", "Revoked, refunding"),
    refunded: t("已退款", "Refunded"),
    revoked: t("已撤销", "Revoked"),
  };
  const fail = (e: unknown) =>
    report(
      e instanceof TypeError || e instanceof SyntaxError
        ? t(
            "商城暂时无法连接，请稍后重试",
            "Store unavailable. Try again later.",
          )
        : e instanceof Error && e.message.includes("Invalid or expired")
          ? e.message
          : en && e instanceof Error && e.message.startsWith("Transfer")
            ? e.message
            : en
              ? "Unable to complete this request. Check the host, email and current offer."
              : String(e),
    );
  async function run(fn: () => Promise<void>) {
    lock(true);
    report("");
    try {
      await fn();
    } catch (e) {
      fail(e);
    } finally {
      lock(false);
    }
  }
  const [moving, move] = useState(false);
  // A resumed order has no catalog yet. Fetch capabilities separately: failure
  // must not interrupt status polling, hide the QR code or prevent delivery.
  useEffect(() => {
    if (!open || catalog || (!ticket && !moving)) return;
    let stop = false;
    void request<Catalog>("/products/" + product, undefined, true)
      .then((c) => {
        if (!stop) set(c);
      })
      .catch(() => {});
    return () => {
      stop = true;
    };
  }, [open, catalog, ticket, moving, product, gateway]);
  useEffect(() => {
    if (!open || processing || moving) return;
    let stop = false,
      timer: number | undefined;
    async function refresh() {
      try {
        if (!ticket) {
          const c = await request<Catalog>("/products/" + product);
          if (!stop) {
            set(c);
            report("");
          }
          return;
        }
        const o = await request<Order>(
          "/orders/" + ticket.id + "/status",
          ticket,
        );
        if (stop) return;
        const scan = o.reconciliation;
        if (
          scan != null &&
          (o.mode !== "production" ||
            o.channel !== "alipay_qr" ||
            scan.memo !== ticket.id ||
            !/^[a-f0-9]{32}$/.test(scan.memo) ||
            !Number.isSafeInteger(scan.payUntil) ||
            !Number.isSafeInteger(scan.reviewAfter) ||
            scan.reviewAfter < scan.payUntil ||
            !Number.isInteger(scan.discount) ||
            scan.discount < 0 ||
            scan.discount > 9)
        ) {
          showQr(undefined);
          update(undefined);
          throw new TypeError("Invalid QR payment terms");
        }
        if (!o.qrVersion || o.state !== "pending") showQr(undefined);
        update(o);
        report("");
        if (
          ![
            "pending",
            "closing",
            "paid",
            "refunding",
            "revoked_refunding",
          ].includes(o.state)
        )
          return;
      } catch (e) {
        if (!stop) {
          hidePaymentCode();
          fail(e);
        }
      }
      if (!stop) timer = window.setTimeout(refresh, 5000);
    }
    void refresh();
    return () => {
      stop = true;
      clearTimeout(timer);
    };
  }, [open, ticket, processing, moving]);
  type Grant = {
    id: string;
    grant: string;
    domain?: string;
    label: string;
    end: number;
    released?: boolean;
    machineBound?: boolean;
  };
  const [recipient, sendTo] = useState("");
  const [choices, choose] = useState<{
    token: string;
    items: Grant[];
    canInstall?: boolean;
    mode: string;
  }>();
  const [moved, deliver] = useState<{ vk: object; mode: string }>();
  const [selected, select] = useState(0);
  const current = choices?.items[selected];
  const released = current?.released === true;
  const machineBound = current?.machineBound === true;
  useEffect(() => {
    ask(undefined);
  }, [open, moving, ticket?.id, order?.state, current?.grant]);
  const masked = (v: string) =>
    v === "*" ? "*" : v.slice(0, 1) + "•••" + v.slice(-2);
  const file = JSON.stringify(order?.vk);
  if (!/^https:\/\/[a-zA-Z0-9.-]+(:\d+)?$/.test(gateway)) return null;
  return (
    <details
      className="cherry-buy"
      onToggle={(e) => {
        if (!e.currentTarget.open) hidePaymentCode();
        show(e.currentTarget.open);
      }}
    >
      <summary>
        {t(
          "购买、续期、邮箱导入 / 迁移授权",
          "Buy, renew, import by email or transfer a license",
        )}
      </summary>
      <DevicePanel
        open={open}
        en={en}
        deviceId={deviceId}
        releaseId={releaseId}
        releaseDevice={
          releaseDevice &&
          (async (expected) => {
            // Do not retain a permit across a release, even on a lost reply.
            setReleasing(true);
            resetOffer();
            try {
              await releaseDevice(expected);
            } finally {
              setReleasing(false);
            }
          })
        }
        Confirmation={Confirmation}
        disabled={busy || !!prompt}
      />
      {open && (
        <>
          {updates && <LicenseUpdateNotice en={en} {...updates} />}
          <details className="purchase-terms">
            <summary>
              {t(
                "购买须知、免责声明与隐私条款",
                "Terms, disclaimer and privacy",
              )}
            </summary>
            <p>{usage} </p>
            <p>
              {t(
                "新授权自支付确认起算，不自动续费，不叠加原期限。每份注册码限一台实例，首次激活需联网。通常每天续签，离线仅可用至最近租约或购买期限到期，最长 7 天。",
                "A new term starts on payment confirmation. No automatic renewal or stacking. One instance per license file. Activation requires Internet. Daily renewal, offline use until lease or purchase expiry, up to seven days.",
              )}
            </p>
            <p>
              {t(
                "未付款可取消。已付款请凭订单号联系售后申请退款，依法处理。确认退款或撤销后，联网实例停用授权，离线实例最迟在租约到期停用。法定权利不受影响。",
                "Cancel before payment. For refund requests contact support with your order ID. Refunds and revocations end access when connected or at lease expiry. Statutory rights remain unaffected.",
              )}
            </p>
            <p>
              {t(
                "打开购买面板时，CherryStore 接收产品编号和网络地址。下单保存邮箱、域名或 IP、版本、金额和交易记录。支付宝接收订单号、商品和金额，按其隐私政策处理付款。开启邮件投递时，邮件服务商处理邮箱和授权附件。",
                "Opening this panel sends the product ID and network address to CherryStore. Orders store email, host or IP, edition, amount and transaction records. Alipay receives the order ID, product and amount under its privacy policy. If enabled, email providers process your address and license attachment.",
              )}
            </p>
            <p>
              {t(
                "一机一码套餐另发送按产品生成的设备码，不发送系统原始标识。在线激活、续签和撤销检查向商城发送授权凭据、设备公钥或签名及版本。实例私钥留在本机。自动支付的领取凭据暂存于本标签页。人工申请可选择在本浏览器保留领取凭据，返回选购时移除。请妥善保管申请编号和授权文件。",
                "Machine-bound plans also send a product-specific device code, not the raw system ID. Online activation, renewal and revocation checks send license tokens, device public key or signature and version to the store. Device private keys stay local. Automatic checkout uses a temporary tab token. For manual requests you can keep a claim token in this browser until returning to offers. Keep your request ID and license file safe.",
              )}
            </p>
            <p>
              {t(
                "订单和激活记录用于交付、售后和法定留存。查询、更正、删除、撤回同意或退款请联系 {contact}，法律要求保留的记录除外。",
                "Order and activation records support delivery, service and legal retention. Contact {contact} for access, correction, deletion, consent withdrawal or refunds, subject to mandatory retention.",
              ).replace("{contact}", support)}
            </p>
          </details>
          <button
            type="button"
            aria-expanded={moving}
            disabled={busy || !!prompt}
            onClick={() => {
              resetOffer();
              hidePaymentCode();
              move(!moving);
              sendTo("");
              choose(undefined);
              deliver(undefined);
              select(0);
            }}
          >
            {moving
              ? t("返回购买", "Back to purchase")
              : t("邮箱导入 / 迁移授权", "Import by email / Transfer license")}
          </button>
          {manageLicenses && (moving || !order?.bundle) && (
            <div className="cherry-redeem">{manageLicenses}</div>
          )}
          {moving ? (
            <section>
              <p>
                {t(
                  "验证购买邮箱后，可导入已释放的在线授权，也可在原实例安装或切换授权。更换设备或绑定地址时，可直接迁移普通授权，无需先释放。",
                  "Verify your purchase email to import a released license, or install or switch licenses on the same server. To change servers or hosts, transfer a regular license directly without releasing it first.",
                )}
              </p>
              {moved ? (
                <>
                  <b role="status">
                    {released
                      ? t(
                          "已重新签发，请安装或下载新授权。",
                          "License reissued. Install or download the new file.",
                        )
                      : t(
                          "已迁移，请保存新授权",
                          "Transferred. Save the new license.",
                        )}
                  </b>
                  <a
                    href={
                      "data:application/octet-stream;charset=utf-8," +
                      encodeURIComponent(JSON.stringify(moved.vk))
                    }
                    download="license.vk"
                  >
                    {t("下载授权文件", "Download license")}
                  </a>
                  {moved.mode === "production" && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        void run(() => install(JSON.stringify(moved.vk)))
                      }
                    >
                      {t("安装授权", "Install license")}
                    </button>
                  )}
                  {choices && choices.items.length > 1 && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        // Consume only this grant, not its siblings or the email proof.
                        choose({
                          ...choices,
                          items: choices.items.filter((_, i) => i !== selected),
                        });
                        select(0);
                        deliver(undefined);
                        report("");
                      }}
                    >
                      {t(
                        "保存后继续导入其他授权",
                        "After saving, import another license",
                      )}
                    </button>
                  )}
                </>
              ) : choices ? (
                current ? (
                  <form
                    key="licenses"
                    onSubmit={(e) => {
                      e.preventDefault();
                      if (prompt || busy || machineBound) return;
                      const domain = String(
                        new FormData(e.currentTarget).get("host"),
                      ).trim();
                      if (!domain) return;
                      ask({
                        title: released
                          ? t("确认导入", "Confirm import")
                          : t("确认迁移", "Confirm transfer"),
                        message: released
                          ? t(
                              `为 ${domain} 重新签发已释放的授权？原到期日不变。`,
                              `Reissue the released license for ${domain}? The expiry stays the same.`,
                            )
                          : t(
                              `将授权迁移到 ${domain}？旧授权将被撤销，原到期日不变。旧设备离线时最多还可用 7 天。`,
                              `Transfer to ${domain}? This revokes the previous license and preserves expiry. Offline servers may retain access for up to 7 days.`,
                            ),
                        perform: async () => {
                          const result = await request<{
                            vk: object;
                            mode: string;
                          }>("/transfer/confirm", {
                            token: choices.token,
                            id: current.id,
                            grant: current.grant,
                            domain,
                          });
                          if (!result.vk)
                            throw Error(
                              t(
                                "未收到授权文件",
                                "Transfer returned no license file.",
                              ),
                            );
                          deliver(result);
                          if (ticket?.id === current.id) {
                            clearTicket();
                            save(undefined);
                            update(undefined);
                          }
                        },
                      });
                    }}
                  >
                    <label>
                      {t("选择授权", "Choose license")}
                      <select
                        autoFocus
                        disabled={!!prompt || busy}
                        value={selected}
                        onChange={(e) => select(+e.target.value)}
                      >
                        {choices.items.map((o, i) => (
                          <option key={o.id + ":" + o.grant} value={i}>
                            {edition(o.label)} ·{" "}
                            {o.released === true
                              ? t("已释放", "Released")
                              : o.domain
                                ? masked(o.domain)
                                : "—"}
                            {o.machineBound === true
                              ? t(" · 一机一码", " · Machine-bound")
                              : ""}{" "}
                            · …{o.id.slice(-6)}
                            {o.released && ` / …${o.grant.slice(-6)}`}
                          </option>
                        ))}
                      </select>
                    </label>
                    <small>
                      {t("到期时间", "Expires")} ·{" "}
                      {new Date(current.end * 1000).toLocaleDateString(
                        en ? "en" : "zh-CN",
                      )}
                    </small>
                    {!released &&
                    choices.canInstall &&
                    choices.mode === "production" ? (
                      <>
                        <button
                          type="button"
                          disabled={busy || !!prompt}
                          onClick={() =>
                            void run(async () => {
                              const result = await request<{
                                mode: string;
                                vk: object;
                              }>("/transfer/current", {
                                id: current.id,
                                grant: current.grant,
                                token: choices.token,
                              });
                              if (result.mode !== "production" || !result.vk)
                                throw Error(
                                  t(
                                    "无法安装此授权",
                                    "Cannot install this license",
                                  ),
                                );
                              await install(JSON.stringify(result.vk));
                            })
                          }
                        >
                          {t(
                            "安装或切换到此授权",
                            "Install or switch to this license",
                          )}
                        </button>
                        <small>
                          {t(
                            "将替换当前实例的授权，不会撤销其他授权。切换到较低版本可能减少可用名额。",
                            "Replaces the current license on this instance without revoking other licenses. A lower tier may reduce capacity.",
                          )}
                        </small>
                      </>
                    ) : choices.mode === "sandbox" ? (
                      <small>
                        {t(
                          "沙箱授权仅供测试，无法安装到正式版。",
                          "Sandbox licenses cannot be installed in production.",
                        )}
                      </small>
                    ) : null}
                    {machineBound ? (
                      <p>
                        {t(
                          "一机一码授权仅限原设备。更换设备请先释放旧设备，再联系商家签发新码。",
                          "This license is machine-bound. To change servers, release the old server and ask the seller for a new code.",
                        )}
                      </p>
                    ) : (
                      <div key={current.grant} className="cherry-contact">
                        <b>
                          {released
                            ? t(
                                "已释放 · 重新导入，原到期日不变",
                                "Released · Import without changing expiry",
                              )
                            : t("更换设备或绑定地址", "Change device or host")}
                        </b>
                        <label>
                          {t(
                            "目标域名或 IPv4（不含端口）",
                            "Target domain or IPv4 without port",
                          )}
                          <input
                            name="host"
                            readOnly={!!prompt || busy}
                            required
                            defaultValue={host}
                          />
                        </label>
                        {prompt ? (
                          confirmation()
                        ) : (
                          <button ref={promptTrigger} disabled={busy}>
                            {released
                              ? t("导入已释放授权", "Import released license")
                              : t("迁移并重新签发", "Transfer and reissue")}
                          </button>
                        )}
                      </div>
                    )}
                  </form>
                ) : (
                  <p role="status">
                    {t("没有可导入或迁移的授权", "No eligible licenses")}
                  </p>
                )
              ) : recipient ? (
                <form
                  key="otp"
                  onSubmit={(e) => {
                    e.preventDefault();
                    const code = new FormData(e.currentTarget).get("otp");
                    void run(async () =>
                      choose(
                        await request("/transfer/verify", {
                          email: recipient,
                          product,
                          code,
                        }),
                      ),
                    );
                  }}
                >
                  <label>
                    {t(
                      "如有有效授权，请查收 8 位验证码，10 分钟内有效。",
                      "If eligible, check your email for an 8-digit code valid for 10 minutes.",
                    )}
                    <input
                      autoFocus
                      name="otp"
                      autoComplete="one-time-code"
                      inputMode="numeric"
                      pattern="[0-9]{8}"
                      required
                    />
                  </label>
                  <button disabled={busy}>
                    {t("验证邮箱", "Verify email")}
                  </button>
                  <button
                    disabled={busy}
                    type="button"
                    onClick={() => sendTo("")}
                  >
                    {t("重新填写邮箱", "Change email")}
                  </button>
                </form>
              ) : (
                <form
                  key="email"
                  onSubmit={(e) => {
                    e.preventDefault();
                    const address = String(
                      new FormData(e.currentTarget).get("email"),
                    ).trim();
                    void run(async () => {
                      await request("/transfer/send", {
                        email: address,
                        product,
                      });
                      sendTo(address);
                    });
                  }}
                >
                  <label>
                    {t("购买邮箱", "Purchase email")}
                    <input
                      autoFocus
                      name="email"
                      type="email"
                      required
                      maxLength={64}
                      defaultValue={email}
                    />
                  </label>
                  <label className="agree">
                    <input type="checkbox" required />
                    {t(
                      "我同意按上述隐私条款验证邮箱、查询和管理授权。",
                      "I agree to email verification and license management under the privacy terms above.",
                    )}
                  </label>
                  <button disabled={busy}>
                    {t("发送验证码", "Send code")}
                  </button>
                </form>
              )}
            </section>
          ) : (
            <>
              {canRedeem && (
                <div className="cherry-redeem">
                  <a
                    href={gateway + "/api/redeem"}
                    target="_blank"
                    rel="noopener noreferrer"
                    referrerPolicy="no-referrer"
                  >
                    {t("用折扣码兑换授权", "Redeem a license code")}
                    <span aria-hidden="true"> ↗</span>
                  </a>
                  <small>
                    {t(
                      "在新标签页领取授权文件，再回到这里导入。",
                      "Download the license in a new tab, then return here to import it.",
                    )}
                  </small>
                </div>
              )}
              {!ticket && renew && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    if (extension) {
                      resetOffer();
                      return;
                    }
                    void run(async () => {
                      try {
                        const r = (await renew()) as Renewal;
                        if (!r?.permit || !r.token || !r.sku || !r.end)
                          throw Error();
                        resetOffer(r);
                      } catch {
                        report(
                          t(
                            "无法验证当前在线授权。请检查设备时间、商城连接和待处理的续期订单。离线授权不支持在线续期。",
                            "Cannot verify the installed online license. Check your clock, store connection and pending renewals. Offline licenses are not eligible.",
                          ),
                        );
                      }
                    });
                  }}
                >
                  {extension
                    ? t("返回新开", "Back to new purchase")
                    : t("续期当前授权", "Renew current license")}
                </button>
              )}
              {!ticket && extension && (
                <div className="cherry-contact">
                  <b>
                    {t("续期", "Renewal")} · {t("原到期日", "Current expiry")}{" "}
                    {new Date(extension.end * 1000).toLocaleDateString(
                      en ? "en" : "zh-CN",
                    )}
                  </b>
                  {offer && (
                    <span>
                      {t("确认收款后增加", "Once paid, add ")} {offer.sku.days}{" "}
                      {t(
                        "天，保留剩余时间。已过期从收款时起算。",
                        "days. Unused time carries over. Lapsed licenses restart upon payment.",
                      )}
                    </span>
                  )}
                </div>
              )}
              {(order?.mode ?? (channel && offer ? mode : undefined)) ===
                "sandbox" && (
                <strong>
                  {t(
                    "沙箱测试 · 测试授权不能用于正式版",
                    "Sandbox · Test licenses only",
                  )}
                </strong>
              )}
              {!ticket && offer && channels.length > 0 && (
                <form
                  key={extension?.token ?? "new"}
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (needsQuote || busy || missingDevice) return;
                    const fields = new FormData(e.currentTarget);
                    const remember = manual && fields.has("remember");
                    const data = {
                      channel,
                      alipayQrAuto: autoQr,
                      permit: extension?.permit,
                      manual_consent: manual && fields.has("manualConsent"),
                      product,
                      sku: offer.sku.id,
                      deviceId: binding ? deviceId : undefined,
                      deviceLimit: binding ? limit : undefined,
                      total: due,
                      ...(bundle
                        ? {
                            bundle: {
                              id: bundle.id,
                              revision: bundle.revision,
                            },
                          }
                        : { code: code.trim() }),
                      days: offer.sku.days,
                      mode,
                      consent: fields.get("consent"),
                      domain: fields.get("domain"),
                      email: fields.get("email"),
                    };
                    const body = JSON.stringify(data);
                    void run(async () => {
                      if (body !== retry.current.body)
                        retry.current = {
                          body,
                          token: Array.from(
                            crypto.getRandomValues(new Uint8Array(32)),
                            (v) => v.toString(16).padStart(2, "0"),
                          ).join(""),
                        };
                      const token = extension?.token ?? retry.current.token;
                      const { id } = await request<{ id: string }>("/orders", {
                        ...data,
                        token,
                        email_code: applied?.verify_email
                          ? fields.get("email_code")
                          : undefined,
                      });
                      const next = { id, token };
                      save(next);
                      sessionStorage.setItem(key, JSON.stringify(next));
                      if (remember)
                        localStorage.setItem(key, JSON.stringify(next));
                    });
                  }}
                >
                  <LicenseBanner
                    tier={offer.sku.tier}
                    title={
                      edition(offer.sku.label).split(" · ")[0] ??
                      offer.sku.label
                    }
                    sku={offer.sku}
                  >
                    {bundle && `${bundle.quantity} × `}
                    {offer.sku.days}
                    {t(" 天", " days")} · {money(due)}
                  </LicenseBanner>
                  <label>
                    {t("授权版本", "Edition")}
                    <select
                      disabled={busy || !!extension}
                      value={
                        extension
                          ? offers?.findIndex((o) => o.sku.id === extension.sku)
                          : index
                      }
                      onChange={(e) => {
                        pick(Number(e.target.value));
                        pickBundle("");
                        setQuote(undefined);
                      }}
                    >
                      {offers?.map(({ sku, total }, i) => (
                        <option key={sku.id} value={i}>
                          {edition(sku.label)} ·{" "}
                          {bundle && i === index && `${bundle.quantity} × `}
                          {sku.days}
                          {t(" 天", " days")} ·{" "}
                          {money(bundle && i === index ? due : total)}
                          {!extension && sku.machine_bound
                            ? t(" · 一机一码", " · Machine-bound")
                            : ""}
                        </option>
                      ))}
                    </select>
                  </label>
                  {bundles.length > 0 && (
                    <fieldset className="cherry-bundles" disabled={busy}>
                      <legend>
                        {t("普通购买或买赠套餐", "Single license or bundle")}
                      </legend>
                      <label>
                        <input
                          type="radio"
                          name="bundle"
                          value=""
                          checked={!bundle}
                          onChange={() => changeBundle("")}
                        />
                        <span>{t("普通购买", "Single license")}</span>
                        <b>{money(offer.total)}</b>
                      </label>
                      {bundles.map((b) => (
                        <label key={bundleKey(b)}>
                          <input
                            type="radio"
                            name="bundle"
                            value={b.id}
                            checked={bundle === b}
                            onChange={() => changeBundle(bundleKey(b))}
                          />
                          <span>{bundleLabel(b, offer.sku.days)}</span>
                          <b>{money(b.total)}</b>
                        </label>
                      ))}
                      {bundle && (
                        <small role="status">
                          {bundleTerms}{" "}
                          {t(
                            "买赠套餐不可使用折扣码。",
                            "Discount codes do not apply to bundles.",
                          )}
                        </small>
                      )}
                    </fieldset>
                  )}
                  {binding && (
                    <aside className="cherry-binding" role="status">
                      <b>
                        {t("一机一码", "Machine-bound")} · {limit}{" "}
                        {t("台服务端", limit === 1 ? "server" : "servers")}
                      </b>
                      <div>
                        {missingDevice
                          ? t(
                              "无法确认设备码或名额。请在目标服务器的管理员授权页确认稳定设备码后购买，容器请只读挂载宿主标识。",
                              "Cannot verify the device code or seat count. Check the code on the target server's admin page. In containers mount the host ID read-only.",
                            )
                          : t(
                              "下单会向商店发送上方设备码，首个注册码仅限本机。每台服务端使用独立注册码，释放后需重新签发。",
                              "Checkout sends the code above to the store. Each server requires its own license. The first is for this server only. A released license cannot be reused.",
                            )}
                      </div>
                    </aside>
                  )}
                  <label>
                    {t("绑定地址（不含端口）", "Host without port")}
                    <input
                      name="domain"
                      required
                      readOnly={!!extension}
                      defaultValue={extension?.domain ?? host}
                    />
                  </label>
                  <label>
                    {t("收件邮箱", "Delivery email")}
                    <input
                      type="email"
                      name="email"
                      required
                      maxLength={64}
                      readOnly={!!extension}
                      defaultValue={extension?.email ?? email}
                    />
                  </label>
                  <small>
                    {t(
                      "每份注册码限一台实例，首次激活和定期续签需要联网。付款后请返回此页领取。",
                      "One server per license file. Activation and periodic renewal require Internet. Return here after payment.",
                    )}
                  </small>
                  {!bundle && (
                    <label>
                      {t("折扣码（可选）", "Discount code (optional)")}
                      <input
                        maxLength={32}
                        value={code}
                        onChange={(e) => {
                          setCode(e.target.value);
                          setQuote(undefined);
                          report("");
                        }}
                        disabled={busy}
                      />
                    </label>
                  )}
                  {needsQuote && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        void run(async () => {
                          const sku = offer.sku.id;
                          const { total, verify_email } = await request<{
                            total: number;
                            verify_email?: boolean;
                          }>("/quote", {
                            sku,
                            code: code.trim(),
                            renewal: !!extension,
                          });
                          setSentTo("");
                          setQuote({
                            sku,
                            total,
                            verify_email,
                            code: code.trim(),
                          });
                        })
                      }
                    >
                      {t("核验折扣码", "Apply code")}
                    </button>
                  )}
                  {applied && (
                    <b role="status">
                      {t("折扣码已生效，节省", "Code applied. Savings: ")}
                      {money(offer.total - applied.total)}
                    </b>
                  )}
                  {applied?.verify_email && (
                    <fieldset key={applied.sku + applied.code}>
                      <legend>
                        {t("验证收件邮箱", "Verify delivery email")}
                      </legend>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={(e) => {
                          const address =
                            e.currentTarget.form?.elements.namedItem("email");
                          if (
                            !(address instanceof HTMLInputElement) ||
                            !address.reportValidity()
                          )
                            return;
                          const email = address.value.trim();
                          void run(async () => {
                            await request("/coupon/email", {
                              email,
                              code: applied.code,
                              sku: applied.sku,
                              renewal: !!extension,
                            });
                            setSentTo(email);
                          });
                        }}
                      >
                        {t("发送邮箱验证码", "Send verification code")}
                      </button>
                      {sentTo && (
                        <small role="status">
                          {t("已发送至 ", "Code sent to ")}
                          {sentTo}
                        </small>
                      )}
                      <label>
                        {t(
                          "8 位验证码（10 分钟内有效）",
                          "8-digit code (valid for 10 minutes)",
                        )}
                        <input
                          name="email_code"
                          inputMode="numeric"
                          autoComplete="one-time-code"
                          pattern="[0-9]{8}"
                          maxLength={8}
                          required
                        />
                      </label>
                    </fieldset>
                  )}
                  <label>
                    {t("付款方式", "Payment method")}
                    <select
                      name="channel"
                      disabled={busy}
                      value={channel}
                      onChange={(e) => chooseChannel(e.target.value)}
                    >
                      {channels.map((c) => (
                        <option key={c} value={c}>
                          {c === "alipay_qr" &&
                          modeOf(c) === "production" &&
                          catalog?.alipayQrAuto
                            ? autoQrLabel
                            : names[c]}
                          {modeOf(c) === "sandbox"
                            ? t("（沙箱测试）", " (sandbox)")
                            : ""}
                        </option>
                      ))}
                    </select>
                  </label>
                  {manual && due !== 0 && (
                    <div
                      className="cherry-contact"
                      key={JSON.stringify([
                        channel,
                        mode,
                        autoQr,
                        bundleChoice,
                        due,
                      ])}
                    >
                      {mode === "production" && channel === "email" && (
                        <span>
                          {t(
                            "提交后先发邮件约定付款方式。",
                            "Email us after submitting to arrange payment.",
                          )}
                        </span>
                      )}
                      {!needsQuote &&
                        transferPrices(
                          offers!.map(({ sku, total }) => ({
                            ...sku,
                            total,
                          })),
                          offer.sku.id,
                          due,
                          mode === "sandbox",
                          { preview: true },
                          bundle,
                        )}
                      <label className="agree">
                        <input name="manualConsent" type="checkbox" required />
                        {mode === "sandbox"
                          ? t(
                              "我知道这是测试申请，不会实际付款，也不会取得正式授权。",
                              "This test request needs no payment and cannot issue a production license.",
                            )
                          : autoQr
                            ? t(
                                "我会在 15 分钟内按订单金额付款，备注只填完整申请编号。自动查账未确认时，我会邮件联系商家核对，不重复付款。",
                                "I will pay the exact amount within 15 minutes and use only the full request ID as my note. If not verified, I will email the seller, not pay again.",
                              )
                            : afterPay}
                      </label>
                      <label className="agree">
                        <input name="remember" type="checkbox" />
                        {t(
                          "在此浏览器保留领取凭据，方便稍后领取。请勿在共用设备勾选。",
                          "Keep the claim token in this browser for later pickup. Avoid shared devices.",
                        )}
                      </label>
                    </div>
                  )}
                  <label className="agree">
                    <input
                      type="checkbox"
                      required
                      key={JSON.stringify([
                        channel,
                        mode,
                        offer.sku.id,
                        bundleChoice,
                        due,
                        binding,
                        limit,
                        deviceId,
                      ])}
                      name="consent"
                      value="2026-12-16"
                    />
                    {t(
                      "我已阅读购买须知与免责声明，同意隐私条款及上述数据处理。",
                      "I have read the terms and disclaimer and agree to the privacy terms and data processing above.",
                    )}
                  </label>
                  <button disabled={busy || needsQuote || missingDevice}>
                    {extension
                      ? t("提交续期订单", "Create renewal order")
                      : manual
                        ? t("提交授权申请", "Submit license request")
                        : t("创建订单", "Create order")}{" "}
                    · {money(due)}
                  </button>
                </form>
              )}
              {!ticket && offer && channels.length === 0 && (
                <p>{t("暂未开放收款", "Checkout is not available yet")}</p>
              )}
              {!ticket && catalog && !offer && !canRedeem && (
                <p>{t("暂无可购版本", "No offers available")}</p>
              )}
              {!error && !order && !catalog && (
                <p>{t("加载中…", "Loading…")}</p>
              )}
              {ticket && order && (
                <section>
                  <b>
                    {order.renewal ? t("续期", "Renewal") : t("新开", "New")} ·{" "}
                    {edition(order.label)} · {money(order.total)}
                  </b>
                  {order.bundle && (
                    <div className="cherry-contact">
                      <b>{bundleLabel(order.bundle, order.days)}</b>
                      <span>{bundleTerms}</span>
                      {manageLicenses}
                    </div>
                  )}
                  <small>
                    {masked(order.domain)} ·{" "}
                    {manualOrder ? t("申请编号 ", "Request ID ") : ""}
                    {ticket.id}
                  </small>
                  <span role="status">
                    {manualOrder && order.state === "pending"
                      ? scan
                        ? t("等待到账确认", "Awaiting payment verification")
                        : t("等待人工确认", "Awaiting manual confirmation")
                      : states[order.state] || order.state}
                  </span>
                  {order.state === "pending" && (
                    <>
                      {manualOrder ? (
                        <div className="cherry-contact">
                          <strong>{orderChannel}</strong>
                          {scan && !stopPayment && (
                            <>
                              <PaymentDeadline cutoff={scan.payUntil} en={en} />
                              <PaymentNote memo={scan.memo} en={en} />
                            </>
                          )}
                          {!scan && order.deadline && (
                            <span>
                              {t(
                                "请在此时间前完成核款",
                                "Confirmation deadline",
                              )}{" "}
                              ·{" "}
                              {new Date(order.deadline * 1000).toLocaleString()}
                            </span>
                          )}
                          {order.mode === "sandbox" ? (
                            <span>
                              {t(
                                "沙箱申请不显示真实收款码，请勿付款。",
                                "Sandbox requests hide real payment codes. Do not pay.",
                              )}
                            </span>
                          ) : order.channel === "email" ? (
                            <span>
                              {t(
                                "先发邮件约定付款方式。",
                                "Email us to arrange payment.",
                              )}
                            </span>
                          ) : stopPayment ? (
                            <span role="alert">
                              {expired
                                ? t(
                                    "当前订单已停止收款，请勿转账。",
                                    "Payment is closed for this request. Do not transfer money.",
                                  )
                                : t(
                                    "收款码暂不可用，请勿转账。请邮件联系商家。",
                                    "QR unavailable. Do not pay. Email the seller.",
                                  )}
                            </span>
                          ) : !order.qrVersion ? (
                            <span>
                              {t(
                                "收款码已停用，请先邮件联系。",
                                "QR code unavailable. Contact us first.",
                              )}
                            </span>
                          ) : qr?.id === ticket.id &&
                            qr.version === order.qrVersion ? (
                            <>
                              <img src={qr.image} alt={orderChannel} />
                              <span>
                                {t(
                                  "请核对收款人和金额，备注申请编号。",
                                  "Check the payee and amount. Include your request ID in the payment note.",
                                )}
                              </span>
                            </>
                          ) : (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() =>
                                void run(async () => {
                                  // The account or order may change during this request.
                                  const res = await request<{
                                    version?: string;
                                    image: string | null;
                                  }>(
                                    "/orders/" + ticket.id + "/qr",
                                    ticket,
                                  ).catch((error) => {
                                    hidePaymentCode();
                                    throw error;
                                  });
                                  if (
                                    !res?.version ||
                                    res.version !== order.qrVersion ||
                                    typeof res.image !== "string" ||
                                    !res.image.startsWith(
                                      "data:image/png;base64,",
                                    ) ||
                                    (scan && Date.now() >= scan.payUntil * 1000)
                                  )
                                    return hidePaymentCode();
                                  showQr({
                                    id: ticket.id,
                                    version: res.version,
                                    image: res.image,
                                  });
                                })
                              }
                            >
                              {t("查看收款码", "Show payment QR")} ·{" "}
                              {money(order.total)}
                            </button>
                          )}
                          {transferPrices(
                            order.editions ?? [
                              {
                                id: order.sku,
                                label: order.label,
                                days: order.days,
                                total: order.total,
                              },
                            ],
                            order.sku,
                            order.total,
                            order.mode === "sandbox",
                            {
                              qrDiscount: scan?.discount,
                              stopped: stopPayment,
                            },
                            order.bundle,
                          )}
                          {scan ? (
                            <>
                              <span>
                                {Date.now() >= scan.reviewAfter * 1000
                                  ? t(
                                      "尚未确认到账。如已付款，请发邮件联系商家核对，切勿重复付款。",
                                      "Not confirmed. If you paid, email the seller. Do not pay again.",
                                    )
                                  : t(
                                      "付款后本页会自动刷新，请勿重复付款。若到 {time} 仍未确认，请邮件联系商家。",
                                      "This page refreshes automatically. Do not pay twice. If unconfirmed by {time}, email the seller.",
                                    ).replace(
                                      "{time}",
                                      new Date(
                                        scan.reviewAfter * 1000,
                                      ).toLocaleString(),
                                    )}
                              </span>
                              {order.deadline && (
                                <small>
                                  {t("人工核对截止", "Manual review deadline")}{" "}
                                  ·{" "}
                                  {new Date(
                                    order.deadline * 1000,
                                  ).toLocaleString()}
                                </small>
                              )}
                            </>
                          ) : (
                            order.mode !== "sandbox" &&
                            !stopPayment && <span>{afterPay}</span>
                          )}
                          {order.mode === "production" && (
                            <>
                              <a href={emailRequest}>
                                {scan ||
                                order.channel === "email" ||
                                !order.qrVersion
                                  ? t("发邮件联系商家", "Email the seller")
                                  : t(
                                      "我已付款，发邮件申请授权",
                                      "I've paid · email my license request",
                                    )}
                              </a>
                              <small>
                                {t(
                                  "邮件草稿只含产品名和申请编号。请用申请邮箱发送，注明付款时间和交易流水号。已付款请勿取消申请。",
                                  "The draft includes only the product and request ID. Send from your application email and add the payment time and transaction reference. Do not cancel after paying.",
                                )}
                              </small>
                            </>
                          )}
                        </div>
                      ) : (
                        <form
                          action={gateway + "/api/checkout"}
                          method="post"
                          target="_blank"
                          rel="noopener noreferrer"
                        >
                          <input type="hidden" name="id" value={ticket.id} />
                          <input
                            type="hidden"
                            name="token"
                            value={ticket.token}
                          />
                          <button disabled={busy}>
                            {t("支付宝付款", "Pay with Alipay")}
                          </button>
                        </form>
                      )}
                      {prompt ? (
                        confirmation()
                      ) : (
                        <button
                          type="button"
                          ref={promptTrigger}
                          disabled={busy}
                          onClick={() =>
                            ask({
                              title: manualOrder
                                ? t("确认取消申请", "Cancel request")
                                : t("确认取消订单", "Cancel order"),
                              message:
                                order.mode === "sandbox"
                                  ? t(
                                      "取消这笔沙箱测试后，可以重新选择付款方式。",
                                      "Cancel this test to choose another payment method.",
                                    )
                                  : t(
                                      "仅在未付款时取消。已付款请返回并联系商家核对。",
                                      "Cancel only if unpaid. If you have paid, go back and contact the seller.",
                                    ),
                              perform: async () =>
                                update(
                                  await request<Order>(
                                    "/orders/" + ticket.id + "/cancel",
                                    ticket,
                                  ),
                                ),
                            })
                          }
                        >
                          {order.mode === "sandbox"
                            ? t("取消测试", "Cancel test")
                            : manualOrder
                              ? t("未付款，取消申请", "Cancel unpaid request")
                              : t("取消订单", "Cancel order")}
                        </button>
                      )}
                    </>
                  )}
                  {order.vk && order.renewal && order.end && (
                    <p>
                      {t(
                        "续期已签发，请安装新授权。到期日",
                        "Renewal issued. Install the new license. Expires",
                      )}{" "}
                      {new Date(order.end * 1000).toLocaleDateString(
                        en ? "en" : "zh-CN",
                      )}
                    </p>
                  )}
                  {order.vk && (
                    <>
                      <a
                        download={ticket.id + ".vk"}
                        href={
                          "data:application/octet-stream;charset=utf-8," +
                          encodeURIComponent(file)
                        }
                      >
                        {t("下载授权文件", "Download license")}
                      </a>
                      {order.mode === "production" && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void run(() => install(file))}
                        >
                          {t("安装授权", "Install license")}
                        </button>
                      )}
                    </>
                  )}
                  {!["pending", "closing", "paid"].includes(order.state) && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        clearTicket();
                        save(undefined);
                        update(undefined);
                        resetOffer();
                        retry.current.body = "";
                        pick(0);
                        setCode("");
                        setQuote(undefined);
                      }}
                    >
                      {t("返回选购", "Back to offers")}
                    </button>
                  )}
                </section>
              )}
            </>
          )}
          {error && <p role="alert">{error}</p>}
          {contact &&
            (unavailable ||
              (!ticket &&
                !canRedeem &&
                (!catalog?.items.length || !channels.length))) && (
              <div className="cherry-contact">
                <span>
                  {t(
                    "商城不可用时，可通过邮件申请授权。",
                    "If the store is unavailable, request a license by email.",
                  )}
                </span>
                <a href={contact}>{support}</a>
                {ticket && (
                  <span>
                    {t(
                      "如果已付款，请勿重复支付。",
                      "If you already paid, do not pay again.",
                    )}
                  </span>
                )}
              </div>
            )}
        </>
      )}
    </details>
  );
}

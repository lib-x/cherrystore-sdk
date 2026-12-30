import * as React from "react";
import { useState } from "react";
import type { ConfirmationProps } from "./Purchase";

export type ServerDevice = {
  /** Only provide these from the authenticated host, never from collection URLs. */
  deviceId?: string | null;
  /** Opaque SDK release_id. Preserve the online: prefix for unbound grants. */
  releaseId?: string | null;
  releaseDevice?: (expected: string) => Promise<unknown>;
};

export function validDevice(value?: string | null): value is string {
  return !!value && /^[0-9a-f]{32}$/.test(value) && !/^0+$/.test(value);
}

export function DevicePanel({
  open,
  en,
  deviceId,
  releaseId,
  releaseDevice,
  Confirmation,
  disabled,
}: ServerDevice & {
  open: boolean;
  en: boolean;
  disabled: boolean;
  Confirmation: React.ComponentType<ConfirmationProps>;
}) {
  const [notice, set] = useState("");
  const [confirm, ask] = useState<string>();
  const [sending, send] = useState(false);
  const [done, released] = useState<string>();
  const t = (zh: string, english: string) => (en ? english : zh);
  const trigger = React.useRef<HTMLButtonElement>(null);
  const restore = React.useRef(false);
  React.useEffect(() => {
    if (!open || confirm !== releaseId) ask(undefined);
    if (done && releaseId && releaseId !== done) {
      released(undefined);
      set("");
    }
  }, [open, confirm, releaseId, done]);
  React.useEffect(() => {
    if (restore.current) {
      restore.current = false;
      trigger.current?.focus();
    }
  }, [confirm]);
  const hasDevice = validDevice(deviceId);
  const online = !!releaseId && /^online:[0-9a-f]{32}$/.test(releaseId);
  const canRelease =
    releaseDevice &&
    (online || (hasDevice && validDevice(releaseId))) &&
    releaseId !== done;
  if (!open || (!hasDevice && !canRelease && !notice)) return null;
  return (
    <section
      className="cherry-device"
      aria-label={t("授权设备", "Licensed server")}
    >
      {hasDevice && (
        <>
          <div>
            <b>{t("本机设备码", "Server device code")}</b>
            <code dir="ltr">{deviceId}</code>
          </div>
          <button
            type="button"
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(deviceId);
                set(t("已复制设备码", "Device code copied"));
              } catch {
                set(
                  t(
                    "请选择设备码手动复制。",
                    "Select the code and copy it manually.",
                  ),
                );
              }
            }}
          >
            {t("复制", "Copy")}
          </button>
        </>
      )}
      {online && canRelease && (
        <small>
          {t(
            "释放后，可在目标实例用购买邮箱重新导入，原到期日不变。",
            "After release, import the license on the target server with your purchase email. The expiry stays the same.",
          )}
        </small>
      )}
      {canRelease &&
        (confirm && confirm === releaseId ? (
          <Confirmation
            title={
              online
                ? t("确认释放本机授权", "Confirm release")
                : t("确认释放本机", "Release this server")
            }
            message={
              online
                ? t(
                    "本机将失去付费权益，旧授权文件不能再使用。请确认仍可接收购买邮箱的验证码，之后通过「邮箱导入 / 迁移授权」重新导入。",
                    "This server will lose paid features and the old license file will stop working. Make sure you can receive a code at your purchase email, then use Import by email to get a new license file.",
                  )
                : t(
                    "本机将失去付费权益，原注册码不能再次使用。其他设备不受影响，重新授权需签发新码。",
                    "This server will lose paid features. Its license cannot be reused. Other devices are unaffected. You will need a new license to return.",
                  )
            }
            back={t("取消", "Cancel")}
            dismiss={() => {
              restore.current = true;
              ask(undefined);
            }}
            accept={() => {
              if (disabled || sending) return;
              ask(undefined);
              send(true);
              set("");
              void Promise.resolve()
                .then(() => releaseDevice(confirm))
                .then(
                  () => {
                    released(confirm);
                    set(
                      online
                        ? t(
                            "已释放本机授权。在目标实例选择「邮箱导入 / 迁移授权」，用购买邮箱重新导入。",
                            "License released. On the target server, choose Import by email and use your purchase email.",
                          )
                        : t(
                            "已释放本机授权名额。",
                            "This server's seat was released.",
                          ),
                    );
                  },
                  () =>
                    set(
                      t(
                        "未能确认释放结果，请刷新授权状态后再试。",
                        "Release not confirmed. Refresh the license status before retrying.",
                      ),
                    ),
                )
                .finally(() => send(false));
            }}
          />
        ) : (
          <button
            type="button"
            ref={trigger}
            disabled={disabled || sending}
            onClick={() => ask(releaseId ?? undefined)}
          >
            {sending
              ? t("正在释放…", "Releasing…")
              : t(
                  "释放本机授权",
                  online ? "Release this license" : "Release this server",
                )}
          </button>
        ))}
      <span role="status">{notice}</span>
    </section>
  );
}

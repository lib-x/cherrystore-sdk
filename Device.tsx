import * as React from "react";
import { useState } from "react";
import type { ConfirmationProps } from "./Purchase";

export type ServerDevice = {
  /** Only provide these from the authenticated host, never from collection URLs. */
  deviceId?: string | null;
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
  if (!open || deviceId === undefined) return null;
  if (!validDevice(deviceId))
    return (
      <p>
        {t(
          "未读取到稳定设备码。一机一码套餐需先配置服务端标识，容器请只读挂载宿主标识。普通套餐不受影响。",
          "No stable server ID. Machine-bound plans require a host identifier. Mount it read-only in containers. Other plans are unaffected.",
        )}
      </p>
    );
  const canRelease =
    releaseDevice && validDevice(releaseId) && releaseId !== done;
  return (
    <section
      className="cherry-device"
      aria-label={t("授权设备", "Licensed server")}
    >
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
      {canRelease &&
        (confirm === releaseId ? (
          <Confirmation
            title={t("确认释放本机", "Release this server")}
            message={t(
              "本机将失去付费权益，原注册码不能再次使用。其他设备不受影响，重新授权需签发新码。",
              "This server will lose paid features. Its license cannot be reused. Other devices are unaffected. You will need a new license to return.",
            )}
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
                      t(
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
            onClick={() => ask(releaseId)}
          >
            {sending
              ? t("正在释放…", "Releasing…")
              : t("释放本机授权", "Release this server")}
          </button>
        ))}
      <span role="status">{notice}</span>
    </section>
  );
}
